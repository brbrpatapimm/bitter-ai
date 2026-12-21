import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runWorktreeIsolatedSubagent } from "@/lib/subagents/parallel";
import { runSingleSubagent } from "@/lib/subagents/runner";
import { callSubagentModel } from "@/lib/subagents/model-caller";
import { runProjectVerification } from "@/lib/project-intel";

vi.mock("@/lib/subagents/model-caller", async (original) => ({
  ...(await original<typeof import("@/lib/subagents/model-caller")>()),
  callSubagentModel: vi.fn(),
}));
vi.mock("@/lib/project-intel", async (original) => ({
  ...(await original<typeof import("@/lib/project-intel")>()),
  runProjectVerification: vi.fn(),
}));
vi.mock("@/lib/subagents/tool-executor", () => ({
  executeSubagentToolCall: async (
    name: string,
    args: { content: string },
    ctx: {
      localCwd: string;
      onFileEdited: () => void;
      onProjectVerified: () => void;
      canWrite: boolean;
      signal?: AbortSignal;
    }
  ) => {
    if (name === "run_verification") {
      const check = await runProjectVerification(ctx.localCwd, "auto");
      if (!ctx.signal?.aborted && check.exitCode === 0 && check.status === "passed" && check.ok !== false && !check.zeroTestsDetected) {
        ctx.onProjectVerified();
      }
      return JSON.stringify(check);
    }
    if (name !== "write_file") throw Error("unexpected tool " + name);
    if (!ctx.canWrite) throw Error("not writable");
    fs.writeFileSync(path.join(ctx.localCwd, "note.txt"), args.content);
    ctx.onFileEdited();
    return '{"ok":true}';
  },
}));

let dir: string;
let controller: AbortController;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
const read = () => fs.readFileSync(path.join(dir, "note.txt"), "utf8").trim();
const opts = () => ({
  localCwd: dir,
  canUseLocalFs: true,
  allowMutations: true,
  fileMap: new Map<string, string>(),
  modelChain: ["mock"],
  signal: controller.signal,
  spec: {
    role: "coder",
    prompt: "edit note",
    allowWrite: true,
    preset: "coder" as const,
    workspace: "worktree" as const,
  },
});
const edit = (id: string) => ({
  role: "assistant" as const,
  refusal: null,
  content: null,
  tool_calls: [
    {
      id,
      type: "function" as const,
      function: { name: "write_file", arguments: JSON.stringify({ content: id + "\n" }) },
    },
  ],
});
const finish = { role: "assistant" as const, content: "Done", refusal: null };
const verifyCall = {
  role: "assistant" as const,
  refusal: null,
  content: null,
  tool_calls: [
    { id: "verify", type: "function" as const, function: { name: "run_verification", arguments: "{}" } },
  ],
};
const pass = { status: "passed" as const, exitCode: 0, ok: true, output: "OK", command: "mock" };
const fail = { status: "failed" as const, exitCode: 1, ok: false, output: "error", command: "mock" };

beforeEach(() => {
  vi.resetAllMocks();
  controller = new AbortController();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad17a-"));
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "note.txt"), "base\n");
  git("config", "core.autocrlf", "false");
  git("add", "note.txt");
  git(
    "-c", "user.name=Test",
    "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false",
    "commit", "-qm", "init"
  );
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test.each([
  { id: "S01", exitCode: 0 },
  { id: "S02", exitCode: 1 },
])("$id auto verification exit $exitCode controls worktree apply", async ({ exitCode }) => {
  vi.mocked(callSubagentModel).mockResolvedValueOnce(edit("new")).mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockResolvedValue({
    exitCode,
    status: exitCode === 0 ? "passed" : "failed",
    ok: exitCode === 0,
    output: "mock verification",
    command: "mock",
  });
  const r = await runWorktreeIsolatedSubagent(opts());
  expect(runProjectVerification).toHaveBeenCalled();
  expect([read(), r.status === "done", r.mergedBack]).toEqual([
    exitCode === 0 ? "new" : "base",
    exitCode === 0,
    exitCode === 0,
  ]);
});

test("S03 same-line conflict leaves original working tree and index intact and reports failure", async () => {
  const r = await runWorktreeIsolatedSubagent({
    ...opts(),
    worktreeRunnerOverride: async (wt) => {
      fs.writeFileSync(path.join(wt, "note.txt"), "child\n");
      fs.writeFileSync(path.join(dir, "note.txt"), "parent\n");
      git("add", "note.txt");
      return { status: "done", summary: "done" };
    },
  });
  expect([
    r.status === "done",
    read(),
    git("ls-files", "-u"),
    git("ls-files", "-u") ? "unmerged" : git("show", ":note.txt").trim(),
  ]).toEqual([false, "parent", "", "parent"]);
  expect(r.mergedBack).toBe(false);
  expect(r.mergeConflict).toBeTruthy();
});

