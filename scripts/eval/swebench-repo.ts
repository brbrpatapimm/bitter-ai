import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { EvalFailureKind } from "./swebench-types";

export interface TestCommandResult {
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  failureKind: EvalFailureKind;
  output: string;
}

const MISSING_BINARY_RE =
  /\bENOENT\b|is not recognized as an internal or external command|command not found|not found in PATH|No such file or directory.*python/i;

const DEPENDENCY_ERR_RE =
  /\bModuleNotFoundError\b|\bNo module named\b|\bERR_PACKAGE_PATH_NOT_EXPORTED\b|\bCannot find package\b/i;

const CANNOT_FIND_MODULE_RE = /\bCannot find module ['"]([^'"]+)['"]/gi;

function isExternalDependencyError(repoDir: string, combinedOutput: string): boolean {
  if (DEPENDENCY_ERR_RE.test(combinedOutput)) return true;
  const normalizedRepo = path.resolve(repoDir).replace(/\\/g, "/").toLowerCase();
  for (const match of combinedOutput.matchAll(CANNOT_FIND_MODULE_RE)) {
    const target = (match[1] || "").trim();
    if (!target || target.startsWith("./") || target.startsWith("../")) continue;
    const normalizedTarget = target.replace(/\\/g, "/").toLowerCase();
    // Node ESM reports missing local fixture files (e.g. REFACTOR src/logic.mjs) as absolute paths inside repoDir
    const isLocalFixtureFile =
      normalizedTarget.startsWith(normalizedRepo) && !normalizedTarget.includes("/node_modules/");
    if (!isLocalFixtureFile) return true;
  }
  return false;
}

function classifyCommandFailure(
  repoDir: string,
  err: {
    code?: string | number;
    status?: number | null;
    killed?: boolean;
    signal?: string | null;
    stdout?: string | Buffer;
    stderr?: string | Buffer;
    message?: string;
  },
  combinedOutput: string
): { exitCode: number | null; timedOut: boolean; failureKind: EvalFailureKind } {
  const timedOut =
    err.code === "ETIMEDOUT" ||
    Boolean(err.killed && (err.signal === "SIGTERM" || err.signal === "SIGKILL")) ||
    /\bETIMEDOUT\b|timed out/i.test(err.message || "");

  if (timedOut) {
    return { exitCode: typeof err.status === "number" ? err.status : null, timedOut: true, failureKind: "timeout" };
  }

  if (err.code === "ENOENT" || MISSING_BINARY_RE.test(combinedOutput)) {
    return { exitCode: typeof err.status === "number" ? err.status : null, timedOut: false, failureKind: "environment" };
  }

  // Python 9009 exit code on Windows means Microsoft Store python stub / missing Python
  if (err.status === 9009 && /python/i.test(combinedOutput || err.message || "")) {
    return { exitCode: 9009, timedOut: false, failureKind: "environment" };
  }

  if (isExternalDependencyError(repoDir, combinedOutput)) {
    return { exitCode: typeof err.status === "number" ? err.status : null, timedOut: false, failureKind: "dependency" };
  }

  const exitCode = typeof err.status === "number" ? err.status : null;
  return { exitCode, timedOut: false, failureKind: "assertion" };
}

export function writeRepoFile(repoDir: string, relPath: string, content: string): void {
  const full = path.join(repoDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

export function initGitRepo(repoDir: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "SWE Bench",
    GIT_AUTHOR_EMAIL: "swe@bitter.local",
    GIT_COMMITTER_NAME: "SWE Bench",
    GIT_COMMITTER_EMAIL: "swe@bitter.local",
  };
  execFileSync("git", ["init", "-q"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "user.name", "SWE Bench"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "user.email", "swe@bitter.local"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["add", "-A"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["commit", "-q", "-m", "initial fixture"], { cwd: repoDir, env, windowsHide: true });
}

export function runTestCmd(
  repoDir: string,
  cmd: [string, string[]],
  timeoutMs = 30_000
): TestCommandResult {
  try {
    const out = execFileSync(cmd[0], cmd[1], {
      cwd: repoDir,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return {
      passed: true,
      exitCode: 0,
      timedOut: false,
      failureKind: "none",
      output: (out || "").trim().slice(0, 600),
    };
  } catch (err) {
    const e = err as {
      code?: string | number;
      status?: number | null;
      killed?: boolean;
      signal?: string | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    const combined = `${e.stdout || ""}\n${e.stderr || ""}\n${e.message || ""}`.trim();
    const classified = classifyCommandFailure(repoDir, e, combined);
    return {
      passed: false,
      exitCode: classified.exitCode,
      timedOut: classified.timedOut,
      failureKind: classified.failureKind,
      output: combined.slice(0, 600),
    };
  }
}

export function inspectGitDiff(repoDir: string): {
  changedFiles: string[];
  linesAdded: number;
  linesDeleted: number;
} {
  try {
    const raw = execFileSync("git", ["diff", "HEAD", "--numstat"], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });
    const changedFiles: string[] = [];
    let linesAdded = 0;
    let linesDeleted = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const add = Number.parseInt(parts[0], 10);
      const del = Number.parseInt(parts[1], 10);
      if (!Number.isNaN(add)) linesAdded += add;
      if (!Number.isNaN(del)) linesDeleted += del;
      changedFiles.push(parts[2].replace(/\\/g, "/"));
    }
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });
    for (const filename of untracked.split("\0")) {
      if (filename) changedFiles.push(filename.replace(/\\/g, "/"));
    }
    return { changedFiles, linesAdded, linesDeleted };
  } catch {
    return { changedFiles: [], linesAdded: 0, linesDeleted: 0 };
  }
}
