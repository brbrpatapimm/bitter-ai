import "server-only";

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout || "").trim(),
      stderr: (e.stderr || e.message || "git error").trim(),
    };
  }
}

export async function runGitRaw(
  cwd: string,
  args: string[],
  timeoutMs = 10_000
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout || "";
}

export async function resolveGitRoot(cwd: string): Promise<string | null> {
  if (!cwd) return null;
  try {
    if (!fs.statSync(cwd).isDirectory()) return null;
  } catch {
    return null;
  }
  const res = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return res.ok && res.stdout ? path.resolve(res.stdout) : null;
}

export function ensureGitInfoExclude(gitRoot: string): void {
  try {
    const excludePath = path.join(gitRoot, ".git", "info", "exclude");
    if (!fs.existsSync(excludePath)) return;
    const content = fs.readFileSync(excludePath, "utf8");
    if (!content.includes(".bitter-worktrees")) {
      fs.appendFileSync(
        excludePath,
        "\n# Bitter AI isolated agent worktrees\n.bitter-worktrees/\n",
        "utf8"
      );
    }
  } catch {
    // Non-fatal
  }
}
