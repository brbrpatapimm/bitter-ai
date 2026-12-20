import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractOfficeTextFromFile, extractPdfTextFromBuffer } from "@/lib/doc-extract";
import { IMAGE_MIME_MAP, resolveLocalPath } from "@/lib/local-fs/paths";
import { writeFileAtomicSync, type AtomicWriteSyncOptions } from "@/lib/local-fs/atomic-write";

interface CachedUtf8File {
  mtimeMs: number;
  size: number;
  contentHash: string;
  content: string;
  bytes: number;
}

const MAX_READ_CACHE_FILES = 40;
const MAX_READ_CACHE_BYTES = 12 * 1024 * 1024;
const localReadCache = new Map<string, CachedUtf8File>();
let localReadCacheBytes = 0;

function readUtf8WithMtimeCache(resolvedPath: string, stat: fs.Stats): string {
  // Always read fresh bytes from disk (bounded at 2MB for giant files) so external
  // same-size / same-mtime edits, checkouts, and rollbacks never serve stale bytes.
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
  const contentHash = crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
  const cached = localReadCache.get(resolvedPath);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size &&
    cached.contentHash === contentHash
  ) {
    localReadCache.delete(resolvedPath);
    localReadCache.set(resolvedPath, cached);
    return cached.content;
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
      contentHash,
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

export function invalidateLocalFileReadCacheForWorkspace(workspaceRoot: string): number {
  const cleanRoot = (workspaceRoot || "").trim();
  if (!cleanRoot) return 0;
  const normRoot = path.resolve(cleanRoot).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  let removed = 0;
  for (const [key, entry] of localReadCache.entries()) {
    const normKey = key.replace(/\\/g, "/").toLowerCase();
    if (normKey === normRoot || normKey.startsWith(`${normRoot}/`)) {
      localReadCacheBytes = Math.max(0, localReadCacheBytes - entry.bytes);
      localReadCache.delete(key);
      removed += 1;
    }
  }
  return removed;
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
 * so hash-anchored edits (`42#a9f`) stay immune to CRLF/trailing-whitespace drift.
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

export function formatFileWithLineNumbers(
  content: string,
  startLine?: number,
  endLine?: number
): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const start = Math.max(
    1,
    typeof startLine === "number" && Number.isFinite(startLine) ? Math.floor(startLine) : 1
  );
  const end =
    typeof endLine === "number" && Number.isFinite(endLine)
      ? Math.max(start, Math.floor(endLine))
      : lines.length;
  return lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}: ${line}`)
    .join("\n");
}

function resolveHashAnchorWindow(
  totalLines: number,
  startLine: number | undefined,
  endLine: number | undefined,
  options?: { maxUnslicedLines?: number; maxSliceLines?: number }
): { start: number; end: number; hasExplicitRange: boolean; truncatedNote: string } {
  const hasStart = typeof startLine === "number" && Number.isFinite(startLine);
  const hasEnd = typeof endLine === "number" && Number.isFinite(endLine);
  const hasExplicitRange = hasStart || hasEnd;
  const start = Math.max(1, hasStart ? Math.floor(startLine!) : 1);
  let end = hasEnd ? Math.max(start, Math.min(totalLines, Math.floor(endLine!))) : totalLines;
  let truncatedNote = "";

  if (!hasExplicitRange && options?.maxUnslicedLines && totalLines > options.maxUnslicedLines) {
    end = Math.min(totalLines, start + options.maxUnslicedLines - 1);
    truncatedNote = `\n... [Showing lines ${start}-${end} of ${totalLines} total. Pass start_line/end_line or use search_code/read_symbol to inspect other sections.]`;
  } else if (hasExplicitRange && options?.maxSliceLines && end - start + 1 > options.maxSliceLines) {
    end = Math.min(totalLines, start + options.maxSliceLines - 1);
    truncatedNote = `\n... [Window capped at ${options.maxSliceLines} lines (${start}-${end} of ${totalLines}). Pass a narrower start_line/end_line for further lines.]`;
  }
  return { start, end, hasExplicitRange, truncatedNote };
}

export function formatFileWithHashAnchors(
  content: string,
  startLine?: number,
  endLine?: number,
  options?: { maxUnslicedLines?: number; maxSliceLines?: number; includeHeader?: boolean }
): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const totalLines = lines.length;
  const { start, end, hasExplicitRange, truncatedNote } = resolveHashAnchorWindow(
    totalLines,
    startLine,
    endLine,
    options
  );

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

export function writeLocalFile(
  rawPath: string,
  content: string,
  cwd: string,
  options?: AtomicWriteSyncOptions
): string {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  writeFileAtomicSync(resolvedPath, content, options);
  invalidateLocalFileReadCache(resolvedPath);
  return resolvedPath;
}
