import "server-only";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractOfficeTextFromFile, extractPdfTextFromBuffer } from "@/lib/doc-extract";
import { distillShellOutput } from "@/lib/efficiency-engine";
import {
  getWarmPowerShellManager,
  shouldUseWarmPowerShell,
  shutdownWarmPowerShellWorker,
} from "@/lib/warm-shell";

export function isLocalDesktopRuntime(): boolean {
  return process.env.BITTER_LOCAL_MODE === "1";
}

export function getDefaultLocalCwd(): string {
  const home = os.homedir();
  const downloads = path.join(home, "Downloads");
  return fs.existsSync(downloads) ? downloads : home;
}

export function resolveLocalPath(rawPath: string | undefined, cwd: string): string {
  const base = cwd && fs.existsSync(cwd) ? cwd : getDefaultLocalCwd();
  const input = (rawPath || "").trim().replace(/^["']|["']$/g, "");
  if (!input || input === ".") return base;

  const lower = input.toLowerCase();
  if (lower === "~" || lower === "home") return os.homedir();
  if (lower === "downloads") return path.join(os.homedir(), "Downloads");
  if (lower === "desktop") return path.join(os.homedir(), "Desktop");
  if (lower === "documents") return path.join(os.homedir(), "Documents");
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }

  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(base, input);
}

export function listLocalEntries(
  rawPath: string | undefined,
  cwd: string
): { resolvedDir: string; entries: string[]; error?: string } {
  const resolvedDir = resolveLocalPath(rawPath, cwd);
  try {
    const dirents = fs.readdirSync(resolvedDir, { withFileTypes: true });
    const entries = dirents
      .slice(0, 120)
      .map((d) => `${d.isDirectory() ? "[DIR]" : "[FILE]"} ${d.name}`);
    return { resolvedDir, entries };
  } catch (err) {
    return {
      resolvedDir,
      entries: [],
      error: err instanceof Error ? err.message : "Failed to read directory",
    };
  }
}

const IMAGE_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
};

export function readLocalImageAsDataUrl(
  rawPath: string,
  cwd: string
): { resolvedPath: string; dataUrl?: string; mimeType?: string; size?: number; error?: string } {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return { resolvedPath, error: "Path is a directory, not an image file." };
    }
    if (stat.size > 12_000_000) {
      return { resolvedPath, error: "Image is too large (max 12 MB)." };
    }
    const ext = path.extname(resolvedPath).toLowerCase();
    const mimeType = IMAGE_MIME_MAP[ext];
    if (!mimeType) {
      return {
        resolvedPath,
        error: `Unsupported image extension '${ext}'. Supported: png, jpg, jpeg, webp, gif, bmp.`,
      };
    }
    const b64 = fs.readFileSync(resolvedPath).toString("base64");
    return {
      resolvedPath,
      dataUrl: `data:${mimeType};base64,${b64}`,
      mimeType,
      size: stat.size,
    };
  } catch (err) {
    return {
      resolvedPath,
      error: err instanceof Error ? err.message : "Failed to read image file",
    };
  }
}

interface CachedUtf8File {
  mtimeMs: number;
  size: number;
  content: string;
  bytes: number;
}

const MAX_READ_CACHE_FILES = 40;
const MAX_READ_CACHE_BYTES = 12 * 1024 * 1024;
const localReadCache = new Map<string, CachedUtf8File>();
let localReadCacheBytes = 0;

