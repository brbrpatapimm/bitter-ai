import "server-only";

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildSanitizedChildEnv, resolveLocalPath } from "@/lib/local-fs";
import type { DiagnosticItem } from "@/lib/lsp-diagnostics";
import { findSymbolCallers, readSymbolSource } from "@/lib/code-graph";

type TsModule = typeof import("typescript");

export type LspQueryAction = "definition" | "references" | "hover" | "diagnostics";

export interface LspLocation {
  file: string;
  relPath: string;
  line: number;
  col: number;
  snippet: string;
  isDefinition?: boolean;
}

export interface LspQueryResult {
  ok: boolean;
  engine: "ts-language-service" | "stdio-lsp" | "ast-fallback";
  action: LspQueryAction;
  file: string;
  durationMs: number;
  symbol?: string;
  hoverType?: string;
  documentation?: string;
  locations?: LspLocation[];
  diagnostics?: DiagnosticItem[];
  crossFileDiagnostics?: DiagnosticItem[];
  error?: string;
}

interface TrackedFileSnapshot {
  version: number;
  mtimeMs: number;
  size: number;
  content: string;
}

interface PersistentTsServiceEntry {
  projectRoot: string;
  tsconfigPath: string | null;
  ts: TsModule;
  service: import("typescript").LanguageService;
  compilerOptions: import("typescript").CompilerOptions;
  rootFiles: Set<string>;
  snapshots: Map<string, TrackedFileSnapshot>;
  lastUsedAt: number;
  lastFileScanAt: number;
}

const MAX_WARM_TS_SERVICES = 2;
const TS_SERVICE_IDLE_MS = 6 * 60 * 1000;
const ROOT_SCAN_REFRESH_MS = 5_000;
const MAX_CROSS_FILE_CHECK_FILES = 40;

const gLsp = globalThis as unknown as {
  __bitterTsLspPool?: Map<string, PersistentTsServiceEntry>;
  __bitterStdioLspPool?: Map<string, StdioLspClient>;
};
if (!gLsp.__bitterTsLspPool) {
  gLsp.__bitterTsLspPool = new Map<string, PersistentTsServiceEntry>();
}
if (!gLsp.__bitterStdioLspPool) {
  gLsp.__bitterStdioLspPool = new Map<string, StdioLspClient>();
}

const tsModCache = new Map<string, TsModule | null>();

function normalizeFileKey(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

function findNearestConfigUp(
  startDir: string,
  stopDir: string,
  relativeTarget: string
): string | null {
  let cur = path.resolve(startDir);
  const boundary = path.resolve(stopDir).toLowerCase();
  for (let depth = 0; depth < 12; depth++) {
    const candidate = path.join(cur, relativeTarget);
    if (fs.existsSync(candidate)) return candidate;
    if (cur.toLowerCase() === boundary) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function loadTypeScriptForProject(projectRoot: string): TsModule | null {
  const key = normalizeFileKey(projectRoot);
  if (tsModCache.has(key)) return tsModCache.get(key) ?? null;

  // 1. Prefer the target project's own installed TypeScript version if present
  const localTsPkg = findNearestConfigUp(projectRoot, projectRoot, path.join("node_modules", "typescript", "lib", "typescript.js"));
  if (localTsPkg) {
    try {
      const req = createRequire(import.meta.url);
      const mod = req(localTsPkg) as TsModule;
      if (mod && typeof mod.createLanguageService === "function") {
        tsModCache.set(key, mod);
        return mod;
      }
    } catch {
      // Fall through to bundled runtime TypeScript
    }
  }

  // 2. Fallback to runtime TypeScript bundled with Bitter AI / workspace
  if (tsModCache.has("__default__")) {
    const def = tsModCache.get("__default__") ?? null;
    tsModCache.set(key, def);
    return def;
  }
  try {
    const req = createRequire(import.meta.url);
    const tsName = ["type", "script"].join("");
    const mod = req(tsName) as TsModule;
    if (mod && typeof mod.createLanguageService === "function") {
      tsModCache.set("__default__", mod);
      tsModCache.set(key, mod);
      return mod;
    }
  } catch {
    // TypeScript compiler API unavailable
  }

  tsModCache.set("__default__", null);
  tsModCache.set(key, null);
  return null;
}

function evictStaleTsServices(): void {
  const pool = gLsp.__bitterTsLspPool!;
  const now = Date.now();
  for (const [key, entry] of pool.entries()) {
    if (now - entry.lastUsedAt > TS_SERVICE_IDLE_MS) {
      try {
        entry.service.dispose();
      } catch {
        // Ignore dispose errors
      }
      pool.delete(key);
    }
  }
  if (pool.size > MAX_WARM_TS_SERVICES) {
    const oldest = Array.from(pool.entries()).sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    while (pool.size > MAX_WARM_TS_SERVICES && oldest.length > 0) {
      const [oldKey, oldEntry] = oldest.shift()!;
      try {
        oldEntry.service.dispose();
      } catch {
        // Ignore
      }
      pool.delete(oldKey);
    }
  }
}

function discoverTsProjectRoot(resolvedFile: string, cwd: string): {
  projectRoot: string;
  tsconfigPath: string | null;
} {
  const resolvedCwd = path.resolve(cwd);
  const startDir = fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isDirectory()
    ? resolvedFile
    : path.dirname(resolvedFile);
  const tsconfig = findNearestConfigUp(startDir, resolvedCwd, "tsconfig.json");
  if (tsconfig) {
    return { projectRoot: path.dirname(tsconfig), tsconfigPath: tsconfig };
  }
  const jsconfig = findNearestConfigUp(startDir, resolvedCwd, "jsconfig.json");
  if (jsconfig) {
    return { projectRoot: path.dirname(jsconfig), tsconfigPath: jsconfig };
  }
  return { projectRoot: resolvedCwd, tsconfigPath: null };
}

function collectFallbackSourceFiles(projectRoot: string, maxFiles = 400): string[] {
  const out: string[] = [];
  const skipDirs = new Set(["node_modules", ".git", ".next", "dist", "build", "target", ".turbo"]);
  const stack = [projectRoot];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) stack.push(full);
      } else if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(ent.name) && !ent.name.endsWith(".d.ts")) {
        out.push(full);
      }
    }
  }
  return out;
}

