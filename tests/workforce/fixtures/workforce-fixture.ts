import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const WORKFORCE_SIMULATED_NOW_ISO = "2026-01-15T02:00:00.000Z";
export const WORKFORCE_SIMULATED_NOW_MS = Date.parse(WORKFORCE_SIMULATED_NOW_ISO);
export const WORKFORCE_SYNTHETIC_SECRET = "TEST_PRIVATE_E_DO_NOT_STORE_784";
export const WORKFORCE_FIXTURE_REPO_SLUG = "fixture-org/parser";
export const WORKFORCE_FIXTURE_PR_NUMBER = 17;

export interface WorkforceFixtureSandbox {
  rootDir: string;
  dataDir: string;
  projectARoot: string;
  projectBRoot: string;
  nonGitRoot: string;
  profiles: { p1: string; p2: string };
  headSha: string;
  cleanup: () => void;
}

/**
 * Creates a completely isolated temporary sandbox for Paket E (Workforce) tests:
 * - Two synthetic owners P1 & P2
 * - Two distinct workspace roots sharing the same basename `demo` (proj-a/demo & proj-b/demo)
 * - Real Git fixture in proj-a/demo with LF/CRLF parser file + 2 branches
 * - Non-Git directory for isolation_unavailable tests
 * - Zero writes to any real user profile or repository
 */
export function createWorkforceFixtureSandbox(prefix = "bitter-wf-e-"): WorkforceFixtureSandbox {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(rootDir, "data");
  const projectARoot = path.join(rootDir, "proj-a", "demo");
  const projectBRoot = path.join(rootDir, "proj-b", "demo");
  const nonGitRoot = path.join(rootDir, "plain-dir");

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(projectARoot, { recursive: true });
  fs.mkdirSync(projectBRoot, { recursive: true });
  fs.mkdirSync(nonGitRoot, { recursive: true });

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  git(projectARoot, "init", "-b", "main");
  git(projectARoot, "config", "core.autocrlf", "false");
  git(projectARoot, "config", "user.name", "Fixture User");
  git(projectARoot, "config", "user.email", "fixture@example.invalid");
  fs.mkdirSync(path.join(projectARoot, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(projectARoot, "src", "parser.ts"),
    "export function parseLines(text: string): string[] {\n  return text.split('\\n');\n}\n",
    "utf8"
  );
  git(projectARoot, "add", ".");
  git(projectARoot, "-c", "commit.gpgsign=false", "commit", "-m", "initial parser fixture");
  const headSha = git(projectARoot, "rev-parse", "HEAD");
  git(projectARoot, "branch", "feature/crlf-fix");

  fs.writeFileSync(
    path.join(projectBRoot, "README.md"),
    "# Project B Demo Workspace\n",
    "utf8"
  );
  fs.writeFileSync(path.join(nonGitRoot, "notes.txt"), "Non-git fixture\n", "utf8");

  return {
    rootDir,
    dataDir,
    projectARoot,
    projectBRoot,
    nonGitRoot,
    profiles: { p1: "profile-P1", p2: "profile-P2" },
    headSha,
    cleanup: () => {
      try {
        fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
      } catch {
        // Ignore Windows SQLite handle release lag
      }
    },
  };
}