function readUtf8WithMtimeCache(resolvedPath: string, stat: fs.Stats): string {
  const cached = localReadCache.get(resolvedPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    // Refresh LRU order
    localReadCache.delete(resolvedPath);
    localReadCache.set(resolvedPath, cached);
    return cached.content;
  }
  let content: string;
  if (stat.size > 2_000_000) {
    // Bounded 2MB read avoids loading 500MB+ logs/dumps into V8 heap before truncating
    const fd = fs.openSync(resolvedPath, "r");
    try {
      const buf = Buffer.allocUnsafe(2_000_000);
      const bytesRead = fs.readSync(fd, buf, 0, 2_000_000, 0);
      content = buf.toString("utf8", 0, bytesRead) + "\n... (truncated at 2MB)";
    } finally {
      fs.closeSync(fd);
    }
  } else {
    content = fs.readFileSync(resolvedPath, "utf8");
  }
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= 2_500_000) {
    if (cached) {
      localReadCacheBytes = Math.max(0, localReadCacheBytes - cached.bytes);
      localReadCache.delete(resolvedPath);
    }
    while (
      localReadCache.size >= MAX_READ_CACHE_FILES ||
      localReadCacheBytes + bytes > MAX_READ_CACHE_BYTES
    ) {
      const oldestKey = localReadCache.keys().next().value;
      if (!oldestKey) break;
      const old = localReadCache.get(oldestKey);
      if (old) localReadCacheBytes = Math.max(0, localReadCacheBytes - old.bytes);
      localReadCache.delete(oldestKey);
    }
    localReadCache.set(resolvedPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      content,
      bytes,
    });
    localReadCacheBytes += bytes;
  }
  return content;
}

export function invalidateLocalFileReadCache(rawPath?: string, cwd?: string): void {
  if (!rawPath) {
    localReadCache.clear();
    localReadCacheBytes = 0;
    return;
  }
  const resolved = cwd ? resolveLocalPath(rawPath, cwd) : path.resolve(rawPath);
  const existing = localReadCache.get(resolved);
  if (existing) {
    localReadCacheBytes = Math.max(0, localReadCacheBytes - existing.bytes);
    localReadCache.delete(resolved);
  }
}

export function getLocalFileReadCacheStats(): { files: number; bytes: number } {
  return { files: localReadCache.size, bytes: localReadCacheBytes };
}

export function readLocalFile(
  rawPath: string,
  cwd: string
): { resolvedPath: string; content?: string; error?: string } {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return { resolvedPath, error: "Path is a directory; use list_files." };
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    if (ext in IMAGE_MIME_MAP) {
      return {
        resolvedPath,
        error: "This is an image file. Use inspect_image(path) to visually inspect and read its contents.",
      };
    }

    if (ext === ".pdf") {
      const buf = fs.readFileSync(resolvedPath);
      const extracted = extractPdfTextFromBuffer(buf);
      return {
        resolvedPath,
        content: extracted
          ? extracted.slice(0, 120_000)
          : "(PDF has no extractable text layer — it may be a scanned image PDF)",
      };
    }

    if ([".docx", ".xlsx", ".pptx"].includes(ext)) {
      const extracted = extractOfficeTextFromFile(resolvedPath);
      return {
        resolvedPath,
        content: extracted
          ? extracted.slice(0, 120_000)
          : "(No readable text found in Office document)",
      };
    }

    return { resolvedPath, content: readUtf8WithMtimeCache(resolvedPath, stat) };
  } catch (err) {
    return {
      resolvedPath,
      error: err instanceof Error ? err.message : "Failed to read file",
    };
  }
}

/**
 * Computes a deterministic 3-char hex line anchor hash (FNV-1a 32-bit over trimmed line content)
 * so hash-anchored edits (`42#a9f`) stay immune to CRLF/trailing-whitespace drift while catching
 * stale line numbers immediately.
 */
export function computeLineHash(line: string): string {
  const normalized = line.trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) & 0xfff).toString(16).padStart(3, "0");
}

/**
 * Prefixes file lines with 1-based line numbers (`1: ...`) and optional slice range.
 */
