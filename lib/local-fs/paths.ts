import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

export const IMAGE_MIME_MAP: Record<string, string> = {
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
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
  ".mp4", ".mov", ".mp3", ".wav", ".zip", ".rar", ".7z",
  ".tar", ".gz", ".exe", ".dll", ".pdb", ".so", ".dylib",
  ".pdf", ".woff", ".woff2", ".ttf", ".otf", ".sqlite", ".db",
]);

export interface LocalWorkspaceFileEntry {
  id: string;
  workspace_id: string;
  path: string;
  content: string;
  storage_path: string | null;
  updated_at: string;
}

export const MAX_EAGER_WORKSPACE_CONTENT_BYTES = 2 * 1024 * 1024;

export function listLocalWorkspaceFiles(
  cwd: string,
  workspaceId: string,
  maxFiles = 60
): LocalWorkspaceFileEntry[] {
  const root = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : getDefaultLocalCwd();
  const results: LocalWorkspaceFileEntry[] = [];
  let eagerBytesLoaded = 0;

  const tryCollectFile = (abs: string) => {
    try {
      const stat = fs.statSync(abs);
      if (stat.size > 120_000) return;
      const rel = path.relative(root, abs).replace(/\\/g, "/");
      if (eagerBytesLoaded + stat.size > MAX_EAGER_WORKSPACE_CONTENT_BYTES) {
        results.push({
          id: `local:${rel}`,
          workspace_id: workspaceId,
          path: rel,
          content: "",
          storage_path: abs,
          updated_at: stat.mtime.toISOString(),
        });
        return;
      }
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, 1024).includes(0)) return;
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
  };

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
        if (!IGNORED_DIRS.has(d.name) && !d.name.startsWith(".")) {
          walk(path.join(dir, d.name), depth + 1);
        }
        continue;
      }
      if (!BINARY_EXTENSIONS.has(path.extname(d.name).toLowerCase())) {
        tryCollectFile(path.join(dir, d.name));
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
