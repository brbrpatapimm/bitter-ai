import { readTrimmedString } from "@/lib/chat/tools/arguments";
import { createTeamBudgetLedger, MAX_PARALLEL_SUBAGENTS, resumeSubagentSession, runParallelSubagents, type SubagentPreset } from "@/lib/subagents";
import { runGitWorktreeTournament } from "@/lib/tournament-solver";
import type { SubagentGroupItem } from "@/lib/types";

import { invalidateTurnVerification, type ToolExecutionContext, type ToolExecutionResult, type ToolTurnState } from "./context";
import { computeWorkspaceContentFingerprint } from "@/lib/chat/turn-outcome/evidence";
import type { TournamentSolveResult } from "@/lib/tournament/types";

function recordTournamentTurnOutcome(params: {
  toolTurn: ToolTurnState;
  tourRes: TournamentSolveResult;
  verifyCommand?: string;
  cleanPreviewCounts: Map<string, number>;
  toolsUsed: string[];
}): void {
  const { toolTurn, tourRes, verifyCommand, cleanPreviewCounts, toolsUsed } = params;
  if (tourRes.applyConflict) {
    toolTurn.hadEditAttempt = true;
    toolTurn.hadCheckpointConflict = true;
    const files = tourRes.conflictFiles?.map((c) => c.path).join(", ");
    toolTurn.lastConflictDetail = files
      ? `Tournament apply blocked by external edits on: ${files}`
      : tourRes.winnerReason;
    return;
  }
  if (!tourRes.appliedWinner) return;
  toolTurn.hadEditAttempt = true;
  toolTurn.hadFileEdits = true;
  cleanPreviewCounts.clear();
  toolsUsed.push("solve_with_tournament");
  const passed = tourRes.ok && tourRes.postApplyVerification?.passed !== false;
  toolTurn.verification = { status: passed ? "passed" : "failed" };
  const fp = computeWorkspaceContentFingerprint(toolTurn.currentLocalCwd, tourRes.appliedFiles);
  toolTurn.verificationEvidence = {
    status: passed ? "passed" : "failed",
    command: verifyCommand || "tournament-verify",
    exitCode: tourRes.postApplyVerification?.exitCode ?? (passed ? 0 : 1),
    ranAt: new Date().toISOString(),
    kind: "tournament",
    reason: passed ? null : tourRes.winnerReason,
    verifiedFingerprint: fp,
    currentFingerprint: fp,
    stale: false,
    reproductionVerified: passed,
    regressionOnly: false,
  };
}

import {
  resolveChildPermissions,
  scheduleDelegationWaves,
  type DelegationRole,
} from "@/lib/subagents/delegation";

function mapPresetToRole(preset?: SubagentPreset, allowWrite?: boolean): DelegationRole {
  if (preset === "reviewer") return "reviewer";
  if (preset === "verifier") return "verifier";
  if (preset === "coder" || allowWrite) return "implementer";
  return "explorer";
}

