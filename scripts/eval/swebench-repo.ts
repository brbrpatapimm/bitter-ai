import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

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
): { passed: boolean; output: string } {
  try {
    const out = execFileSync(cmd[0], cmd[1], {
      cwd: repoDir,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { passed: true, output: (out || "").trim().slice(0, 600) };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const combined = `${e.stdout || ""}\n${e.stderr || ""}\n${e.message || ""}`.trim();
    return { passed: false, output: combined.slice(0, 600) };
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
