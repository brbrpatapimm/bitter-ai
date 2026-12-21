import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { redactSecrets } from "@/lib/secret-mask";

const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const SPILL_ID_RE = /^[a-z0-9_-]{8,64}$/i;
export const DEFAULT_SPILL_MAX_BYTES = 512 * 1024;
export const DEFAULT_SPILL_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SPILLS_PER_WORKSPACE = 20;

export interface SavedTerminalSpill {
  spillId: string;
  filePath: string;
  totalLines: number;
  totalChars: number;
  byteSize: number;
  truncatedToMaxBytes: boolean;
}

export interface ReadTerminalSpillResult {
  ok: boolean;
  spillId: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  content?: string;
  error?: string;
}

export function stripAnsiAndRedact(raw: string, knownSecrets?: Iterable<string>): string {
  const cleaned = (raw || "").replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n");
  return redactSecrets(cleaned, knownSecrets);
}

export function getWorkspaceSpillDir(cwd: string, baseDataDir?: string): string {
  const normRoot = path.resolve(cwd).toLowerCase();
  const wsHash = crypto.createHash("sha1").update(normRoot).digest("hex").slice(0, 16);
  const root = baseDataDir ?? getBitterDataDir();
  return path.join(root, "terminal-spill", wsHash);
}

export function pruneTerminalSpills(options: {
  cwd: string;
  baseDataDir?: string;
  ttlMs?: number;
  maxFiles?: number;
}): number {
  const dir = getWorkspaceSpillDir(options.cwd, options.baseDataDir);
  if (!fs.existsSync(dir)) return 0;
  const ttlMs = options.ttlMs ?? DEFAULT_SPILL_TTL_MS;
  const maxFiles = options.maxFiles ?? MAX_SPILLS_PER_WORKSPACE;
  const now = Date.now();

  const entries: Array<{ name: string; full: string; mtimeMs: number }> = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".log")) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) entries.push({ name, full, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore racing entry
      }
    }
  } catch {
    return 0;
  }

  let removed = 0;
  const survivors: typeof entries = [];
  for (const item of entries) {
    if (ttlMs >= 0 && now - item.mtimeMs > ttlMs) {
      try {
        fs.unlinkSync(item.full);
        removed += 1;
      } catch {
        // Ignore cleanup failure
      }
    } else {
      survivors.push(item);
    }
  }

  if (survivors.length > maxFiles) {
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toDrop = survivors.slice(0, survivors.length - maxFiles);
    for (const item of toDrop) {
      try {
        fs.unlinkSync(item.full);
        removed += 1;
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  return removed;
}

export function saveRedactedTerminalSpill(options: {
  cwd: string;
  rawOutput: string;
  knownSecrets?: Iterable<string>;
  baseDataDir?: string;
  maxBytes?: number;
  ttlMs?: number;
}): SavedTerminalSpill {
  const dir = getWorkspaceSpillDir(options.cwd, options.baseDataDir);
  fs.mkdirSync(dir, { recursive: true });
  pruneTerminalSpills({
    cwd: options.cwd,
    baseDataDir: options.baseDataDir,
    ttlMs: options.ttlMs ?? DEFAULT_SPILL_TTL_MS,
    maxFiles: MAX_SPILLS_PER_WORKSPACE - 1,
  });

  // Always redact secrets BEFORE writing anything to disk
  const redacted = stripAnsiAndRedact(options.rawOutput, options.knownSecrets);
  const maxBytes = Math.max(4096, options.maxBytes ?? DEFAULT_SPILL_MAX_BYTES);
  let buf = Buffer.from(redacted, "utf8");
  let truncatedToMaxBytes = false;
  if (buf.length > maxBytes) {
    const suffix = Buffer.from("\n... [spill truncated to workspace maxBytes cap]\n", "utf8");
    const keep = Math.max(1024, maxBytes - suffix.length);
    buf = Buffer.concat([buf.subarray(0, keep), suffix]);
    truncatedToMaxBytes = true;
  }

  const finalText = buf.toString("utf8");
  const totalLines = finalText ? finalText.split("\n").length : 0;
  const spillId = `spill_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const filePath = path.join(dir, `${spillId}.log`);
  writeFileAtomicSync(filePath, buf);

  return {
    spillId,
    filePath,
    totalLines,
    totalChars: finalText.length,
    byteSize: buf.length,
    truncatedToMaxBytes,
  };
}

export function readTerminalSpillRange(options: {
  cwd: string;
  spillId: string;
  startLine?: number;
  endLine?: number;
  baseDataDir?: string;
  ttlMs?: number;
}): ReadTerminalSpillResult {
  const spillId = (options.spillId || "").trim();
  if (!SPILL_ID_RE.test(spillId)) {
    return { ok: false, spillId, error: "Invalid spillId format." };
  }
  const dir = getWorkspaceSpillDir(options.cwd, options.baseDataDir);
  const resolvedDir = path.resolve(dir);
  const target = path.resolve(resolvedDir, `${spillId}.log`);
  if (!target.startsWith(`${resolvedDir}${path.sep}`)) {
    return { ok: false, spillId, error: "Spill path escapes workspace spill directory." };
  }
  if (!fs.existsSync(target)) {
    return { ok: false, spillId, error: "Spill artifact not found or belongs to another workspace." };
  }
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, spillId, error: "Refused to read non-regular spill artifact." };
    }
    const ttlMs = options.ttlMs ?? DEFAULT_SPILL_TTL_MS;
    if (ttlMs >= 0 && Date.now() - st.mtimeMs > ttlMs) {
      try { fs.unlinkSync(target); } catch { /* ignore */ }
      return { ok: false, spillId, error: "Spill artifact expired." };
    }
    const lines = fs.readFileSync(target, "utf8").split("\n");
    const totalLines = lines.length;
    const start = Math.max(1, Math.min(options.startLine ?? 1, Math.max(1, totalLines)));
    const requestedEnd = options.endLine ?? start + 119;
    const end = Math.max(start, Math.min(requestedEnd, start + 199, totalLines));
    const slice = lines
      .slice(start - 1, end)
      .map((l, idx) => `${start + idx}: ${l}`)
      .join("\n");
    return { ok: true, spillId, startLine: start, endLine: end, totalLines, content: slice };
  } catch (err) {
    return { ok: false, spillId, error: err instanceof Error ? err.message : String(err) };
  }
}