export function formatFileWithLineNumbers(
  content: string,
  startLine?: number,
  endLine?: number
): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const start = Math.max(1, typeof startLine === "number" && Number.isFinite(startLine) ? Math.floor(startLine) : 1);
  const end =
    typeof endLine === "number" && Number.isFinite(endLine)
      ? Math.max(start, Math.floor(endLine))
      : lines.length;
  return lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}: ${line}`)
    .join("\n");
}

/**
 * Prefixes file lines with 1-based line numbers AND 3-char content hashes (`42#a9f: ...`)
 * enabling token-efficient hash-anchored edits (`start_anchor` / `end_anchor` / `insert_after`)
 * without copy-pasting verbatim target blocks.
 */
export function formatFileWithHashAnchors(
  content: string,
  startLine?: number,
  endLine?: number,
  options?: { maxUnslicedLines?: number; maxSliceLines?: number; includeHeader?: boolean }
): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const totalLines = lines.length;
  const hasExplicitRange =
    (typeof startLine === "number" && Number.isFinite(startLine)) ||
    (typeof endLine === "number" && Number.isFinite(endLine));
  const start = Math.max(
    1,
    typeof startLine === "number" && Number.isFinite(startLine) ? Math.floor(startLine) : 1
  );
  let end =
    typeof endLine === "number" && Number.isFinite(endLine)
      ? Math.max(start, Math.min(totalLines, Math.floor(endLine)))
      : totalLines;

  let truncatedNote = "";
  if (!hasExplicitRange && options?.maxUnslicedLines && totalLines > options.maxUnslicedLines) {
    end = Math.min(totalLines, start + options.maxUnslicedLines - 1);
    truncatedNote = `\n... [Showing lines ${start}-${end} of ${totalLines} total. Pass start_line/end_line or use search_code/read_symbol to inspect other sections.]`;
  } else if (hasExplicitRange && options?.maxSliceLines && end - start + 1 > options.maxSliceLines) {
    end = Math.min(totalLines, start + options.maxSliceLines - 1);
    truncatedNote = `\n... [Window capped at ${options.maxSliceLines} lines (${start}-${end} of ${totalLines}). Pass a narrower start_line/end_line for further lines.]`;
  }

  const body = lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}#${computeLineHash(line)}: ${line}`)
    .join("\n");

  const header =
    options?.includeHeader && (hasExplicitRange || totalLines > (options.maxUnslicedLines ?? 450))
      ? `[Lines ${start}-${end} of ${totalLines} total]\n`
      : "";
  return `${header}${body}${truncatedNote}`;
}

export function writeLocalFile(rawPath: string, content: string, cwd: string): string {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  fs.writeFileSync(resolvedPath, content, "utf8");
  invalidateLocalFileReadCache(resolvedPath);
  return resolvedPath;
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "target",
  "dist",
  "build",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vs",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".mp4",
  ".mov",
  ".mp3",
  ".wav",
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".exe",
  ".dll",
  ".pdb",
  ".so",
  ".dylib",
  ".pdf",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".sqlite",
  ".db",
]);

export interface LocalWorkspaceFileEntry {
  id: string;
  workspace_id: string;
  path: string;
  content: string;
  storage_path: string | null;
  updated_at: string;
}

const MAX_EAGER_WORKSPACE_CONTENT_BYTES = 2 * 1024 * 1024;

