import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runWorktreeIsolatedSubagent } from "@/lib/subagents/parallel";
import { clearWaveManifest } from "@/lib/subagents/wave-manifest";

describe("Card 35 · Authorized wave baseline replication for untracked predecessor files (FK35A–FK35C)", () => {
  let tmp: string;
  let repoRoot: string;
  let outsideDir: string;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", windowsHide: true });

  const baseOpts = () => ({
    modelChain: ["fixture"],
    canUseLocalFs: true,
    allowMutations: true,
    localCwd: repoRoot,
    fileMap: new Map<string, string>(),
    signal: new AbortController().signal,
    spec: {
      role: "coder",
      preset: "coder" as const,
      prompt: "fixture",
      allowWrite: true,
      workspace: "worktree" as const,
    },
  });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk35-"));
    repoRoot = path.join(tmp, "repo");
    outsideDir = path.join(tmp, "outside");
    fs.mkdirSync(repoRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    git("init", "-q");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repoRoot, "tracked.txt"), "base\n", "utf8");
    fs.writeFileSync(path.join(repoRoot, "staged.txt"), "orig\n", "utf8");
    git("add", "tracked.txt", "staged.txt");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "init"
    );
    // User staged change that must never be polluted
    fs.writeFileSync(path.join(repoRoot, "staged.txt"), "user-staged\n", "utf8");
    git("add", "staged.txt");
  });

  afterEach(() => {
    clearWaveManifest(repoRoot);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("FK35A: T6 & T7 pass — Wave A creates parser.mjs, Wave B imports & tests it, and Wave B's delta contains only Wave B files", async () => {
    // Wave A creates a brand-new untracked module parser.mjs AND updates tracked.txt
    const waveA = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      worktreeRunnerOverride: async (wt) => {
        fs.writeFileSync(
          path.join(wt, "parser.mjs"),
          "export function parseVersion(raw) { const t = String(raw).trim().replace(/^v/i, ''); if (!/^\\d+$/.test(t)) throw new Error('invalid'); return Number(t); }\n",
          "utf8"
        );
        fs.writeFileSync(path.join(wt, "tracked.txt"), "wave-A-tracked\n", "utf8");
        return { status: "done", summary: "Wave A created parser.mjs" };
      },
    });
    expect(waveA.mergedBack).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "parser.mjs"))).toBe(true);

    // Wave B imports parser.mjs created by Wave A, runs a real Node test against it, and writes consumer.mjs
    let testOutput = "";
    const waveB = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      worktreeRunnerOverride: async (wt) => {
        expect(fs.existsSync(path.join(wt, "parser.mjs"))).toBe(true);
        expect(fs.readFileSync(path.join(wt, "tracked.txt"), "utf8").trim()).toBe("wave-A-tracked");
        fs.writeFileSync(
          path.join(wt, "consumer.mjs"),
          "import { parseVersion } from './parser.mjs'; console.log(parseVersion(' v2 '));\n",
          "utf8"
        );
        testOutput = execFileSync(process.execPath, [path.join(wt, "consumer.mjs")], {
          cwd: wt,
          encoding: "utf8",
          windowsHide: true,
        }).trim();
        return { status: "done", summary: "Wave B imported parser.mjs and verified v2" };
      },
    });

    expect(waveB.mergedBack).toBe(true);
    expect(testOutput).toBe("2");
    // Wave B's integrated delta contains ONLY consumer.mjs (never re-emits Wave A's parser.mjs!)
    expect(waveB.integratedFiles).toEqual(["consumer.mjs"]);
    expect(fs.existsSync(path.join(repoRoot, "consumer.mjs"))).toBe(true);
  });

  test("FK35B: Private user untracked file, .env secret, and escaping symlink/junction are never copied to Wave B and parent index stays untouched", async () => {
    const stagedBefore = git("diff", "--cached", "--binary");
    const indexBefore = git("ls-files", "--stage");

    // User's private untracked files + secret + outside file
    fs.writeFileSync(path.join(repoRoot, "user-private-notes.txt"), "PRIVATE_DO_NOT_COPY\n", "utf8");
    fs.writeFileSync(path.join(repoRoot, ".env.local"), "SECRET_KEY=topsecret\n", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret-outside.txt"), "OUTSIDE_SECRET\n", "utf8");

    // Attempt symlink/junction escape (on Windows directory junction works without admin privileges)
    const escapeLink = path.join(repoRoot, "escape-link");
    try {
      fs.symlinkSync(outsideDir, escapeLink, "junction");
    } catch {
      // ignore if environment blocks junctions
    }

    // Wave A writes ONLY authorized generated.ts
    const waveA = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      worktreeRunnerOverride: async (wt) => {
        fs.writeFileSync(path.join(wt, "generated.ts"), "export const ok = true;\n", "utf8");
        return { status: "done", summary: "Wave A generated.ts" };
      },
    });
    expect(waveA.mergedBack).toBe(true);

    // Wave B sees generated.ts, does NOT see private untracked, .env.local, or escape-link
    let sawPrivate = true;
    let sawEnv = true;
    let sawEscape = true;
    let sawAuthorized = false;
    const waveB = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      baselineIncludePaths: [".env.local", "escape-link/secret-outside.txt"],
      worktreeRunnerOverride: async (wt) => {
        sawAuthorized = fs.existsSync(path.join(wt, "generated.ts"));
        sawPrivate = fs.existsSync(path.join(wt, "user-private-notes.txt"));
        sawEnv = fs.existsSync(path.join(wt, ".env.local"));
        sawEscape = fs.existsSync(path.join(wt, "escape-link"));
        return { status: "done", summary: "Wave B checked isolation" };
      },
    });

    expect(waveB.status).toBe("done");
    expect(sawAuthorized).toBe(true);
    expect(sawPrivate).toBe(false);
    expect(sawEnv).toBe(false);
    expect(sawEscape).toBe(false);
    // Parent staging/index untouched (generated.ts was never staged in parent!)
    expect(git("diff", "--cached", "--binary")).toBe(stagedBefore);
    expect(git("ls-files", "--stage")).toBe(indexBefore);
  });

  test("FK35C: Target mutated mid-copy blocks Wave B dispatch on mixed snapshot, and retry after stable snapshot succeeds", async () => {
    const waveA = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      worktreeRunnerOverride: async (wt) => {
        fs.writeFileSync(path.join(wt, "generated.txt"), "version-1\n", "utf8");
        return { status: "done", summary: "Wave A wrote v1" };
      },
    });
    expect(waveA.mergedBack).toBe(true);

    let waveBDispatchedOnDrift = false;
    const drifted = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      onBeforeBaselineCopy: (relPath) => {
        if (relPath === "generated.txt") {
          fs.writeFileSync(path.join(repoRoot, "generated.txt"), "version-2-mutated-mid-copy\n", "utf8");
        }
      },
      worktreeRunnerOverride: async () => {
        waveBDispatchedOnDrift = true;
        return { status: "done", summary: "Should never run" };
      },
    });

    expect(waveBDispatchedOnDrift).toBe(false);
    expect(drifted.status).toBe("failed");
    expect(drifted.baselineErrorCode).toBe("baseline_drift");

    // Retry once snapshot is stable -> Wave B runs cleanly and sees version-2
    let seenAfterRetry = "";
    const retried = await runWorktreeIsolatedSubagent({
      ...baseOpts(),
      worktreeRunnerOverride: async (wt) => {
        seenAfterRetry = fs.readFileSync(path.join(wt, "generated.txt"), "utf8").trim();
        return { status: "done", summary: "Wave B saw stable v2" };
      },
    });
    expect(retried.status).toBe("done");
    expect(seenAfterRetry).toBe("version-2-mutated-mid-copy");
  });
});
