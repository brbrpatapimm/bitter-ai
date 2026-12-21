import "server-only";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSanitizedChildEnv, killCommandProcessTree } from "@/lib/local-fs";
import {
  computeFileContentHash,
  getLineSnippet,
  normalizeFileKey,
  STDIO_LSP_SPECS,
  type LspLocation,
} from "./types";

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const gLspStdio = globalThis as unknown as {
  __bitterStdioLspPool?: Map<string, StdioLspClient>;
};
if (!gLspStdio.__bitterStdioLspPool) {
  gLspStdio.__bitterStdioLspPool = new Map<string, StdioLspClient>();
}

export class StdioLspClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private openedVersions = new Map<string, number>();
  private alive = false;
  public lastUsedAt = Date.now();

  constructor(
    private readonly bin: string,
    private readonly args: string[],
    private readonly rootDir: string,
    private readonly langId: string
  ) {}

  async ensureInitialized(): Promise<boolean> {
    this.lastUsedAt = Date.now();
    if (this.initialized && this.alive) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<boolean>((resolve) => {
      try {
        const child = spawn(this.bin, this.args, {
          cwd: this.rootDir, env: buildSanitizedChildEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        });
        this.proc = child;
        this.alive = true;

        const markDead = (reason: string, finish?: boolean) => {
          this.alive = false;
          this.initialized = false;
          this.initPromise = null;
          this.failAllPending(reason);
          if (finish) resolve(false);
        };

        child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
        child.stdin.on("error", () => markDead("LSP stdin broken"));
        child.stderr.on("error", () => {});
        child.on("error", () => markDead("LSP process failed to start", true));
        child.on("exit", () => markDead("LSP process exited", true));

        void this.request(
          "initialize",
          {
            processId: process.pid,
            rootUri: pathToFileURL(path.resolve(this.rootDir)).href,
            capabilities: {
              textDocument: {
                definition: { linkSupport: true },
                references: {},
                hover: { contentFormat: ["plaintext", "markdown"] },
              },
            },
          },
          6_000
        )
          .then(() => {
            this.notify("initialized", {});
            this.initialized = true;
            resolve(true);
          })
          .catch(() => {
            this.dispose();
            resolve(false);
          });
      } catch {
        this.alive = false;
        resolve(false);
      }
    });

    return this.initPromise;
  }

  private onStdout(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const headerText = this.buffer.subarray(0, headerEnd).toString("ascii");
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!lenMatch) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const totalLen = headerEnd + 4 + Number.parseInt(lenMatch[1], 10);
      if (this.buffer.length < totalLen) break;

      const bodyStr = this.buffer.subarray(headerEnd + 4, totalLen).toString("utf8");
      this.buffer = this.buffer.subarray(totalLen);
      this.dispatchFrame(bodyStr);
    }
  }

  private dispatchFrame(bodyStr: string): void {
    try {
      const msg = JSON.parse(bodyStr) as { id?: number; result?: unknown; error?: { message?: string } };
      if (typeof msg.id !== "number" || !this.pending.has(msg.id)) return;
      const slot = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (msg.error) slot.reject(new Error(msg.error.message || "LSP RPC error"));
      else slot.resolve(msg.result);
    } catch {
      // Ignore malformed frame
    }
  }

  private sendFrame(payload: Record<string, unknown>): void {
    if (!this.proc || !this.alive || !this.proc.stdin || !this.proc.stdin.writable || this.proc.stdin.destroyed) {
      this.alive = false;
      return;
    }
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    try {
      this.proc.stdin.write(Buffer.concat([header, body]));
    } catch {
      this.alive = false;
    }
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.lastUsedAt = Date.now();
    this.sendFrame({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 6_000): Promise<unknown> {
    this.lastUsedAt = Date.now();
    if (!this.proc || !this.alive) return Promise.reject(new Error("LSP process unavailable"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request '${method}' timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendFrame({ jsonrpc: "2.0", id, method, params });
    });
  }

  syncDocument(resolvedFile: string, content: string): string {
    const uri = pathToFileURL(resolvedFile).href;
    const prev = this.openedVersions.get(uri);
    if (prev === undefined) {
      this.openedVersions.set(uri, 1);
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: this.langId, version: 1, text: content },
      });
    } else {
      const next = prev + 1;
      this.openedVersions.set(uri, next);
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: next },
        contentChanges: [{ text: content }],
      });
    }
    return uri;
  }

  private failAllPending(reason: string): void {
    for (const [id, slot] of this.pending.entries()) {
      clearTimeout(slot.timer);
      slot.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  dispose(): void {
    this.alive = false;
    this.initialized = false;
    this.initPromise = null;
    this.failAllPending("LSP client disposed");
    if (this.proc) {
      const pid = this.proc.pid;
      try {
        if (pid) killCommandProcessTree(pid);
        else this.proc.kill();
      } catch {
        try { this.proc.kill(); } catch { /* ignore */ }
      }
      this.proc = null;
    }
  }
}

export async function getStdioLspClient(ext: string, cwd: string): Promise<StdioLspClient | null> {
  const specs = STDIO_LSP_SPECS[ext];
  if (!specs) return null;
  const pool = gLspStdio.__bitterStdioLspPool!;
  const cacheKey = `${ext}::${normalizeFileKey(cwd)}`;
  const existing = pool.get(cacheKey);
  if (existing) {
    if (await existing.ensureInitialized()) return existing;
    existing.dispose();
    pool.delete(cacheKey);
  }
  for (const spec of specs) {
    const client = new StdioLspClient(spec.bin, spec.args, cwd, spec.langId);
    if (await client.ensureInitialized()) {
      pool.set(cacheKey, client);
      return client;
    }
    client.dispose();
  }
  return null;
}

export function parseStdioLspLocations(raw: unknown, cwd: string): LspLocation[] {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: LspLocation[] = [];
  const hashCache = new Map<string, string | undefined>();
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      uri?: string;
      targetUri?: string;
      range?: {
        start?: { line?: number; character?: number };
        end?: { line?: number; character?: number };
      };
      targetSelectionRange?: {
        start?: { line?: number; character?: number };
        end?: { line?: number; character?: number };
      };
    };
    const uri = rec.uri || rec.targetUri;
    const rangeObj = rec.range ?? rec.targetSelectionRange;
    const start = rangeObj?.start;
    if (!uri || !start) continue;
    let filePath = uri;
    try { if (uri.startsWith("file://")) filePath = fileURLToPath(uri); } catch { /* keep raw */ }
    const line = Math.max(1, (start.line ?? 0) + 1);
    const col = Math.max(1, (start.character ?? 0) + 1);
    const endLine = rangeObj?.end ? Math.max(line, (rangeObj.end.line ?? start.line ?? 0) + 1) : line;
    const endCol = rangeObj?.end ? Math.max(1, (rangeObj.end.character ?? start.character ?? 0) + 1) : col;
    if (!hashCache.has(filePath)) {
      hashCache.set(filePath, computeFileContentHash(filePath));
    }
    out.push({
      file: filePath,
      relPath: path.relative(cwd, filePath).replace(/\\/g, "/"),
      line,
      endLine,
      col,
      endCol,
      snippet: getLineSnippet(filePath, line),
      source: "lsp",
      confidence: "high",
      contentHash: hashCache.get(filePath),
      writeTargetSafe: true,
    });
  }
  return out;
}

export function disposeStdioForWorkspace(normRoot: string): void {
  const pool = gLspStdio.__bitterStdioLspPool;
  if (!pool) return;
  for (const [key, client] of pool.entries()) {
    if (key.includes(normRoot)) {
      client.dispose();
      pool.delete(key);
    }
  }
}

export function disposeIdleStdioClients(maxIdleMs: number): number {
  const pool = gLspStdio.__bitterStdioLspPool;
  if (!pool) return 0;
  const now = Date.now();
  let disposed = 0;
  for (const [key, client] of pool.entries()) {
    if (maxIdleMs <= 0 || now - client.lastUsedAt >= maxIdleMs) {
      try { client.dispose(); } catch { /* ignore */ }
      pool.delete(key);
      disposed += 1;
    }
  }
  return disposed;
}

export function disposeAllStdioClients(): number {
  return disposeIdleStdioClients(0);
}

export function getStdioClientCount(): number {
  return gLspStdio.__bitterStdioLspPool?.size ?? 0;
}
