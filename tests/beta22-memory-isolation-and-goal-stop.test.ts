import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalWorkspaceEpisodicScope,
  resolveMemoryWorkspaceKey,
} from "@/lib/memory/workspace-identity";
import {
  cancelGoal,
  createGoalState,
  pauseGoal,
  saveGoalState,
} from "@/lib/chat/goal-store";

vi.mock("@/lib/agent-context", () => ({
  appendMemoryNote: vi.fn(),
}));

import { appendMemoryNote } from "@/lib/agent-context";
import { handleSaveMemory } from "@/lib/chat/tools/memory-tools";
import type { ToolExecutionContext } from "@/lib/chat/tools/context";

describe("beta.22 cross-folder memory isolation & /goal terminal state guards", () => {
  it("isolates distinct localCwd folders even when they share the same default workspaceId", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-b22-scope-"));
    try {
      const dirA = path.join(tmpRoot, "project-a");
      const dirB = path.join(tmpRoot, "project-b");
      fs.mkdirSync(dirA, { recursive: true });
      fs.mkdirSync(dirB, { recursive: true });

      const sharedWsId = "5669bf22-561e-4cd8-b83f-71a3f340f140";
      const keyA = resolveMemoryWorkspaceKey({ workspaceId: sharedWsId, localCwd: dirA, isLocalMode: true });
      const keyB = resolveMemoryWorkspaceKey({ workspaceId: sharedWsId, localCwd: dirB, isLocalMode: true });

      expect(keyA).not.toBe(keyB);
      expect(canonicalWorkspaceEpisodicScope(keyA)).not.toBe(canonicalWorkspaceEpisodicScope(keyB));

      // Trailing slash / separator variations on the same folder collapse to the same key.
      const keyATrailing = resolveMemoryWorkspaceKey({
        workspaceId: sharedWsId,
        localCwd: `${dirA}${path.sep}`,
        isLocalMode: true,
      });
      expect(keyATrailing).toBe(keyA);

      // Cloud-only mode (or empty localCwd) still scopes by workspaceId.
      expect(resolveMemoryWorkspaceKey({ workspaceId: sharedWsId, localCwd: dirA, isLocalMode: false })).toBe(
        sharedWsId
      );
      expect(resolveMemoryWorkspaceKey({ workspaceId: sharedWsId, localCwd: "", isLocalMode: true })).toBe(
        sharedWsId
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handleSaveMemory writes separate workspace keys for distinct localCwd folders sharing one workspaceId", () => {
    const mockAppend = vi.mocked(appendMemoryNote);
    mockAppend.mockClear();

    const makeCtx = (localCwd: string): ToolExecutionContext =>
      ({
        args: { note: "sentinel fact", scope: "workspace" },
        agentPrefs: { autoMemoryEnabled: true },
        workspaceId: "5669bf22-561e-4cd8-b83f-71a3f340f140",
        localCwd,
        isLocalMode: true,
        send: vi.fn(),
        chatMessages: [],
        call: { id: "c1", type: "function", function: { name: "save_memory", arguments: "{}" } },
        toolTurn: { currentLocalCwd: localCwd },
      }) as unknown as ToolExecutionContext;

    const dirA = path.join(os.tmpdir(), "bitter-b22-save-a");
    const dirB = path.join(os.tmpdir(), "bitter-b22-save-b");
    handleSaveMemory(makeCtx(dirA));
    handleSaveMemory(makeCtx(dirB));

    expect(mockAppend).toHaveBeenCalledTimes(2);
    expect(mockAppend.mock.calls[0][2]).not.toBe(mockAppend.mock.calls[1][2]);
  });

  it("pauseGoal and cancelGoal preserve completed goal state without overwriting status", () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-b22-goal-"));
    try {
      const convId = "11111111-2222-4333-8444-555555555555";
      const created = createGoalState({
        conversationId: convId,
        objective: "Test terminal status preservation",
        options: { maxRounds: 3, stepsPerRound: 5, roundWallClockMs: 60_000, autoContinue: false },
        baseDataDir: tmpData,
      });
      const completed = saveGoalState(
        { ...created, status: "completed", finishedAt: new Date().toISOString() },
        tmpData
      );
      expect(completed.status).toBe("completed");

      const afterPause = pauseGoal(convId, "late pause", tmpData);
      expect(afterPause?.status).toBe("completed");

      const afterCancel = cancelGoal(convId, "late cancel", tmpData);
      expect(afterCancel?.status).toBe("completed");
    } finally {
      fs.rmSync(tmpData, { recursive: true, force: true });
    }
  });
});