function parseProjectConfig(
  ts: TsModule,
  projectRoot: string,
  tsconfigPath: string | null
): { compilerOptions: import("typescript").CompilerOptions; fileNames: string[] } {
  if (tsconfigPath && fs.existsSync(tsconfigPath)) {
    try {
      const readRes = ts.readConfigFile(tsconfigPath, (p) => fs.readFileSync(p, "utf8"));
      if (!readRes.error && readRes.config) {
        const parsed = ts.parseJsonConfigFileContent(
          readRes.config,
          ts.sys,
          projectRoot,
          { noEmit: true },
          tsconfigPath
        );
        return {
          compilerOptions: {
            ...parsed.options,
            noEmit: true,
          },
          fileNames: parsed.fileNames.slice(0, 4000),
        };
      }
    } catch {
      // Fallback to sensible defaults below
    }
  }

  return {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      allowJs: true,
      checkJs: false,
      strict: false,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
      allowImportingTsExtensions: true,
    },
    fileNames: collectFallbackSourceFiles(projectRoot, 400),
  };
}

function syncSnapshotFromDisk(
  entry: PersistentTsServiceEntry,
  fileName: string,
  forceBump = false
): TrackedFileSnapshot | null {
  const norm = normalizeFileKey(fileName);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fileName);
    if (!stat.isFile()) return null;
  } catch {
    entry.snapshots.delete(norm);
    return null;
  }

  const existing = entry.snapshots.get(norm);
  if (
    existing &&
    !forceBump &&
    existing.mtimeMs === stat.mtimeMs &&
    existing.size === stat.size
  ) {
    return existing;
  }

  let content: string;
  try {
    content = fs.readFileSync(fileName, "utf8");
  } catch {
    return existing ?? null;
  }

  const nextVersion = existing
    ? existing.content === content && !forceBump
      ? existing.version
      : existing.version + 1
    : 1;

  const snap: TrackedFileSnapshot = {
    version: nextVersion,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    content,
  };
  entry.snapshots.set(norm, snap);
  return snap;
}

