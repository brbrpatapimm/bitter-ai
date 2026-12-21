import "server-only";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkspaceFileFingerprint, WorkspaceStartManifest } from "./types";

const ARTIFACT_DIR_PREFIXES = [
  "node_modules/", "coverage/", ".nyc_output/", ".vitest/", ".pytest_cache/",
  "__pycache__/", ".next/", ".turbo/", ".cache/", "test-results/", "playwright-report/",
];
const EXCLUDED_DEP_DIR_PREFIXES = [
  "node_modules/", ".venv/", "venv/", "vendor/", "target/", ".next/", "dist/", ".turbo/", ".cache/",
];
const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|credentials\.json|secrets?\.json|.*\.pem|.*\.key)$/i;
const ARTIFACT_FILE_RE = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|junit\.xml|.*\.pyc|.*\.pyo|.*\.lcov|.*\.tsbuildinfo)$/i;
const MAX_UNTRACKED_COPY_BYTES = 2 * 1024 * 1024;

export function isExcludedSecretOrDepPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return true;
  if (EXCLUDED_DEP_DIR_PREFIXES.some((p) => norm === p.slice(0, -1) || norm.startsWith(p) || norm.includes(`/${p}`))) {
    return true;
  }
  return SECRET_FILE_RE.test(norm);
}

export function runGitSync(args: string[], cwd: string, input?: string | Buffer): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd, encoding: "utf8", input, maxBuffer: 25 * 1024 * 1024, timeout: 25_000, windowsHide: true,
    });
    return { ok: true, stdout: out, stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") || "",
      stderr: typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") || e.message || "",
    };
  }
}

export function runGitBufferSync(args: string[], cwd: string): { ok: boolean; stdout: Buffer; stderr: string } {
  try {
    const out = execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd, maxBuffer: 25 * 1024 * 1024, timeout: 25_000, windowsHide: true,
    });
    return { ok: true, stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: "" };
  } catch (err) {
    const e = err as { stderr?: string | Buffer; message?: string };
    return { ok: false, stdout: Buffer.alloc(0), stderr: typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") || e.message || "" };
  }
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function isBuildOrTestArtifactPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || norm === "node_modules") return true;
  if (ARTIFACT_DIR_PREFIXES.some((prefix) => norm.startsWith(prefix) || norm.includes(`/${prefix}`))) return true;
  return ARTIFACT_FILE_RE.test(norm);
}

export function normalizeRepoRelPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function isInsideRoot(rootDir: string, candidateAbs: string): boolean {
  const rootNorm = path.resolve(rootDir).toLowerCase();
  const candNorm = path.resolve(candidateAbs).toLowerCase();
  const prefix = rootNorm.endsWith(path.sep) ? rootNorm : `${rootNorm}${path.sep}`;
  return candNorm === rootNorm || candNorm.startsWith(prefix);
}

export function fingerprintFileOnDisk(rootDir: string, relPath: string): { fp: WorkspaceFileFingerprint; buf: Buffer | null } {
  const abs = path.resolve(rootDir, relPath);
  if (!isInsideRoot(rootDir, abs)) {
    return { fp: { existed: false, hash: null, sizeBytes: 0, isBinary: false, isSymlink: false }, buf: null };
  }
  try {
    const lst = fs.lstatSync(abs);
    if (lst.isSymbolicLink()) {
      return { fp: { existed: true, hash: null, sizeBytes: lst.size, isBinary: false, isSymlink: true }, buf: null };
    }
    if (!lst.isFile()) {
      return { fp: { existed: false, hash: null, sizeBytes: 0, isBinary: false, isSymlink: false }, buf: null };
    }
    const buf = fs.readFileSync(abs);
    return {
      fp: { existed: true, hash: sha256Buffer(buf), sizeBytes: buf.length, isBinary: isBinaryBuffer(buf), isSymlink: false },
      buf,
    };
  } catch {
    return { fp: { existed: false, hash: null, sizeBytes: 0, isBinary: false, isSymlink: false }, buf: null };
  }
}

export interface PorcelainEntry {
  xy: string;
  relPath: string;
  origPath?: string;
}

export function parsePorcelainZ(stdout: string): PorcelainEntry[] {
  const tokens = stdout.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const relPath = normalizeRepoRelPath(token.slice(3));
    if (!relPath) continue;
    let origPath: string | undefined;
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      const next = tokens[i + 1];
      if (next) { origPath = normalizeRepoRelPath(next); i += 1; }
    }
    entries.push({ xy, relPath, origPath });
  }
  return entries;
}

export function readHeadBlobFingerprint(gitTopLevel: string, headOid: string, relPath: string): { fp: WorkspaceFileFingerprint; buf: Buffer | null } {
  const res = runGitBufferSync(["show", `${headOid}:${relPath}`], gitTopLevel);
  if (!res.ok) {
    return { fp: { existed: false, hash: null, sizeBytes: 0, isBinary: false, isSymlink: false }, buf: null };
  }
  return {
    fp: { existed: true, hash: sha256Buffer(res.stdout), sizeBytes: res.stdout.length, isBinary: isBinaryBuffer(res.stdout), isSymlink: false },
    buf: res.stdout,
  };
}