test("S04 Stop before first request prevents any model call", async () => {
  controller.abort();
  const r = await runSingleSubagent(opts());
  expect(callSubagentModel).not.toHaveBeenCalled();
  expect(r.status).not.toBe("done");
});

test("S05 Stop during verification prevents patch apply", async () => {
  vi.mocked(callSubagentModel).mockResolvedValueOnce(edit("new")).mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockImplementation(async () => {
    controller.abort();
    return pass;
  });
  const r = await runWorktreeIsolatedSubagent(opts());
  expect(controller.signal.aborted).toBe(true);
  expect([read(), r.status === "done", r.mergedBack]).toEqual(["base", false, false]);
});

test("S06 exit 0 with skipped verification is not evidence", async () => {
  vi.mocked(callSubagentModel).mockResolvedValueOnce(edit("new")).mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockResolvedValue({
    ...pass,
    ok: false,
    status: "skipped",
    output: "No tests",
    zeroTestsDetected: true,
  });
  const r = await runWorktreeIsolatedSubagent(opts());
  expect(runProjectVerification).toHaveBeenCalled();
  expect([read(), r.status === "done", r.mergedBack]).toEqual(["base", false, false]);
});

test("S07 a later edit invalidates an explicit passing check", async () => {
  vi.mocked(callSubagentModel)
    .mockResolvedValueOnce(edit("good"))
    .mockResolvedValueOnce(verifyCall)
    .mockResolvedValueOnce(edit("broken"))
    .mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockResolvedValueOnce(pass).mockResolvedValue(fail);
  const r = await runWorktreeIsolatedSubagent(opts());
  expect([read(), r.status === "done", r.mergedBack]).toEqual(["base", false, false]);
});

test("S08 step limit with last action write cannot publish unchecked edits", async () => {
  const model = vi.mocked(callSubagentModel);
  for (const id of ["one", "two", "three", "four"]) model.mockResolvedValueOnce(edit(id));
  model.mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockResolvedValue(fail);
  const r = await runWorktreeIsolatedSubagent({ ...opts(), maxSteps: 4 });
  expect([read(), r.status === "done", r.mergedBack]).toEqual(["base", false, false]);
});

test("S09 an explicit passing check on the final edit permits apply", async () => {
  vi.mocked(callSubagentModel)
    .mockResolvedValueOnce(edit("good"))
    .mockResolvedValueOnce(verifyCall)
    .mockResolvedValue(finish);
  vi.mocked(runProjectVerification).mockResolvedValue(pass);
  const r = await runWorktreeIsolatedSubagent(opts());
  expect(runProjectVerification).toHaveBeenCalled();
  expect([read(), r.status, r.mergedBack]).toEqual(["good", "done", true]);
});

test("S10 a read-only plan needs no project verification", async () => {
  vi.mocked(callSubagentModel).mockResolvedValue({ ...finish, content: "Inspect note.txt first." });
  const r = await runSingleSubagent({
    ...opts(),
    allowMutations: false,
    spec: { role: "planner", prompt: "plan only", preset: "planner", allowWrite: false },
  });
  expect([read(), r.status]).toEqual(["base", "done"]);
  expect(runProjectVerification).not.toHaveBeenCalled();
});

test("concurrent worktree applies on the same line let only one succeed without corrupting git index", async () => {
  const [r1, r2] = await Promise.all([
    runWorktreeIsolatedSubagent({
      ...opts(),
      worktreeRunnerOverride: async (wt) => {
        fs.writeFileSync(path.join(wt, "note.txt"), "worker-1\n");
        return { status: "done", summary: "w1" };
      },
    }),
    runWorktreeIsolatedSubagent({
      ...opts(),
      worktreeRunnerOverride: async (wt) => {
        fs.writeFileSync(path.join(wt, "note.txt"), "worker-2\n");
        return { status: "done", summary: "w2" };
      },
    }),
  ]);
  const succeeded = [r1, r2].filter((r) => r.status === "done" && r.mergedBack);
  const failed = [r1, r2].filter((r) => r.status === "failed" && !r.mergedBack);
  expect(succeeded).toHaveLength(1);
  expect(failed).toHaveLength(1);
  expect(git("ls-files", "-u")).toBe("");
  expect(["worker-1", "worker-2"]).toContain(read());
});
