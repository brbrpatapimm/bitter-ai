import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveLocalPath } from "@/lib/local-fs";

export function findInstalledChromiumBinary(): string | null {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";

  const candidates = [
    path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
  ];

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return null;
}

export function normalizePreviewTargetUrl(
  rawTarget: string,
  cwd: string
): { ok: true; url: string; resolvedPath?: string } | { ok: false; error: string } {
  const trimmed = (rawTarget || "").trim();
  if (!trimmed) {
    return { ok: false, error: "Preview target (local HTML file path or localhost/URL) is required." };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "Only http:// and https:// URLs are supported." };
      }
      return { ok: true, url: parsed.toString() };
    } catch {
      return { ok: false, error: `Invalid URL: ${trimmed}` };
    }
  }

  if (/^file:\/\//i.test(trimmed)) {
    return { ok: true, url: trimmed };
  }

  const resolved = resolveLocalPath(trimmed, cwd);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `Local file not found: ${resolved}` };
  }
  return { ok: true, url: pathToFileURL(resolved).toString(), resolvedPath: resolved };
}

export function getPreviewOutputDir(): string {
  const dir = path.join(os.homedir(), ".bitter-ai", "previews");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const PREVIEW_MAX_FILES = 36;
const CACHE_SCRIPT_MAX_AGE_MS = 60 * 60_000;

function prunePreviewFolder(previewDir: string): void {
  if (!fs.existsSync(previewDir)) return;
  const files = fs
    .readdirSync(previewDir)
    .map((name) => {
      const full = path.join(previewDir, name);
      try {
        const st = fs.statSync(full);
        return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
      } catch {
        return null;
      }
    })
    .filter((f): f is { full: string; mtimeMs: number } => f !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of files.slice(PREVIEW_MAX_FILES)) {
    try {
      fs.unlinkSync(stale.full);
    } catch {
      // Ignore file-in-use errors
    }
  }
}

function pruneScreenCapCache(cacheDir: string): void {
  if (!fs.existsSync(cacheDir)) return;
  const cutoff = Date.now() - CACHE_SCRIPT_MAX_AGE_MS;
  for (const name of fs.readdirSync(cacheDir)) {
    if (!/^screen-cap-.*\.(?:ps1|png|jpg)$/i.test(name)) continue;
    const full = path.join(cacheDir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(full);
    } catch {
      // Ignore
    }
  }
}

/**
 * Non-blocking LRU cleanup for `~/.bitter-ai/previews` (keep latest 36 files)
 * and stale `~/.bitter-ai/cache/screen-cap-*.ps1` (>1h old).
 */
export function pruneBitterTempArtifacts(): void {
  try {
    prunePreviewFolder(path.join(os.homedir(), ".bitter-ai", "previews"));
    pruneScreenCapCache(path.join(os.homedir(), ".bitter-ai", "cache"));
  } catch {
    // Non-critical housekeeping
  }
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

/**
 * Starts a short-lived loopback-only (`127.0.0.1:0`) static HTTP server for local HTML files
 * so `<script type="module">` imports and relative `fetch()` calls never fail Chromium's `file://` CORS block.
 */
export async function startEphemeralPreviewHttpServer(
  rootDir: string,
  targetFile: string
): Promise<{ server: http.Server; url: string }> {
  const safeRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetFile);
  const serveRoot = absTarget.toLowerCase().startsWith(`${safeRoot.toLowerCase()}${path.sep}`)
    ? safeRoot
    : path.dirname(absTarget);
  const relUrlPath = path.relative(serveRoot, absTarget).replace(/\\/g, "/");

  const server = http.createServer((req, res) => {
    try {
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      const reqRel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
      const candidate = path.resolve(serveRoot, reqRel);
      const normRoot = serveRoot.toLowerCase();
      const normCand = candidate.toLowerCase();
      if (normCand !== normRoot && !normCand.startsWith(`${normRoot}${path.sep}`)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(candidate).toLowerCase();
      res.writeHead(200, {
        "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(candidate).pipe(res);
    } catch {
      res.writeHead(500);
      res.end("Internal Error");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    server,
    url: `http://127.0.0.1:${port}/${relUrlPath.split("/").map(encodeURIComponent).join("/")}`,
  };
}