function recordOverlayPath(
  gitTopLevel: string,
  relPath: string,
  startOverlay: Map<string, WorkspaceFileFingerprint>,
  startContents: Map<string, Buffer>
): { fp: WorkspaceFileFingerprint; buf: Buffer | null } {
  const res = fingerprintFileOnDisk(gitTopLevel, relPath);
  startOverlay.set(relPath, res.fp);
  if (res.fp.existed && !res.fp.isSymlink && res.buf && res.buf.length <= MAX_UNTRACKED_COPY_BYTES) {
    startContents.set(relPath, res.buf);
  }
  return res;
}

export function captureWorkspaceStartManifest(gitTopLevel: string): WorkspaceStartManifest {
  const headRes = runGitSync(["rev-parse", "HEAD"], gitTopLevel);
  const headOid = headRes.ok ? headRes.stdout.trim() : "HEAD";
  const stageRes = runGitSync(["ls-files", "--stage"], gitTopLevel);
  const indexStageHash = sha256Buffer(Buffer.from(stageRes.ok ? stageRes.stdout : "", "utf8"));
  const diffRes = runGitSync(["diff", "HEAD", "--binary", "--full-index"], gitTopLevel);
  const dirtyTrackedPatch = diffRes.ok ? diffRes.stdout : "";

  const startOverlay = new Map<string, WorkspaceFileFingerprint>();
  const startContents = new Map<string, Buffer>();
  const untrackedContents = new Map<string, Buffer>();
  const trackedDirtyPaths = new Set<string>();

  const statusRes = runGitSync(["status", "--porcelain=v1", "-z", "-uall"], gitTopLevel);
  const entries = statusRes.ok ? parsePorcelainZ(statusRes.stdout) : [];
  for (const entry of entries) {
    if (entry.relPath === "node_modules" || entry.relPath.startsWith("node_modules/")) continue;
    if (entry.xy === "??" && isExcludedSecretOrDepPath(entry.relPath)) continue;
    const { fp, buf } = recordOverlayPath(gitTopLevel, entry.relPath, startOverlay, startContents);
    if (entry.xy === "??") {
      if (fp.existed && !fp.isSymlink && buf && buf.length <= MAX_UNTRACKED_COPY_BYTES) {
        untrackedContents.set(entry.relPath, buf);
      }
      continue;
    }
    trackedDirtyPaths.add(entry.relPath);
    if (entry.origPath) {
      trackedDirtyPaths.add(entry.origPath);
      recordOverlayPath(gitTopLevel, entry.origPath, startOverlay, startContents);
    }
  }
  return { headOid, indexStageHash, dirtyTrackedPatch, startOverlay, startContents, untrackedContents, trackedDirtyPaths };
}

export function replicateBaselineToWorktree(
  wtRoot: string,
  manifest: WorkspaceStartManifest
): { ok: true; baselineOverlay: Map<string, WorkspaceFileFingerprint> } | { ok: false; error: string } {
  if (manifest.dirtyTrackedPatch.trim()) {
    const applyRes = runGitSync(["apply", "--binary", "--whitespace=nowarn"], wtRoot, manifest.dirtyTrackedPatch);
    if (!applyRes.ok) {
      return { ok: false, error: `baseline_patch_apply_failed: ${(applyRes.stderr || "git apply failed").trim().slice(0, 260)}` };
    }
  }
  for (const [rel, buf] of manifest.untrackedContents.entries()) {
    const dest = path.resolve(wtRoot, rel);
    if (!isInsideRoot(wtRoot, dest)) return { ok: false, error: `baseline_untracked_escape: ${rel}` };
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    } catch (err) {
      return { ok: false, error: `baseline_untracked_copy_failed (${rel}): ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const baselineOverlay = new Map<string, WorkspaceFileFingerprint>();
  for (const [rel, expectedFp] of manifest.startOverlay.entries()) {
    if (expectedFp.isSymlink) continue;
    const actual = fingerprintFileOnDisk(wtRoot, rel).fp;
    if (actual.existed !== expectedFp.existed || (expectedFp.existed && actual.hash !== expectedFp.hash)) {
      return { ok: false, error: `baseline_verification_mismatch: ${rel}` };
    }
    baselineOverlay.set(rel, actual);
  }
  return { ok: true, baselineOverlay };
}

export function captureWorktreeStatusPaths(wtRoot: string): Map<string, string | null> {
  const map = new Map<string, string | null>();
  const statusRes = runGitSync(["status", "--porcelain=v1", "-z", "-uall"], wtRoot);
  if (!statusRes.ok) return map;
  for (const e of parsePorcelainZ(statusRes.stdout)) {
    const cur = fingerprintFileOnDisk(wtRoot, e.relPath).fp;
    map.set(e.relPath, cur.existed ? cur.hash : null);
  }
  return map;
}