export async function handleSpawnSubagents(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    chatMessages,
    call,
    send,
    subagentModelChain,
    modelChain,
    liveCatalog,
    canUseLocalFs,
    isPlanMode,
    fileMap,
    request,
    turnCheckpointId,
    checkpointOwner,
    collectedToolItems,
    pendingSystemNudges,
    toolTurn,
   } = context;
  const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
  const specs = rawTasks
    .slice(0, MAX_PARALLEL_SUBAGENTS)
    .map((t, idx) => {
      const rec = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      const rawPreset = readTrimmedString(rec.preset) as SubagentPreset | undefined;
      const rawWorkspace =
        rec.workspace === "worktree" ? ("worktree" as const) : ("inherit" as const);
      const rawTargets = Array.isArray(rec.allowed_targets)
        ? rec.allowed_targets.map(String)
        : Array.isArray(rec.files)
          ? rec.files.map(String)
          : [];
      const rawForbidden = Array.isArray(rec.forbidden_targets)
        ? rec.forbidden_targets.map(String)
        : [];
      const perms = resolveChildPermissions({
        role: mapPresetToRole(rawPreset, Boolean(rec.allow_write)),
        parent: {
          allowWrite: !isPlanMode && Boolean(rec.allow_write),
          allowVerify: !isPlanMode,
          allowShell: !isPlanMode && Boolean(rec.allow_write),
          isPlanOnly: isPlanMode,
          forbiddenTargets: rawForbidden,
        },
        requestedTargets: rawTargets,
      });
      return {
        role: String(rec.role ?? `Sub-Agent ${idx + 1}`).trim(),
        prompt: String(rec.prompt ?? "").trim(),
        allowWrite: perms.canWrite,
        workspace: rawWorkspace,
        ...(rawPreset ? { preset: rawPreset } : {}),
        ...(perms.allowedTargets.length > 0 ? { allowedTargets: perms.allowedTargets } : {}),
        ...(perms.forbiddenTargets.length > 0 ? { forbiddenTargets: perms.forbiddenTargets } : {}),
      };
    })
    .filter((s) => s.prompt.length > 0);

  if (specs.length === 0) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ error: "No valid sub-agent tasks provided." }),
    });
  } else {
    const groupId = `subgrp_${call.id}`;
    send("tool_call", {
      name: "spawn_subagents",
      path: specs.map((s) => s.role).join(", "),
      count: specs.length,
    });

    const wavePlan = scheduleDelegationWaves(
      specs.map((s, idx) => ({
        taskId: String(idx),
        role: s.allowWrite ? ("implementer" as const) : ("explorer" as const),
        allowedTargets: s.allowedTargets ?? [],
      })),
      3
    );

    if (!toolTurn.teamBudget) {
      toolTurn.teamBudget = createTeamBudgetLedger({
        rootRunId: turnCheckpointId || groupId,
        totalTokens: 64_000,
        synthesisReserveTokens: 8_000,
        verificationReserveTokens: 6_000,
        isPlanMode,
      });
    }

    const results: SubagentGroupItem["agents"] = new Array(specs.length);
    for (const wave of wavePlan.waves) {
      if (request.signal.aborted) break;
      const waveIndices = wave.map((w) => Number(w.taskId));
      const waveSpecs = waveIndices.map((idx) => specs[idx]);
      const waveRes = await runParallelSubagents({
        tasks: waveSpecs,
        modelChain: subagentModelChain.length > 0 ? subagentModelChain : modelChain,
        liveModels: liveCatalog.models,
        smartModelChain: modelChain,
        routingMode: context.agentPrefs.subagentRouting?.mode ?? "inherit_parent",
        parentSelectedModel: modelChain[0] ?? null,
        parentActiveModel: toolTurn.modelUsed || modelChain[0] || null,
        roleModels: context.agentPrefs.subagentRouting?.roleModels,
        parentGroupId: groupId,
        allowCrossProviderFallback:
          context.agentPrefs.subagentRouting?.allowCrossProviderFallback ?? false,
        allowedFallbackModels: context.agentPrefs.subagentRouting?.allowedFallbackModels,
        canUseLocalFs,
        localCwd: toolTurn.currentLocalCwd,
        allowMutations: !isPlanMode,
        isPlanMode,
        teamBudget: toolTurn.teamBudget,
        fileMap,
        signal: request.signal,
        checkpointId: turnCheckpointId,
        checkpointOwner,
        onGroupUpdate: (agents) => {
          send("subagent_update", { id: groupId, agents });
        },
      });
      for (let i = 0; i < waveIndices.length; i++) {
        results[waveIndices[i]] = waveRes[i];
      }
    }
    const finalResults = results.filter(Boolean);

    const groupItem: SubagentGroupItem = {
      id: groupId,
      kind: "subagent_group",
      agents: finalResults,
    };
    collectedToolItems.push(groupItem);
    send("subagent_update", { id: groupId, agents: finalResults });
    if (!isPlanMode && specs.some((s) => s.allowWrite) && finalResults.some((r) => r.status === "done")) {
      toolTurn.hadEditAttempt = true;
      invalidateTurnVerification(toolTurn);
    }

    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        completed: finalResults.filter((r) => r.status === "done").length,
        total: finalResults.length,
        reports: finalResults.map((r) => ({
          subagent_id: r.id,
          role: r.role,
          status: r.status,
          steps: r.stepsCount,
          summary: r.summary,
        })),
      }),
    });
    pendingSystemNudges.push(
      "<subagent_synthesis_required>\nYou received completed reports from parallel sub-agents above (each includes a resumable `subagent_id` for `message_subagent`). Synthesize ALL their findings directly into the clearest concise format (direct prose/bullets, path:line evidence, recommendations — or a compact table only if genuinely clearer) in the user's language. Do NOT ignore their reports or reply with generic follow-up questions.\n</subagent_synthesis_required>"
    );
  }
}

