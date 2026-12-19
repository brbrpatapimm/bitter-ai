import { isOneOf, readOptionalString } from "@/lib/chat/tools/arguments";
import { runGitAction, runGitInspect } from "@/lib/project-intel";
import type { CommandRequest } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleGitInspect(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "preExecutedGitInspect" | "send"
    | "toolTurn"
  >,
): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    preExecutedGitInspect,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const rawMode = String(args.mode ?? "status");
  const mode: "status" | "diff" | "staged" | "log" | "blame" =
    isOneOf(rawMode, ["diff", "staged", "log", "blame"])
      ? rawMode
      : "status";
  const target = readOptionalString(args.target);
  const res = canUseLocalFs
    ? (preExecutedGitInspect.get(call.id) ??
      (await runGitInspect(toolTurn.currentLocalCwd, mode, target)))
    : { ok: false, command: `git ${mode}`, output: "Requires local desktop mode", exitCode: 1 };
  send("tool_call", {
    name: "git_inspect",
    path: target ? `git ${mode} ${target}` : `git ${mode}`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export async function handleGitAction(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "collectedToolItems" | "send"
    | "toolTurn"
  >,
): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    collectedToolItems,
    send,
    toolTurn,
   } = context;
  const rawAction = String(args.action ?? "stage");
  const action: "stage" | "unstage" | "commit" | "branch" =
    isOneOf(rawAction, ["unstage", "commit", "branch"])
      ? rawAction
      : "stage";

  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        command: `git ${action}`,
        output: "Requires local desktop mode",
        exitCode: 1,
      }),
    });
  } else if (action === "commit" || action === "branch") {
    // Safety gate: require explicit user Run/Deny approval before committing or creating branches
    let approvalCmd = "";
    let validationError = "";
    if (action === "commit") {
      const msg = String(args.message ?? "")
        .replace(/[\r\n$`\\;|&<>]/g, " ")
        .replace(/"/g, "'")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      if (!msg) {
        validationError = "Commit message is required for git_action(commit).";
      } else {
        approvalCmd = `git commit -m "${msg}"`;
      }
    } else {
      const branch = String(args.branch_name ?? "")
        .trim()
        .replace(/[^a-zA-Z0-9._/-]/g, "");
      if (!branch) {
        validationError = "Valid branch_name is required for git_action(branch).";
      } else {
        approvalCmd = `git checkout -b ${branch}`;
      }
    }

    if (validationError) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({ ok: false, error: validationError }),
      });
    } else {
      const cmdReq: CommandRequest = {
        id: call.id,
        kind: "run_command",
        command: approvalCmd,
        allowed: true,
        reason:
          action === "commit"
            ? "Git commit requires your confirmation before modifying repository history."
            : "Creating a new Git branch requires your confirmation.",
        status: "pending",
      };
      collectedToolItems.push(cmdReq);
      send("tool_call", { name: "git_action", path: `${approvalCmd} (awaiting approval)` });
      send("command_request", { ...cmdReq, cwd: toolTurn.currentLocalCwd });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: true,
          status: "awaiting_user_approval",
          command: approvalCmd,
          message:
            "Presented an interactive Run / Deny approval card to the user. Wait for them to approve or deny.",
        }),
      });
    }
  } else {
    const res = await runGitAction(toolTurn.currentLocalCwd, action, {
      files: Array.isArray(args.files) ? args.files.map(String) : undefined,
      message: readOptionalString(args.message),
      branchName: readOptionalString(args.branch_name),
    });
    send("tool_call", { name: "git_action", path: res.command });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(res),
    });
  }
}