export function listLocalWorkspaceFiles(
  cwd: string,
  workspaceId: string,
  maxFiles = 60
): LocalWorkspaceFileEntry[] {
  const root = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : getDefaultLocalCwd();
  const results: LocalWorkspaceFileEntry[] = [];
  let eagerBytesLoaded = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || results.length >= maxFiles) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const d of dirents) {
      if (results.length >= maxFiles) break;
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name) || d.name.startsWith(".")) continue;
        walk(path.join(dir, d.name), depth + 1);
        continue;
      }

      const ext = path.extname(d.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;

      const abs = path.join(dir, d.name);
      try {
        const stat = fs.statSync(abs);
        if (stat.size > 120_000) continue;
        const rel = path.relative(root, abs).replace(/\\/g, "/");
        // Bound eager content payload to 2MB total so workspace refresh never bloats browser RAM
        if (eagerBytesLoaded + stat.size > MAX_EAGER_WORKSPACE_CONTENT_BYTES) {
          results.push({
            id: `local:${rel}`,
            workspace_id: workspaceId,
            path: rel,
            content: "",
            storage_path: abs,
            updated_at: stat.mtime.toISOString(),
          });
          continue;
        }
        const buf = fs.readFileSync(abs);
        // Skip binary files containing null bytes
        if (buf.subarray(0, 1024).includes(0)) continue;
        eagerBytesLoaded += buf.length;
        results.push({
          id: `local:${rel}`,
          workspace_id: workspaceId,
          path: rel,
          content: buf.toString("utf8"),
          storage_path: abs,
          updated_at: stat.mtime.toISOString(),
        });
      } catch {
        // Skip unreadable files
      }
    }
  };

  walk(root, 0);
  return results;
}

export function deleteLocalFileSafe(relPath: string, cwd: string): void {
  const root = path.resolve(cwd);
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  const candidate = path.isAbsolute(relPath) ? path.resolve(relPath) : path.resolve(realRoot, relPath);

  const isWin = process.platform === "win32";
  const checkContained = (p: string): boolean => {
    const a = isWin ? realRoot.toLowerCase() : realRoot;
    const b = isWin ? p.toLowerCase() : p;
    const rel = path.relative(a, b);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  };

  if (!checkContained(candidate)) {
    throw new Error("Path escapes workspace folder");
  }

  // Verify parent directory realpath so symlinks/junctions inside cwd cannot unlink outside workspace
  const parentDir = path.dirname(candidate);
  if (fs.existsSync(parentDir)) {
    const realParent = fs.realpathSync(parentDir);
    const realCandidate = path.join(realParent, path.basename(candidate));
    if (!checkContained(realCandidate)) {
      throw new Error("Path escapes workspace folder");
    }
  }

  if (fs.existsSync(candidate)) {
    const lstat = fs.lstatSync(candidate);
    if (lstat.isSymbolicLink()) {
      throw new Error("Deleting symlinks directly is not allowed");
    }
    if (lstat.isFile()) {
      fs.unlinkSync(candidate);
    }
  }
}

/**
 * Normalizes common Unix/bash patterns that LLMs frequently emit on Windows PowerShell 5.1:
 * - Converts `/mnt/c/...` WSL paths into `C:/...`
 * - Splits unquoted top-level `&&` chains into PowerShell 5.1-safe conditional blocks
 */
export function normalizeWindowsPowerShellCommand(raw: string): string {
  // 1. Convert WSL-style `/mnt/c/...` paths (ignoring URLs like https://.../mnt/c/)
  let cmd = raw.replace(/(^|[\s"'=])\/mnt\/([a-zA-Z])\//g, (_m, pre: string, drive: string) => {
    return `${pre}${drive.toUpperCase()}:/`;
  });

  // 2. Normalize bash null redirections (`2>/dev/null` or `2>nul` -> `2>$null`) & `| head`/`| tail` anywhere in pipeline
  cmd = cmd
    .replace(/\b2\s*>\s*\/dev\/null\b/gi, "2>$null")
    .replace(/\b2\s*>\s*nul\b/gi, "2>$null")
    .replace(/\b1\s*>\s*\/dev\/null\b/gi, ">$null")
    .replace(/\|\s*head\s+(?:-n\s*|-)?(\d+)(?=\s*(?:\||;|$))/gi, "| Select-Object -First $1")
    .replace(/\|\s*tail\s+(?:-n\s*|-)?(\d+)(?=\s*(?:\||;|$))/gi, "| Select-Object -Last $1");

  // 3. Split top-level unquoted `&&` segments safely
  const segments: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;
  let parenDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const prev = i > 0 ? cmd[i - 1] : "";

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== "`" && prev !== "\\") {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "(") parenDepth++;
      else if (ch === ")" && parenDepth > 0) parenDepth--;
      else if (ch === "{") braceDepth++;
      else if (ch === "}" && braceDepth > 0) braceDepth--;

      if (
        ch === "&" &&
        cmd[i + 1] === "&" &&
        parenDepth === 0 &&
        braceDepth === 0
      ) {
        const part = buf.trim();
        if (part) segments.push(part);
        buf = "";
        i++; // skip second '&'
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());

  if (segments.length <= 1) return cmd;

  // Nest segments right-to-left: `$LASTEXITCODE = 0; s1; if ($? -and ($LASTEXITCODE -eq 0)) { ... }`
  let nested = `$LASTEXITCODE = 0; ${segments[segments.length - 1]}`;
  for (let i = segments.length - 2; i >= 0; i--) {
    nested = `$LASTEXITCODE = 0; ${segments[i]}; if ($? -and ($LASTEXITCODE -eq 0)) { ${nested} }`;
  }
  return nested;
}