export async function handleMessageSubagent(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    chatMessages,
    call,
    send,
    fileMap,
    isPlanMode,
    liveCatalog,
    request,
    turnCheckpointId,
    checkpointOwner,
   } = context;
  const subId = String(args.subagent_id ?? args.subagentId ?? "").trim();
  const followMsg = String(args.message ?? "").trim();
  if (!subId || !followMsg) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ error: "Both subagent_id and message are required." }),
    });
  } else {
    send("tool_call", {
      name: "message_subagent",
      path: subId,
    });
    const allowedTargets = Array.isArray(args.allowed_targets)
      ? args.allowed_targets.map(String)
      : undefined;
    const forbiddenTargets = Array.isArray(args.forbidden_targets)
      ? args.forbidden_targets.map(String)
      : undefined;
    const res = await resumeSubagentSession({
      subagentId: subId,
      message: followMsg,
      fileMap,
      signal: request.signal,
      allowMutations: !isPlanMode,
      isPlanMode,
      allowedTargets,
      forbiddenTargets,
      checkpointId: turnCheckpointId,
      checkpointOwner,
      liveModels: liveCatalog.models,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        subagent_id: res.id,
        role: res.role,
        status: res.status,
        steps: res.stepsCount,
        summary: res.summary,
        ...(res.error ? { error: res.error } : {}),
      }),
    });
  }
}

export async function handleSolveWithTournament(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    isPlanMode,
    chatMessages,
    call,
    send,
    liveCatalog,
    modelChain,
    request,
    turnCheckpointId,
    checkpointOwner,
    cleanPreviewCounts,
    toolsUsed,
    toolTurn,
   } = context;
  const problem = String(args.problem ?? "").trim();
  const verifyCommand =
    typeof args.verify_command === "string" && args.verify_command.trim()
      ? args.verify_command.trim()
      : undefined;
  const candidatesCount =
    typeof args.candidates === "number" ? args.candidates : 2;
  const applyWinner = args.apply_winner !== false;

  if (!canUseLocalFs || isPlanMode) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: isPlanMode
          ? "solve_with_tournament is disabled in Plan Mode."
          : "solve_with_tournament requires local desktop Git repository mode.",
      }),
    });
  } else if (!problem) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Missing 'problem' description for tournament solver.",
      }),
    });
  } else {
    const groupId = `tourgrp_${call.id}`;
    send("intelligence_event", {
      kind: "tournament",
      label: `Worktree Tournament (${Math.min(Math.max(Math.floor(candidatesCount), 2), 3)} models)`,
      detail: verifyCommand || "auto verification",
    });
    send("tool_call", {
      name: "solve_with_tournament",
      path: `${Math.min(Math.max(Math.floor(candidatesCount), 2), 3)} isolated worktrees`,
    });
    let latestAgents: SubagentGroupItem["agents"] = [];
    const tourRes = await runGitWorktreeTournament({
      cwd: toolTurn.currentLocalCwd,
      problem,
      verifyCommand,
      candidatesCount,
      applyWinner,
      liveModels: liveCatalog.models,
      primaryModelChain: modelChain,
      signal: request.signal,
      checkpointId: turnCheckpointId,
      checkpointOwner,
      onCandidateUpdate: (agents) => {
        latestAgents = agents;
        send("subagent_update", { id: groupId, agents });
      },
    });
    const finalAgents: SubagentGroupItem["agents"] = latestAgents.length > 0
      ? latestAgents
      : tourRes.candidates.map((c) => ({
          id: `${groupId}_${c.candidateIndex}`,
          role: `Candidate ${c.candidateIndex + 1} (${c.family}: ${c.modelId.split("::").pop() || c.modelId})`,
          prompt: problem.slice(0, 240),
          status: c.eligible ? "done" : "failed",
          stepsCount: 0,
          durationMs: c.durationMs,
          summary: c.eligible
            ? `ELIGIBLE PASS (score=${c.score}, files=${c.changedFiles.length + c.deletedFiles.length})`
            : `REJECTED [${c.rejectionReasons.join(", ") || "ineligible"}] · ${c.summary || tourRes.winnerReason}`,
        }));
    if (finalAgents.length > 0) {
      const groupItem: SubagentGroupItem = {
        id: groupId,
        kind: "subagent_group",
        agents: finalAgents,
      };
      context.collectedToolItems.push(groupItem);
      send("subagent_update", { id: groupId, agents: finalAgents });
    }
    recordTournamentTurnOutcome({
      toolTurn,
      tourRes,
      verifyCommand,
      cleanPreviewCounts,
      toolsUsed,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(tourRes),
    });
  }
}
