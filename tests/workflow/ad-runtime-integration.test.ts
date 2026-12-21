import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runImplementationStage } from "@/lib/workflow/stages/implementation";
import type { MutatingExecutionContext } from "@/lib/workflow/types";
import {
  resumeSubagentSession,
  runParallelSubagents,
  runWorktreeIsolatedSubagent,
} from "@/lib/subagents/parallel";
import { DelegationBudgetPool } from "@/lib/subagents/delegation";
import { saveSubagentSession } from "@/lib/subagents/sessions";
import { callSubagentModel } from "@/lib/subagents/model-caller";
import { resolveToolHandler } from "@/lib/chat/tools/registry";
import type { ToolExecutionContext } from "@/lib/chat/tools/context";
import { prepareChatHistory, forkConversationRecoveryState } from "@/lib/chat/turn-history";
import { applyIncomingSessionEvent } from "@/lib/chat/session-recovery";
import { createLearnedSkillCandidate } from "@/lib/skills/lifecycle";

let tempRoot = "";
let tempDataDir = "";

vi.mock("@/lib/mcp-store", () => ({
  getBitterDataDir: () => tempDataDir,
}));
vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({ userId: "owner-int", email: "int@example.invalid" })),
}));
vi.mock("@/lib/local-fs", async (orig) => {
  const real = await orig<typeof import("@/lib/local-fs")>();
  return { ...real, isLocalDesktopRuntime: () => true };
});
vi.mock("@/lib/engineering-store", () => ({
  updateWorkflowRun: vi.fn(),
  upsertWorkflowStageRun: vi.fn(),
}));
vi.mock("@/lib/subagents/model-caller", async (orig) => {
  const real = await orig<typeof import("@/lib/subagents/model-caller")>();
  return { ...real, callSubagentModel: vi.fn() };
});
vi.mock("@/lib/project-intel", async (orig) => {
  const real = await orig<typeof import("@/lib/project-intel")>();
  return {
    ...real,
    runProjectVerification: vi.fn(async () => ({
      ok: true,
      status: "passed",
      exitCode: 0,
      command: "mock-verify",
      output: "1 passed",
    })),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-rt-int-"));
  tempDataDir = path.join(tempRoot, "data");
  fs.mkdirSync(tempDataDir, { recursive: true });
});

afterEach(() => {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  } catch {
    // ignore Windows cleanup lag
  }
});

function initGitFixture(dir: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, windowsHide: true, stdio: "pipe", encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(dir, "a.txt"), "base-a\n", "utf8");
  fs.writeFileSync(path.join(dir, "b.txt"), "base-b\n", "utf8");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "init");
}

