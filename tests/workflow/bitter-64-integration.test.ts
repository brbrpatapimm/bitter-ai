// Bitter d10386c. Place under tests/workflow and run via Vitest.
// Actual runImplementationStage, dispatch, runner and local Git. No live provider.
// Mock only model replies and engineering store writes. No edits to the user's repo.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runImplementationStage } from "@/lib/workflow/stages/implementation";
import type { MutatingExecutionContext } from "@/lib/workflow/types";
import { runWorktreeIsolatedSubagent } from "@/lib/subagents/parallel";
import { buildInitialSubagentMessages, callSubagentModel } from "@/lib/subagents/model-caller";
import { upsertWorkflowStageRun } from "@/lib/engineering-store";

vi.mock("@/lib/engineering-store", () => ({
  updateWorkflowRun: vi.fn(), upsertWorkflowStageRun: vi.fn()
}));
vi.mock("@/lib/subagents/model-caller", async original => {
  const real = await original<typeof import("@/lib/subagents/model-caller")>();
  return { ...real, callSubagentModel: vi.fn(), buildInitialSubagentMessages: vi.fn(real.buildInitialSubagentMessages) };
});

let root: string;
let peak = 0;
let active = 0;
let failSecond = false;
let failures = 0;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root, windowsHide: true, stdio: "pipe"});
const signal = () => new AbortController().signal;
const model = vi.mocked(callSubagentModel);
beforeEach(() => {
  vi.resetAllMocks();
  peak = active = 0;
  failSecond = false;
  failures = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-64-"));
  git("init", "-q");
  model.mockImplementation(async ({ messages }) => {
    active++;
    peak = Math.max(peak, active);
    const second = messages.some(m => m.role === "user" && String(m.content).includes("task_B"));
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (second && failSecond) { failures++; throw new Error("mock task B failed"); }
      return { role: "assistant", content: "Fixture inspected", refusal: null };
    } finally { active--; }
  });
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

async function execute(sameTarget = false, dependency = false, cycle = false) {
  fs.writeFileSync(path.join(root, "a.txt"), "first");
  fs.writeFileSync(path.join(root, "b.txt"), "second");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "init");
  const ctx = {
    run: {preset:"parallel_slices", prompt:"Complete both mandatory checks"},
    runId: "fixture", gitRoot: root, workCwd: root, signal: signal(),
    models: {effectiveSmart:["mock"], liveModels:[], isExplicitCustomModel:true},
    emptyFileMap: new Map(), stageIdxOf: () => 1,
  } as unknown as MutatingExecutionContext;
  const slices = [
    {id:"A",role:"A",prompt:"task_A",files:["a.txt"],dependsOn:cycle ? ["B"] : []},
    {id:"B",role:"B",prompt:"task_B",files:[sameTarget?"a.txt":"b.txt"],dependsOn:dependency ? ["A"] : []},
  ];
  const plan = "```json\n" + JSON.stringify({slices}) + "\n```";
  let ok = false;
  let error = "";
  try { ok = await runImplementationStage(ctx, plan); }
  catch (err) { error = String(err); }
  const status = vi.mocked(upsertWorkflowStageRun).mock.calls.at(-1)?.[0].status;
  const result = {ok, status, calls: model.mock.calls.length, peak, failures, error};
  console.log(JSON.stringify(result));
  return result;
}

it("R1 independent disjoint slices can overlap", async () => {
  expect(await execute()).toMatchObject({ok:true, status:"done", calls:2, peak:2});
});
it("R2 two required writers targeting a.txt must not run together", async () => {
  const r = await execute(true);
  expect(r.peak).toBeLessThanOrEqual(1);
});
it("R3 B depends on A and may only start after A", async () => {
  const r = await execute(false, true);
  expect(r.calls).toBe(2);
  expect(r.peak).toBe(1);
});
it("R4 cyclic dependencies must be rejected before dispatch", async () => {
  const r = await execute(false, true, true);
  expect([r.calls, r.ok]).toEqual([0, false]);
});
it("R5 one failed mandatory slice cannot mark the whole stage done", async () => {
  failSecond = true;
  const r = await execute();
  expect(r.calls).toBe(2);
  expect(r.failures).toBeGreaterThan(0);
  expect([r.ok, r.status === "done"]).toEqual([false,false]);
});
it("R6 requested isolation without HEAD must not launch writer in original cwd", async () => {
  const r = await runWorktreeIsolatedSubagent({
    spec:{role:"Coder",preset:"coder",prompt:"task_A",workspace:"worktree",allowWrite:true},
    fileMap:new Map(),localCwd:root, allowMutations:true, canUseLocalFs:true,
    modelChain:["mock"],signal:signal(),
  });
  const inParent = vi.mocked(buildInitialSubagentMessages).mock.calls.some(
    ([p]) => path.resolve(p.localCwd) === path.resolve(root) && p.canWrite
  );
  console.log(JSON.stringify({status:r.status, inParent, calls:model.mock.calls.length}));
  expect(inParent).toBe(false);
});
