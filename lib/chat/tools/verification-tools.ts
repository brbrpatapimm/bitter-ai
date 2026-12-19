import { isOneOf } from "@/lib/chat/tools/arguments";
import { runProjectVerification } from "@/lib/project-intel";
import { listWorkspaceCheckpoints, rollbackToCheckpoint } from "@/lib/checkpoints";
import type { CommandRequest } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleRunVerification(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    call,
    collectedToolItems,
    toolsUsed,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const rawKind = String(args.kind ?? "auto");
  const kind: "auto" | "typecheck" | "lint" | "test" | "build" =
    isOneOf(rawKind, ["typecheck", "lint", "test", "build"])
      ? rawKind
      : "auto";
  const res = canUseLocalFs
    ? await runProjectVerification(toolTurn.currentLocalCwd, kind)
    : { ok: false, command: kind, exitCode: 1, output: "Requires local desktop mode" };
  const verReq: CommandRequest = {
    id: call.id,
    kind: "run_command",
    command: res.command || `verify:${kind}`,
    allowed: true,
    output: res.output,
    exitCode: res.exitCode,
    status: "executed",
  };
  collectedToolItems.push(verReq);
  toolTurn.hadVerification = true;
  toolTurn.lastVerificationFailed = res.exitCode !== 0;
  if (res.exitCode === 0) {
    toolTurn.unrecoveredLoopBreaker = false;
    toolTurn.unrecoveredStuckDetector = false;
    toolTurn.unrecoveredTestStuckDetector = false;
  }
  toolsUsed.push("run_verification");
  send("tool_call", { name: "run_verification", path: res.command || kind });
  send("command_request", { ...verReq, cwd: toolTurn.currentLocalCwd });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export async function handleListCheckpoints(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { send, canUseLocalFs, chatMessages, call, toolTurn } = context;
  send("tool_call", { name: "list_checkpoints", path: toolTurn.currentLocalCwd });
  const checkpoints = canUseLocalFs
    ? await listWorkspaceCheckpoints(toolTurn.currentLocalCwd)
    : [];
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      ok: canUseLocalFs,
      cwd: toolTurn.currentLocalCwd,
      checkpoints,
    }),
  });
}

export async function handleRollbackCheckpoint(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    send,
    canUseLocalFs,
    toolsUsed,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const requestedCpId =
    typeof args.checkpoint_id === "string" && args.checkpoint_id.trim()
      ? args.checkpoint_id.trim()
      : undefined;
  send("tool_call", {
    name: "rollback_checkpoint",
    path: requestedCpId || "latest",
  });
  try {
    if (!canUseLocalFs) {
      throw new Error("Checkpoints require local workspace mode.");
    }
    const rb = await rollbackToCheckpoint({
      cwd: toolTurn.currentLocalCwd,
      checkpointId: requestedCpId,
    });
    toolsUsed.push("rollback_checkpoint");
    toolTurn.hadVerification = true;
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ ok: true, ...rb }),
    });
  } catch (rbErr) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: rbErr instanceof Error ? rbErr.message : String(rbErr),
      }),
    });
  }
}