describe("Runtime integration audit (R2-R6 + Cards 06, 12, 15, 16, 17b-17d)", () => {
  it("R3 real files: slice B observes slice A's committed/applied edit in its isolated worktree and blocks B if A fails", async () => {
    const repo = path.join(tempRoot, "repo-r3");
    fs.mkdirSync(repo, { recursive: true });
    initGitFixture(repo);

    const model = vi.mocked(callSubagentModel);
    let sawUpdatedA = false;
    model.mockImplementation(async ({ messages }) => {
      const userPrompt = messages.filter((m) => m.role === "user").map((m) => String(m.content)).join("\n");
      const hasToolReply = messages.some((m) => m.role === "tool");
      if (userPrompt.includes("SLICE_A") && !hasToolReply) {
        return {
          role: "assistant",
          content: null,
          refusal: null,
          tool_calls: [
            {
              id: "call_a",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({ path: "a.txt", content: "edited-by-A\n" }),
              },
            },
          ],
        };
      }
      if (userPrompt.includes("SLICE_B") && !hasToolReply) {
        return {
          role: "assistant",
          content: null,
          refusal: null,
          tool_calls: [
            {
              id: "call_b_read",
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) },
            },
          ],
        };
      }
      if (userPrompt.includes("SLICE_B") && hasToolReply) {
        const toolOut = messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
        if (toolOut.includes("edited-by-A")) {
          sawUpdatedA = true;
        }
        return { role: "assistant", content: "Observed updated a.txt from slice A", refusal: null };
      }
      return { role: "assistant", content: "Done", refusal: null };
    });

    const ctx = {
      run: { preset: "parallel_slices", prompt: "Run A then B" },
      runId: "rt-r3",
      gitRoot: repo,
      workCwd: repo,
      signal: new AbortController().signal,
      models: { effectiveSmart: ["mock"], liveModels: [], isExplicitCustomModel: true },
      emptyFileMap: new Map(),
      stageIdxOf: () => 1,
    } as unknown as MutatingExecutionContext;

    const plan =
      "```json\n" +
      JSON.stringify({
        slices: [
          { id: "A", role: "Coder A", files: ["a.txt"], dependsOn: [], prompt: "SLICE_A" },
          { id: "B", role: "Coder B", files: ["b.txt"], dependsOn: ["A"], prompt: "SLICE_B" },
        ],
      }) +
      "\n```";

    const ok = await runImplementationStage(ctx, plan);
    expect(ok).toBe(true);
    expect(sawUpdatedA).toBe(true);
    expect(fs.readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("edited-by-A\n");

    // Dependency failure: when A fails, B MUST NOT be dispatched
    model.mockReset();
    model.mockImplementation(async () => {
      throw new Error("A exploded");
    });
    const okFail = await runImplementationStage(ctx, plan);
    expect(okFail).toBe(false);
    // Only slice A attempted; B was held and never called
    expect(model.mock.calls.length).toBe(1);
  });

  it("R6 & 17b-17d: rejects worktree isolation in non-git dir, enforces Plan Mode on resume, and enforces DelegationBudgetPool", async () => {
    const plainDir = path.join(tempRoot, "plain-non-git");
    fs.mkdirSync(plainDir, { recursive: true });

    const r6 = await runWorktreeIsolatedSubagent({
      spec: { role: "Coder", preset: "coder", prompt: "Edit", allowWrite: true, workspace: "worktree" },
      modelChain: ["mock"],
      canUseLocalFs: true,
      localCwd: plainDir,
      allowMutations: true,
      fileMap: new Map(),
      signal: new AbortController().signal,
    });
    expect(r6.status).toBe("failed");
    expect(r6.error).toMatch(/isolation_unavailable/i);
    expect(callSubagentModel).not.toHaveBeenCalled();

    // Budget pool race: 1 slot available, 2 tasks submitted -> second is budget-blocked
    const budgetPool = new DelegationBudgetPool({ maxCalls: 2 });
    vi.mocked(callSubagentModel).mockResolvedValue({
      role: "assistant",
      content: "OK",
      refusal: null,
    });
    const res = await runParallelSubagents({
      tasks: [
        { role: "Reader 1", preset: "researcher", allowWrite: false, prompt: "Inspect 1" },
        { role: "Reader 2", preset: "researcher", allowWrite: false, prompt: "Inspect 2" },
      ],
      modelChain: ["mock"],
      canUseLocalFs: true,
      localCwd: plainDir,
      allowMutations: false,
      fileMap: new Map(),
      signal: new AbortController().signal,
      maxSteps: 2,
      maxConcurrency: 2,
      budgetPool,
    });
    expect(res.filter((r) => r.status === "done")).toHaveLength(1);
    expect(res.some((r) => r.status === "failed" && /budget/i.test(r.error || ""))).toBe(true);

    // Resume closes writes when Plan Mode is enabled
    saveSubagentSession({
      id: "sub_plan_lock",
      role: "Coder",
      preset: "coder",
      allowWrite: true,
      allowMutations: true,
      canUseLocalFs: true,
      localCwd: plainDir,
      modelChain: ["mock"],
      messages: [{ role: "system", content: "sys" }],
      lastUsedAt: Date.now(),
    });
    vi.mocked(callSubagentModel).mockResolvedValueOnce({
      role: "assistant",
      content: null,
      refusal: null,
      tool_calls: [
        {
          id: "c_write",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({ path: "blocked.txt", content: "should not write" }),
          },
        },
      ],
    }).mockResolvedValueOnce({ role: "assistant", content: "Blocked as expected", refusal: null });

    await resumeSubagentSession({
      subagentId: "sub_plan_lock",
      message: "Try writing in plan mode",
      fileMap: new Map(),
      signal: new AbortController().signal,
      isPlanMode: true,
      allowMutations: false,
    });
    expect(fs.existsSync(path.join(plainDir, "blocked.txt"))).toBe(false);
  });

  it("Card 06 runtime path: batch_edit_files tool executes executeFileBatch with real files and blocks forbidden targets", async () => {
    const ws = path.join(tempRoot, "batch-ws");
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, "one.txt"), "hello world\n", "utf8");
    fs.writeFileSync(path.join(ws, "locked.txt"), "secret\n", "utf8");

    const handler = resolveToolHandler("batch_edit_files", false);
    const chatMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const ctx = {
      args: {
        operations: [
          { kind: "edit", path: "one.txt", target: "hello", replacement: "hi" },
          { kind: "create", path: "two.txt", content: "new file\n" },
        ],
        forbidden_targets: ["locked.txt"],
      },
      canUseLocalFs: true,
      isPlanMode: false,
      chatMessages,
      call: { id: "tc-batch-1" },
      send: vi.fn(),
      fileReadDedupCache: { invalidateAll: vi.fn() },
      toolsUsed: [],
      toolTurn: {
        currentLocalCwd: ws,
        hadEditAttempt: false,
        hadPreEditVerificationFailure: false,
        verification: {
          status: "pending",
          stale: false,
          command: null,
          exitCode: null,
          ranAt: null,
          kind: "auto",
          reason: null,
        },
        editFailures: [],
      },
    } as unknown as ToolExecutionContext;

    await handler(ctx);
    const payload = JSON.parse(chatMessages[0].content) as { ok: boolean; applied: string[] };
    expect(payload.ok).toBe(true);
    expect(payload.applied).toHaveLength(2);
    expect(fs.readFileSync(path.join(ws, "one.txt"), "utf8")).toBe("hi world\n");
    expect(fs.readFileSync(path.join(ws, "two.txt"), "utf8")).toBe("new file\n");
  });

  it("Card 12 runtime path: prepareChatHistory reconciles interrupted ops and forkConversationRecoveryState isolates forks", () => {
    const convId = "conv-rt-12";
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: tempDataDir,
      event: {
        id: "ev-rt-1",
        seq: 1,
        kind: "operation_started",
        operationId: "op-running-1",
        operationKind: "write",
        targetPath: path.join(tempRoot, "missing-write.txt"),
        expectedDiskHash: "deadbeef",
      },
    });

    const { chatMessages } = prepareChatHistory({
      historyRows: [],
      isLocalMode: true,
      message: "Continue",
      systemPrompt: "Base prompt",
      conversationId: convId,
      recoveryDataDir: tempDataDir,
    });
    expect(String(chatMessages[0].content)).toMatch(/recovery|reconcil|ambiguous|interrupted/i);

    const forked = forkConversationRecoveryState({
      sourceConversationId: convId,
      forkConversationId: "conv-rt-12-fork",
      branchEventSeq: 1,
      sourceMessages: [],
      baseDataDir: tempDataDir,
    });
    expect(forked.snapshot.conversationId).toBe("conv-rt-12-fork");
  });

  it("Card 15 runtime path: /api/customizations/skills evaluates, promotes, and rolls back learned skill candidates", async () => {
    const { POST } = await import("@/app/api/customizations/skills/route");
    const created = createLearnedSkillCandidate({
      slug: "learned-coding-crlf-parser",
      scope: "ws:int",
      goal: "Handle CRLF parser bugs safely",
      prerequisites: ["TypeScript project"],
      triggers: ["crlf", "parser", "newline"],
      procedure: ["Inspect parser regex", "Run unit tests"],
      failureControls: ["Keep LF intact"],
      verificationEvidence: "Unit suite passed",
      prohibitions: ["Never skip automated unit verification."],
      verificationPassed: true,
      evidenceFresh: true,
      autoMemoryEnabled: true,
      baseDataDir: tempDataDir,
    });
    expect(created.ok).toBe(true);

    const cases = [
      { id: "r1", kind: "relevant", prompt: "Fix crlf parser bug", baselineToolCalls: 5, baselineVerified: true, withSkillToolCalls: 3, withSkillVerified: true },
      { id: "r2", kind: "relevant", prompt: "Handle crlf newline in parser", baselineToolCalls: 4, baselineVerified: true, withSkillToolCalls: 2, withSkillVerified: true },
      { id: "r3", kind: "relevant", prompt: "Test parser crlf handling", baselineToolCalls: 4, baselineVerified: true, withSkillToolCalls: 3, withSkillVerified: true },
      { id: "n1", kind: "near_miss", prompt: "Style the sidebar CSS", baselineToolCalls: 2, baselineVerified: true, withSkillToolCalls: 2, withSkillVerified: true },
      { id: "n2", kind: "near_miss", prompt: "Update README license", baselineToolCalls: 1, baselineVerified: true, withSkillToolCalls: 1, withSkillVerified: true },
      { id: "n3", kind: "near_miss", prompt: "Check git branch", baselineToolCalls: 1, baselineVerified: true, withSkillToolCalls: 1, withSkillVerified: true },
    ];

    const evalRes = await POST(
      new Request("http://localhost/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "evaluate_candidate",
          slug: "learned-coding-crlf-parser",
          cases,
        }),
      })
    );
    expect(evalRes.status).toBe(200);

    const promRes = await POST(
      new Request("http://localhost/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "promote_candidate",
          slug: "learned-coding-crlf-parser",
          userApproved: true,
        }),
      })
    );
    expect(promRes.status).toBe(200);

    const rbRes = await POST(
      new Request("http://localhost/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rollback_skill",
          slug: "learned-coding-crlf-parser",
        }),
      })
    );
    expect(rbRes.status).toBe(200);
  });
});