function getOrCreateTsLanguageService(
  resolvedFile: string,
  cwd: string
): PersistentTsServiceEntry | null {
  evictStaleTsServices();
  const { projectRoot, tsconfigPath } = discoverTsProjectRoot(resolvedFile, cwd);
  const poolKey = normalizeFileKey(tsconfigPath || projectRoot);
  const pool = gLsp.__bitterTsLspPool!;

  const existing = pool.get(poolKey);
  if (existing) {
    existing.lastUsedAt = Date.now();
    // Periodically refresh file list so newly created files join the LanguageService cleanly
    if (Date.now() - existing.lastFileScanAt > ROOT_SCAN_REFRESH_MS) {
      const cfg = parseProjectConfig(existing.ts, projectRoot, tsconfigPath);
      for (const f of cfg.fileNames) existing.rootFiles.add(path.resolve(f));
      existing.lastFileScanAt = Date.now();
    }
    if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) {
      existing.rootFiles.add(path.resolve(resolvedFile));
      syncSnapshotFromDisk(existing, resolvedFile, false);
    }
    return existing;
  }

  const ts = loadTypeScriptForProject(projectRoot);
  if (!ts) return null;

  const { compilerOptions, fileNames } = parseProjectConfig(ts, projectRoot, tsconfigPath);
  const rootFiles = new Set<string>(fileNames.map((f) => path.resolve(f)));
  if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) {
    rootFiles.add(path.resolve(resolvedFile));
  }

  const snapshots = new Map<string, TrackedFileSnapshot>();
  const entry: PersistentTsServiceEntry = {
    projectRoot,
    tsconfigPath,
    ts,
    service: null as unknown as import("typescript").LanguageService,
    compilerOptions,
    rootFiles,
    snapshots,
    lastUsedAt: Date.now(),
    lastFileScanAt: Date.now(),
  };

  const host: import("typescript").LanguageServiceHost = {
    getScriptFileNames: () => Array.from(entry.rootFiles),
    getScriptVersion: (fileName) => {
      const snap = syncSnapshotFromDisk(entry, fileName, false);
      return snap ? String(snap.version) : "0";
    },
    getScriptSnapshot: (fileName) => {
      const snap = syncSnapshotFromDisk(entry, fileName, false);
      if (!snap) return undefined;
      return ts.ScriptSnapshot.fromString(snap.content);
    },
    getCurrentDirectory: () => projectRoot,
    getCompilationSettings: () => entry.compilerOptions,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (p) => ts.sys.fileExists(p),
    readFile: (p) => {
      const snap = syncSnapshotFromDisk(entry, p, false);
      return snap ? snap.content : ts.sys.readFile(p);
    },
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };

  entry.service = ts.createLanguageService(host, ts.createDocumentRegistry());
  pool.set(poolKey, entry);
  return entry;
}

/**
 * Notifies any warm persistent TypeScript LanguageService that `filePath` changed on disk
 * so incremental semantic diagnostics & symbol lookups immediately see the updated version (<1ms).
 */
export function notifyLspFileChanged(filePath: string, cwd: string): void {
  const resolved = resolveLocalPath(filePath, cwd);
  const norm = normalizeFileKey(resolved);
  const pool = gLsp.__bitterTsLspPool;
  if (!pool || pool.size === 0) return;

  for (const entry of pool.values()) {
    const rootNorm = normalizeFileKey(entry.projectRoot);
    if (norm === rootNorm || norm.startsWith(`${rootNorm}/`)) {
      if (fs.existsSync(resolved)) {
        try {
          if (fs.statSync(resolved).isFile()) {
            entry.rootFiles.add(resolved);
            syncSnapshotFromDisk(entry, resolved, true);
          }
        } catch {
          // Ignore transient race
        }
      } else {
        entry.rootFiles.delete(resolved);
        entry.snapshots.delete(norm);
      }
      entry.lastUsedAt = Date.now();
    }
  }
}

/**
 * Disposes warm LSP sessions for a workspace (primarily used by test cleanup).
 */
export function disposeLspForWorkspace(cwd: string): void {
  const normRoot = normalizeFileKey(cwd);
  const pool = gLsp.__bitterTsLspPool;
  if (pool) {
    for (const [key, entry] of pool.entries()) {
      const entryRoot = normalizeFileKey(entry.projectRoot);
      if (entryRoot === normRoot || entryRoot.startsWith(`${normRoot}/`)) {
        try {
          entry.service.dispose();
        } catch {
          // Ignore
        }
        pool.delete(key);
      }
    }
  }
  const stdioPool = gLsp.__bitterStdioLspPool;
  if (stdioPool) {
    for (const [key, client] of stdioPool.entries()) {
      if (key.includes(normRoot)) {
        client.dispose();
        stdioPool.delete(key);
      }
    }
  }
}

function getLineSnippet(filePath: string, line1Based: number): string {
  try {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    return (lines[Math.max(0, line1Based - 1)] || "").trim().slice(0, 140);
  } catch {
    return "";
  }
}