/**
 * Fast-fails bash-only loops/utilities on Windows PowerShell 5.1 before wasting process spawns,
 * guiding the model directly to native code intelligence tools or PowerShell cmdlets.
 */
export function detectUnsupportedBashInWindows(cmd: string): string | null {
  const s = cmd.trim();
  if (
    /\bfor\s+[a-zA-Z_]\w*\s+in\b[\s\S]*;\s*do\b/i.test(s) ||
    /^\s*(?:grep|sed|awk|wc)\b/i.test(s) ||
    /\|\s*(?:grep|sed|awk|wc|uniq)\b/i.test(s) ||
    /\bdir\s+[^|;&\n]+\s+\/[sb]\b/i.test(s) ||
    /\bdir\s+\/[sb]\b/i.test(s)
  ) {
    return (
      "Windows PowerShell 5.1 does not support bash syntax or CMD /s /b switches on dir. " +
      "Use Bitter AI's native tools instead: search_code, find_symbol, get_dependency_graph, list_files, read_file " +
      "— or use PowerShell cmdlets (Get-ChildItem -Recurse -File, Select-String, Measure-Object -Line)."
    );
  }
  return null;
}

const HEAVY_COMMAND_TIMEOUT_RE =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|create|update|upgrade|run\s+(?:build|test|tauri(?::build)?))|npx\s+(?:--yes\s+)?(?:create-|shadcn|next\s+build|vite\s+build|vitest|jest|tsc|tauri)|(?:pip|pip3|uv)\s+(?:install|sync|add)|python\s+-m\s+pip\s+install|cargo\s+(?:build|test|check|run|install)|next\s+build|vite\s+build|pytest|git\s+clone|winget\s+install|choco\s+install)\b/i;

const SLOW_GIT_HISTORY_RE =
  /\bgit\b(?:\s+-c\s+\S+)*\s+(?:log\b[\s\S]*(?:\s-[SGL]\b|--pickaxe-all)|blame\b)/i;

/**
 * Computes an adaptive command timeout so heavy package installs / builds never die
 * at 25s, expensive git pickaxe/blame walks fail fast (12s) on giant/partial clones,
 * and standard shell lookups remain cleanly bounded at 45s.
 */
export function resolveAdaptiveCommandTimeoutMs(
  command: string,
  explicitTimeoutMs?: number
): number {
  if (typeof explicitTimeoutMs === "number" && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0) {
    return Math.min(300_000, Math.max(5_000, Math.floor(explicitTimeoutMs)));
  }
  if (SLOW_GIT_HISTORY_RE.test(command)) {
    return 12_000;
  }
  return HEAVY_COMMAND_TIMEOUT_RE.test(command) ? 180_000 : 45_000;
}