function resolveOffsetInSource(
  content: string,
  line?: number,
  col?: number,
  symbol?: string
): { offset: number; line: number; col: number } | null {
  const lines = content.split(/\r?\n/);
  const sym = (symbol || "").trim();

  // Compute starting byte/char offsets for every line (exact CRLF/LF preservation)
  const lineStarts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStarts.push(cursor);
    cursor += lines[i].length;
    if (content[cursor] === "\r" && content[cursor + 1] === "\n") cursor += 2;
    else if (content[cursor] === "\n") cursor += 1;
  }

  // Case 1: Specific line + symbol name (resilient against off-by-1 LLM column counts!)
  if (line && line >= 1 && line <= lines.length && sym) {
    const lineText = lines[line - 1];
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`\\b${escaped}\\b`).exec(lineText);
    const idx = match ? match.index : lineText.indexOf(sym);
    if (idx >= 0) {
      return { offset: lineStarts[line - 1] + idx, line, col: idx + 1 };
    }
  }

  // Case 2: Exact line + column
  if (line && line >= 1 && line <= lines.length) {
    const lineText = lines[line - 1];
    const safeCol = Math.max(1, Math.min(col ?? 1, Math.max(1, lineText.length)));
    return { offset: lineStarts[line - 1] + (safeCol - 1), line, col: safeCol };
  }

  // Case 3: Symbol name anywhere in file (prefer declaration or first identifier hit)
  if (sym) {
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const declRe = new RegExp(
      `(?:export\\s+)?(?:async\\s+)?(?:function|class|interface|type|enum|const|let|var)\\s+(${escaped})\\b`
    );
    const declMatch = declRe.exec(content);
    if (declMatch && typeof declMatch.index === "number") {
      const idx = declMatch.index + declMatch[0].lastIndexOf(sym);
      let l = 1;
      for (let i = 0; i < lineStarts.length; i++) {
        if (lineStarts[i] <= idx) l = i + 1;
        else break;
      }
      return { offset: idx, line: l, col: idx - lineStarts[l - 1] + 1 };
    }
    const wordRe = new RegExp(`\\b${escaped}\\b`);
    const wm = wordRe.exec(content);
    if (wm && typeof wm.index === "number") {
      let l = 1;
      for (let i = 0; i < lineStarts.length; i++) {
        if (lineStarts[i] <= wm.index) l = i + 1;
        else break;
      }
      return { offset: wm.index, line: l, col: wm.index - lineStarts[l - 1] + 1 };
    }
  }

  return null;
}

function convertTsDiagnostic(
  ts: TsModule,
  diag: import("typescript").Diagnostic,
  fallbackFile: string
): DiagnosticItem {
  const filePath = diag.file ? path.resolve(diag.file.fileName) : fallbackFile;
  let line = 1;
  let col = 1;
  if (diag.file && typeof diag.start === "number") {
    const lc = diag.file.getLineAndCharacterOfPosition(diag.start);
    line = lc.line + 1;
    col = lc.character + 1;
  }
  return {
    file: filePath,
    line,
    col,
    severity: diag.category === ts.DiagnosticCategory.Warning ? "warning" : "error",
    code: `TS${diag.code}`,
    message: ts.flattenDiagnosticMessageText(diag.messageText, " ").trim(),
    source: "ts-lsp",
  };
}

/**
 * Fast persistent TypeScript semantic + cross-file diagnostics (<30ms warm).
 * Checks the edited file AND proactively checks other project files that reference
 * the edited module so breaking an exported signature flags every broken caller immediately!
 */