/**
 * Strips Bitter AI's own standalone Next.js server env vars (`NODE_ENV=production`,
 * `PORT=3000`, `HOSTNAME`, `__NEXT_PRIVATE_*`) so user project installs (`npm install`
 * devDependencies) and dev servers never collide with Bitter AI's host process.
 */
export function buildSanitizedChildEnv(
  overrides?: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const stripKeys = [
    "NODE_ENV",
    "PORT",
    "HOSTNAME",
    "NEXT_RUNTIME",
    "NEXT_DEPLOYMENT_ID",
    "__NEXT_PRIVATE_ORIGIN",
    "__NEXT_PRIVATE_RENDER_WORKER",
    "__NEXT_PRIVATE_STANDALONE_CONFIG",
    "__NEXT_PRIVATE_PREBUNDLED_REACT",
    "BITTER_LOCAL_MODE",
    "BITTER_SERVER_PORT",
  ];
  for (const key of stripKeys) {
    delete env[key];
  }
  env.CI = "1";
  env.FORCE_COLOR = "0";
  env.NO_COLOR = "1";
  env.npm_config_yes = "true";
  env.npm_config_audit = "false";
  env.npm_config_fund = "false";
  env.NEXT_TELEMETRY_DISABLED = "1";
  env.DO_NOT_TRACK = "1";
  env.PYTHONIOENCODING = "utf-8";
  env.PYTHONUTF8 = "1";

  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return env;
}

export function killCommandProcessTree(pid: number | undefined, proc?: { kill: (sig?: NodeJS.Signals) => boolean }): void {
  if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 4000,
      });
    } catch {
      // Fallback to direct kill below
    }
  }
  try {
    proc?.kill("SIGKILL");
  } catch {
    // Ignore kill failure
  }
}

export function prewarmLocalShellWorker(): void {
  if (process.platform !== "win32") return;
  getWarmPowerShellManager().prewarm({
    buildEnv: () => buildSanitizedChildEnv(),
    killTree: killCommandProcessTree,
  });
}

export { shutdownWarmPowerShellWorker };

export async function executeLocalShellCommand(
  command: string,
  cwd: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<{ output: string; exitCode: number; cwd: string }> {
  const trimmed = command.trim();
  const activeDir = cwd && fs.existsSync(cwd) ? cwd : getDefaultLocalCwd();

  if (options?.signal?.aborted) {
    return { output: "Command aborted by user.", exitCode: 130, cwd: activeDir };
  }

  if (!trimmed) {
    return { output: "Command is empty.", exitCode: 1, cwd: activeDir };
  }

  // Handle pure `cd <dir>` / `Set-Location <dir>` natively so CWD persists across tool calls
  if (/^cd$/i.test(trimmed)) {
    return { output: activeDir, exitCode: 0, cwd: activeDir };
  }

  const cdMatch = trimmed.match(/^(?:cd|set-location)\s+(.+)$/i);
  if (cdMatch && !/[;&|]/.test(cdMatch[1])) {
    const rawTarget = cdMatch[1].replace(/^\/mnt\/([a-zA-Z])\//, (_m, d: string) => `${d.toUpperCase()}:/`);
    const targetPath = resolveLocalPath(rawTarget, activeDir);
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      return {
        output: `Active directory: ${targetPath}`,
        exitCode: 0,
        cwd: targetPath,
      };
    }
    return {
      output: `Directory not found: ${cdMatch[1]}`,
      exitCode: 1,
      cwd: activeDir,
    };
  }

  const isWin = process.platform === "win32";
  if (isWin) {
    const bashErr = detectUnsupportedBashInWindows(trimmed);
    if (bashErr) {
      return { output: bashErr, exitCode: 1, cwd: activeDir };
    }
  }
  const effectiveCmd = isWin ? normalizeWindowsPowerShellCommand(trimmed) : trimmed;
  const timeoutMs = resolveAdaptiveCommandTimeoutMs(trimmed, options?.timeoutMs);

  // Fast-path: execute routine Windows PowerShell commands inside the persistent warm worker
  // (eliminates 2-4s powershell.exe cold-start tax per command while keeping full scope/cwd isolation).
  if (
    isWin &&
    shouldUseWarmPowerShell(effectiveCmd) &&
    !HEAVY_COMMAND_TIMEOUT_RE.test(trimmed)
  ) {
    const slowGitHint = SLOW_GIT_HISTORY_RE.test(trimmed)
      ? "\nHint: `git log -S/-G/-L` and `git blame` scan deep history and stall on large/partial clones. Use `search_code`, `find_symbol`, or bounded `git log -n 5 --oneline <file>` instead."
      : "";
    const warmRes = await getWarmPowerShellManager().tryRun({
      command: effectiveCmd,
      cwd: activeDir,
      timeoutMs,
      signal: options?.signal,
      slowGitHint,
      deps: {
        buildEnv: () => buildSanitizedChildEnv(),
        killTree: killCommandProcessTree,
      },
    });
    if (warmRes) {
      return {
        output: warmRes.output,
        exitCode: warmRes.exitCode,
        cwd: warmRes.cwd,
      };
    }
  }

  const utf8PrefixedCmd = isWin
    ? `$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${effectiveCmd}`
    : effectiveCmd;
  const bin = isWin ? "powershell.exe" : "sh";
  const args = isWin
    ? ["-NoProfile", "-NonInteractive", "-Command", utf8PrefixedCmd]
    : ["-c", utf8PrefixedCmd];
  const childEnv = buildSanitizedChildEnv();

  const signal = options?.signal;

  return await new Promise((resolve) => {
    const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let proc: ReturnType<typeof spawn> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      if (proc) {
        killCommandProcessTree(proc.pid, proc);
      }
      const partial = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
      finish(
        partial
          ? `${partial.slice(0, 12_000)}\n... (command aborted by user; child process tree terminated cleanly)`
          : "Command aborted by user (child process tree terminated cleanly).",
        130
      );
    };

    const finish = (output: string, exitCode: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ output, exitCode, cwd: activeDir });
    };

    try {
      proc = spawn(bin, args, {
        cwd: activeDir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } catch (err) {
      finish(err instanceof Error ? err.message : "Failed to spawn command", 1);
      return;
    }

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      timedOut = true;
      if (proc) {
        killCommandProcessTree(proc.pid, proc);
      }
      const secs = Math.round(timeoutMs / 1000);
      const slowGitHint = SLOW_GIT_HISTORY_RE.test(trimmed)
        ? "\nHint: `git log -S/-G/-L` and `git blame` scan deep history and stall on large/partial clones. Use `search_code`, `find_symbol`, or bounded `git log -n 5 --oneline <file>` instead."
        : "";
      const partial = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
      finish(
        partial
          ? `${partial.slice(0, 24_000)}\n... (command timed out after ${secs}s; child process tree terminated cleanly)${slowGitHint}`
          : `Command timed out after ${secs}s (child process tree terminated cleanly).${slowGitHint}`,
        124
      );
    }, timeoutMs);

    proc.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE_BYTES) {
        stdout += chunk.toString("utf8");
      }
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE_BYTES) {
        stderr += chunk.toString("utf8");
      }
    });

    proc.on("error", (err) => {
      if (aborted) return;
      finish(err.message || "Failed to run command", 1);
    });

    proc.on("close", (code) => {
      if (timedOut || aborted) return;
      const exitCode = typeof code === "number" ? code : 0;
      const parts: string[] = [];
      if (stdout.trim()) parts.push(stdout.trimEnd());
      if (stderr.trim()) parts.push(stderr.trimEnd());
      const rawCombined = parts.join("\n");
      const combined = rawCombined
        ? distillShellOutput(rawCombined, { exitCode, maxChars: 18_000 }) || "(completed with no output)"
        : "(completed with no output)";
      finish(combined, exitCode);
    });
  });
}