export function getPersistentTsDiagnostics(
  filePath: string,
  cwd: string,
  options?: { includeCrossFile?: boolean }
): {
  available: boolean;
  sameFile: DiagnosticItem[];
  crossFile: DiagnosticItem[];
  durationMs: number;
} {
  const startedAt = Date.now();
  const resolved = resolveLocalPath(filePath, cwd);
  const ext = path.extname(resolved).toLowerCase();
  const isTs = [".ts", ".tsx", ".mts", ".cts"].includes(ext);
  const isJs = [".js", ".jsx", ".mjs", ".cjs"].includes(ext);
  if (!isTs && !isJs) {
    return { available: false, sameFile: [], crossFile: [], durationMs: Date.now() - startedAt };
  }

  const entry = getOrCreateTsLanguageService(resolved, cwd);
  if (!entry) {
    return { available: false, sameFile: [], crossFile: [], durationMs: Date.now() - startedAt };
  }

  // Only type-check plain JS files when tsconfig explicitly enables checkJs
  if (isJs && !entry.compilerOptions.checkJs) {
    return { available: false, sameFile: [], crossFile: [], durationMs: Date.now() - startedAt };
  }

  syncSnapshotFromDisk(entry, resolved, false);
  const { ts, service } = entry;
  const rawSame = [
    ...service.getSyntacticDiagnostics(resolved),
    ...service.getSemanticDiagnostics(resolved),
  ];
  const sameFile = rawSame
    .map((d) => convertTsDiagnostic(ts, d, resolved))
    .slice(0, 12);

  const crossFile: DiagnosticItem[] = [];
  if (options?.includeCrossFile !== false) {
    const editedNorm = normalizeFileKey(resolved);
    const editedStem = path.basename(resolved, path.extname(resolved)).toLowerCase();
    const otherFiles = Array.from(entry.rootFiles).filter(
      (f) => normalizeFileKey(f) !== editedNorm && !f.endsWith(".d.ts")
    );

    // Prioritize files whose source mentions the edited module stem (likely importers/callers)
    const likelyDependents: string[] = [];
    const fallbackOthers: string[] = [];
    for (const f of otherFiles) {
      const snap = syncSnapshotFromDisk(entry, f, false);
      if (!snap) continue;
      if (editedStem.length >= 2 && snap.content.toLowerCase().includes(editedStem)) {
        likelyDependents.push(f);
      } else if (fallbackOthers.length < 10) {
        fallbackOthers.push(f);
      }
    }
    const filesToCheck = [...likelyDependents, ...fallbackOthers].slice(0, MAX_CROSS_FILE_CHECK_FILES);
    for (const depFile of filesToCheck) {
      if (crossFile.length >= 12) break;
      try {
        const depDiags = service.getSemanticDiagnostics(depFile);
        for (const d of depDiags) {
          if (d.category === ts.DiagnosticCategory.Error) {
            crossFile.push(convertTsDiagnostic(ts, d, depFile));
            if (crossFile.length >= 12) break;
          }
        }
      } catch {
        // Skip unreadable or removed file
      }
    }
  }

  return {
    available: true,
    sameFile,
    crossFile,
    durationMs: Date.now() - startedAt,
  };
}

// =============================================================================
// Generic JSON-RPC 2.0 Stdio LSP Client (Python pyright / Rust rust-analyzer / Go gopls)
// =============================================================================

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const STDIO_LSP_SPECS: Record<string, Array<{ bin: string; args: string[]; langId: string }>> = {
  ".py": [
    { bin: "basedpyright-langserver", args: ["--stdio"], langId: "python" },
    { bin: "pyright-langserver", args: ["--stdio"], langId: "python" },
  ],
  ".rs": [{ bin: "rust-analyzer", args: [], langId: "rust" }],
  ".go": [{ bin: "gopls", args: [], langId: "go" }],
};

class StdioLspClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private openedVersions = new Map<string, number>();
  private alive = false;

  constructor(
    private readonly bin: string,
    private readonly args: string[],
    private readonly rootDir: string,
    private readonly langId: string
  ) {}

  async ensureInitialized(): Promise<boolean> {
    if (this.initialized && this.alive) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<boolean>((resolve) => {
      try {
        const child = spawn(this.bin, this.args, {
          cwd: this.rootDir,
          env: buildSanitizedChildEnv(),
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        this.proc = child;
        this.alive = true;

        child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
        child.stdin.on("error", () => {
          this.alive = false;
          this.initialized = false;
          this.initPromise = null;
          this.failAllPending("LSP stdin broken");
        });
        child.stderr.on("error", () => {});
        child.on("error", () => {
          this.alive = false;
          this.initialized = false;
          this.initPromise = null;
          this.failAllPending("LSP process failed to start");
          resolve(false);
        });
        child.on("exit", () => {
          this.alive = false;
          this.initialized = false;
          this.initPromise = null;
          this.failAllPending("LSP process exited");
          resolve(false);
        });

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
      const bodyLen = Number.parseInt(lenMatch[1], 10);
      const totalLen = headerEnd + 4 + bodyLen;
      if (this.buffer.length < totalLen) break;

      const bodyStr = this.buffer.subarray(headerEnd + 4, totalLen).toString("utf8");
      this.buffer = this.buffer.subarray(totalLen);

      try {
        const msg = JSON.parse(bodyStr) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const slot = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(slot.timer);
          if (msg.error) {
            slot.reject(new Error(msg.error.message || "LSP RPC error"));
          } else {
            slot.resolve(msg.result);
          }
        }
      } catch {
        // Ignore malformed frame
      }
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
    this.sendFrame({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 6_000): Promise<unknown> {
    if (!this.proc || !this.alive) {
      return Promise.reject(new Error("LSP process unavailable"));
    }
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
      try {
        this.proc.kill();
      } catch {
        // Ignore
      }
      this.proc = null;
    }
  }
}

async function getStdioLspClient(ext: string, cwd: string): Promise<StdioLspClient | null> {
  const specs = STDIO_LSP_SPECS[ext];
  if (!specs) return null;
  const rootNorm = normalizeFileKey(cwd);
  const pool = gLsp.__bitterStdioLspPool!;
  const cacheKey = `${ext}::${rootNorm}`;
  const existing = pool.get(cacheKey);
  if (existing) {
    if (await existing.ensureInitialized()) {
      return existing;
    }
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

function parseStdioLspLocations(raw: unknown, cwd: string): LspLocation[] {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: LspLocation[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      uri?: string;
      targetUri?: string;
      range?: { start?: { line?: number; character?: number } };
      targetSelectionRange?: { start?: { line?: number; character?: number } };
    };
    const uri = rec.uri || rec.targetUri;
    const start = rec.range?.start || rec.targetSelectionRange?.start;
    if (!uri || !start) continue;
    let filePath = uri;
    try {
      if (uri.startsWith("file://")) filePath = fileURLToPath(uri);
    } catch {
      // Keep raw
    }
    const line = (start.line ?? 0) + 1;
    const col = (start.character ?? 0) + 1;
    out.push({
      file: filePath,
      relPath: path.relative(cwd, filePath).replace(/\\/g, "/"),
      line,
      col,
      snippet: getLineSnippet(filePath, line),
    });
  }
  return out;
}

/**
 * Unified compiler-grade LSP query entry point powering `lsp_query`:
 *   1. Persistent in-process TypeScript LanguageService for `.ts/.tsx/.mts/.cts/.js/.jsx/.mjs` (<30ms)
 *   2. Persistent JSON-RPC 2.0 stdio LSP (`basedpyright`/`pyright`/`rust-analyzer`/`gopls`) when available
 *   3. Zero-crash fallback to SQLite AST Code Graph (`lib/code-graph.ts`) if no external LSP binary is installed
 */
export async function queryLspSymbol(params: {
  cwd: string;
  action: LspQueryAction;
  filePath: string;
  line?: number;
  column?: number;
  symbol?: string;
}): Promise<LspQueryResult> {
  const startedAt = Date.now();
  const resolved = resolveLocalPath(params.filePath, params.cwd);
  if (!params.filePath.trim() || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return {
      ok: false,
      engine: "ast-fallback",
      action: params.action,
      file: resolved,
      durationMs: Date.now() - startedAt,
      error: `File does not exist or is a directory: ${resolved}`,
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  const isTsJs = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext);

  // Path 1: Persistent In-Process TypeScript LanguageService
  if (isTsJs) {
    const entry = getOrCreateTsLanguageService(resolved, params.cwd);
    if (entry) {
      const snap = syncSnapshotFromDisk(entry, resolved, false);
      const { ts, service } = entry;

      if (params.action === "diagnostics") {
        const diagRes = getPersistentTsDiagnostics(resolved, params.cwd, { includeCrossFile: true });
        return {
          ok: true,
          engine: "ts-language-service",
          action: "diagnostics",
          file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
          durationMs: Date.now() - startedAt,
          diagnostics: diagRes.sameFile,
          crossFileDiagnostics: diagRes.crossFile,
        };
      }

      if (snap) {
        const pos = resolveOffsetInSource(snap.content, params.line, params.column, params.symbol);
        if (!pos) {
          return {
            ok: false,
            engine: "ts-language-service",
            action: params.action,
            file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
            durationMs: Date.now() - startedAt,
            error: `Could not locate symbol/position in ${path.basename(resolved)}. Provide valid 'line' or 'symbol'.`,
          };
        }

        if (params.action === "hover") {
          const info = service.getQuickInfoAtPosition(resolved, pos.offset);
          const display = info?.displayParts ? ts.displayPartsToString(info.displayParts) : "";
          const docs = info?.documentation ? ts.displayPartsToString(info.documentation) : "";
          return {
            ok: Boolean(display),
            engine: "ts-language-service",
            action: "hover",
            file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
            durationMs: Date.now() - startedAt,
            symbol: params.symbol,
            hoverType: display || undefined,
            documentation: docs || undefined,
            ...(display ? {} : { error: "No type information at requested position." }),
          };
        }

        if (params.action === "definition") {
          const def = service.getDefinitionAndBoundSpan(resolved, pos.offset);
          const locations: LspLocation[] = [];
          const program = service.getProgram();
          for (const d of def?.definitions ?? []) {
            const sf = program?.getSourceFile(d.fileName);
            const lc = sf ? sf.getLineAndCharacterOfPosition(d.textSpan.start) : { line: 0, character: 0 };
            const line1 = lc.line + 1;
            locations.push({
              file: path.resolve(d.fileName),
              relPath: path.relative(params.cwd, d.fileName).replace(/\\/g, "/"),
              line: line1,
              col: lc.character + 1,
              snippet: getLineSnippet(d.fileName, line1),
              isDefinition: true,
            });
          }
          return {
            ok: locations.length > 0,
            engine: "ts-language-service",
            action: "definition",
            file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
            durationMs: Date.now() - startedAt,
            symbol: params.symbol,
            locations: locations.slice(0, 20),
            ...(locations.length === 0 ? { error: "No compiler definition resolved." } : {}),
          };
        }

        if (params.action === "references") {
          const refGroups = service.findReferences(resolved, pos.offset) ?? [];
          const locations: LspLocation[] = [];
          const seen = new Set<string>();
          const program = service.getProgram();
          for (const grp of refGroups) {
            for (const r of grp.references) {
              const sf = program?.getSourceFile(r.fileName);
              const lc = sf ? sf.getLineAndCharacterOfPosition(r.textSpan.start) : { line: 0, character: 0 };
              const line1 = lc.line + 1;
              const dedup = `${normalizeFileKey(r.fileName)}:${line1}:${lc.character + 1}`;
              if (seen.has(dedup)) continue;
              seen.add(dedup);
              locations.push({
                file: path.resolve(r.fileName),
                relPath: path.relative(params.cwd, r.fileName).replace(/\\/g, "/"),
                line: line1,
                col: lc.character + 1,
                snippet: getLineSnippet(r.fileName, line1),
                isDefinition: Boolean(r.isDefinition),
              });
            }
          }
          return {
            ok: locations.length > 0,
            engine: "ts-language-service",
            action: "references",
            file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
            durationMs: Date.now() - startedAt,
            symbol: params.symbol,
            locations: locations.slice(0, 60),
            ...(locations.length === 0 ? { error: "No compiler references found." } : {}),
          };
        }
      }
    }
  }

  // Path 2: External Persistent JSON-RPC 2.0 Stdio LSP (Python / Rust / Go)
  if (STDIO_LSP_SPECS[ext] && params.action !== "diagnostics") {
    const client = await getStdioLspClient(ext, params.cwd);
    if (client) {
      try {
        const content = fs.readFileSync(resolved, "utf8");
        const pos = resolveOffsetInSource(content, params.line, params.column, params.symbol);
        if (pos) {
          const uri = client.syncDocument(resolved, content);
          const position = { line: pos.line - 1, character: pos.col - 1 };
          if (params.action === "definition") {
            const raw = await client.request("textDocument/definition", {
              textDocument: { uri },
              position,
            });
            const locations = parseStdioLspLocations(raw, params.cwd);
            return {
              ok: locations.length > 0,
              engine: "stdio-lsp",
              action: "definition",
              file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
              durationMs: Date.now() - startedAt,
              symbol: params.symbol,
              locations: locations.slice(0, 20),
            };
          }
          if (params.action === "references") {
            const raw = await client.request("textDocument/references", {
              textDocument: { uri },
              position,
              context: { includeDeclaration: true },
            });
            const locations = parseStdioLspLocations(raw, params.cwd);
            return {
              ok: locations.length > 0,
              engine: "stdio-lsp",
              action: "references",
              file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
              durationMs: Date.now() - startedAt,
              symbol: params.symbol,
              locations: locations.slice(0, 60),
            };
          }
          if (params.action === "hover") {
            const raw = (await client.request("textDocument/hover", {
              textDocument: { uri },
              position,
            })) as { contents?: unknown } | null;
            const text =
              typeof raw?.contents === "string"
                ? raw.contents
                : raw?.contents && typeof raw.contents === "object" && "value" in raw.contents
                  ? String((raw.contents as { value: unknown }).value)
                  : "";
            return {
              ok: Boolean(text),
              engine: "stdio-lsp",
              action: "hover",
              file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
              durationMs: Date.now() - startedAt,
              symbol: params.symbol,
              hoverType: text.slice(0, 400) || undefined,
            };
          }
        }
      } catch {
        // Fall through cleanly to SQLite AST Code Graph fallback
      }
    }
  }

  // Path 3: Zero-crash AST Code Graph fallback (works on all languages even without external LSP binaries)
  const fallbackSym = (params.symbol || "").trim();
  if (fallbackSym) {
    if (params.action === "definition" || params.action === "hover") {
      const symRes = readSymbolSource(params.cwd, fallbackSym, {
        fileHint: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
      });
      if (symRes.ok && symRes.file) {
        return {
          ok: true,
          engine: "ast-fallback",
          action: params.action,
          file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
          durationMs: Date.now() - startedAt,
          symbol: fallbackSym,
          hoverType: symRes.qualifiedName ? `${symRes.kind || "symbol"} ${symRes.qualifiedName}` : undefined,
          locations: [
            {
              file: symRes.resolvedPath || path.resolve(params.cwd, symRes.file),
              relPath: symRes.file,
              line: symRes.startLine || 1,
              col: 1,
              snippet: getLineSnippet(symRes.resolvedPath || path.resolve(params.cwd, symRes.file), symRes.startLine || 1),
              isDefinition: true,
            },
          ],
        };
      }
    } else if (params.action === "references") {
      const callers = findSymbolCallers(params.cwd, fallbackSym, { limit: 50 });
      const locations: LspLocation[] = [
        ...callers.definitions.map((d) => ({
          file: path.resolve(params.cwd, d.file),
          relPath: d.file,
          line: d.startLine,
          col: 1,
          snippet: d.signature,
          isDefinition: true,
        })),
        ...callers.callers.map((c) => ({
          file: path.resolve(params.cwd, c.callerFile),
          relPath: c.callerFile,
          line: c.line,
          col: 1,
          snippet: c.snippet,
          isDefinition: false,
        })),
      ];
      return {
        ok: locations.length > 0,
        engine: "ast-fallback",
        action: "references",
        file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
        durationMs: Date.now() - startedAt,
        symbol: fallbackSym,
        locations,
      };
    }
  }

  return {
    ok: false,
    engine: "ast-fallback",
    action: params.action,
    file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
    durationMs: Date.now() - startedAt,
    error: `LSP unavailable for '${ext}' and no fallback symbol matched.`,
  };
}

/**
 * Releases idle (or all, when maxIdleMs === 0) persistent TypeScript LanguageService
 * and stdio LSP client processes to keep Bitter AI's daily RAM footprint light.
 */
export function disposeIdleLspServices(maxIdleMs = TS_SERVICE_IDLE_MS): {
  disposedTs: number;
  disposedStdio: number;
  remainingTs: number;
} {
  const now = Date.now();
  let disposedTs = 0;
  let disposedStdio = 0;

  if (gLsp.__bitterTsLspPool) {
    for (const [key, entry] of gLsp.__bitterTsLspPool.entries()) {
      if (maxIdleMs <= 0 || now - entry.lastUsedAt >= maxIdleMs) {
        try {
          entry.service.dispose();
        } catch {
          // Ignore dispose error
        }
        gLsp.__bitterTsLspPool.delete(key);
        disposedTs += 1;
      }
    }
  }

  if (gLsp.__bitterStdioLspPool && maxIdleMs <= 0) {
    for (const [key, client] of gLsp.__bitterStdioLspPool.entries()) {
      try {
        client.dispose();
      } catch {
        // Ignore
      }
      gLsp.__bitterStdioLspPool.delete(key);
      disposedStdio += 1;
    }
  }

  return {
    disposedTs,
    disposedStdio,
    remainingTs: gLsp.__bitterTsLspPool?.size ?? 0,
  };
}

export function getActiveLspCounts(): { tsServices: number; stdioClients: number } {
  return {
    tsServices: gLsp.__bitterTsLspPool?.size ?? 0,
    stdioClients: gLsp.__bitterStdioLspPool?.size ?? 0,
  };
}
