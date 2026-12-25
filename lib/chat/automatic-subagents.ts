import { randomUUID } from "crypto";
import {
  countTrackedRepoFiles,
  createTeamBudgetLedger,
  isCliModelId,
  planAutoSubagents,
  resolveScoutStepBudget,
  resolveSessionSubagentModelChain,
  resolveSubagentPreset,
  runParallelSubagents,
} from "@/lib/subagents";
import { assessTaskDepth } from "@/lib/workflow/task-plan";
import { listLocalEntries } from "@/lib/local-fs";
import type { SubagentGroupItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface LaunchAutomaticSubagentsInput {
  agentPrefs: PreparedChatTurn["agentPrefs"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  autoDeepResearch: PreparedChatTurn["autoDeepResearch"];
  request: Request;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  message: PreparedChatTurn["message"];
  hasImageAttachments: PreparedChatTurn["hasImageAttachments"];
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  isPlanMode: PreparedChatTurn["isPlanMode"];
  priorHistoryRows: PreparedChatTurn["priorHistoryRows"];
  subagentModelChain: string[];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  liveCatalog: PreparedChatTurn["liveCatalog"];
  modelChain: PreparedChatTurn["modelChain"];
  fileMap: PreparedChatTurn["fileMap"];
  turnCheckpointId: string;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  toolsUsed: string[];
  chatMessages: PreparedChatTurn["chatMessages"];
}

export async function launchAutomaticSubagents({
  agentPrefs,
  canUseLocalFs,
  autoDeepResearch,
  request,
  toolTurn,
  message,
  hasImageAttachments,
  isDesktopControlTurn,
  isPlanMode,
  priorHistoryRows,
  subagentModelChain,
  send,
  liveCatalog,
  modelChain,
  fileMap,
  turnCheckpointId,
  collectedToolItems,
  toolsUsed,
  chatMessages,
}: LaunchAutomaticSubagentsInput) {
  if (agentPrefs.autoSubagentsEnabled && canUseLocalFs && !autoDeepResearch && !request.signal.aborted) {
    let hasExistingWorkspaceFiles = false;
    let hasSourceCodeFiles = false;
    try {
      const topEntries = listLocalEntries(".", toolTurn.currentLocalCwd);
      const visibleEntries = topEntries.entries.filter((entry) => !entry.startsWith("."));
      hasExistingWorkspaceFiles = visibleEntries.length > 0;
      const SOURCE_SIGNAL_RE =
        /^(?:src|app|lib|components|pages|server|client|api|packages|tests?|cmd|internal|pkg)\/?$|\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|php|rb|vue|svelte|astro|html|css|scss|lua|luau)$|^(?:package\.json|tsconfig\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|Makefile|Dockerfile)$/i;
      hasSourceCodeFiles = visibleEntries.some((entry) => SOURCE_SIGNAL_RE.test(entry));
    } catch {
      hasExistingWorkspaceFiles = false;
      hasSourceCodeFiles = false;
    }

    const repoFileCount = canUseLocalFs ? countTrackedRepoFiles(toolTurn.currentLocalCwd) : 0;
    const assessment = assessTaskDepth({
      message,
      isPlanMode,
      repoFileCount,
      selectedModel: modelChain[0] ?? null,
    });
    send("intelligence_event", {
      kind: "task_triage",
      label: assessment.lane,
      detail: assessment.reasonCode,
      ...(assessment.preservedUserModel ? { model: assessment.preservedUserModel } : {}),
    });
    if (assessment.lane === "answer" && !assessment.shouldSpawnTeam) {
      return;
    }
    const autoSubPlan = planAutoSubagents({
      message,
      enabled: agentPrefs.autoSubagentsEnabled,
      canUseLocalFs,
      hasWorkspaceFiles: hasExistingWorkspaceFiles,
      hasImageAttachment: hasImageAttachments,
      hasSourceCodeFiles,
      isDesktopControlTurn,
      autoDeepResearch,
      isPlanMode,
      repoFileCount,
      hasPriorConversationTurns: priorHistoryRows.length > 0,
    });

    const subRouting = agentPrefs.subagentRouting;
    const routingMode = subRouting?.mode ?? "inherit_parent";
    const parentSelectedModel = modelChain[0] ?? null;
    const parentActiveModel = toolTurn.modelUsed || modelChain[0] || null;
    const allowCrossProviderFallback = subRouting?.allowCrossProviderFallback ?? false;
    const allowedFallbackModels = subRouting?.allowedFallbackModels;
    const roleModels = subRouting?.roleModels;
    const resolvedTaskChains =
      autoSubPlan?.tasks.map((task) =>
        resolveSessionSubagentModelChain({
          mode: routingMode,
          preset: resolveSubagentPreset(task.role, task.preset),
          allowWrite: false,
          parentSelectedModel,
          parentActiveModel,
          roleModels,
          allowCrossProviderFallback,
          allowedFallbackModels,
          liveModels: liveCatalog.models,
          fallbackChain: routingMode === "auto" ? subagentModelChain : modelChain,
        }).modelChain
      ) ?? [];
    const hasAnyResolvedModel =
      resolvedTaskChains.some((chain) => chain.length > 0) || subagentModelChain.length > 0;
    const hasFastNonCliSubagentModel =
      resolvedTaskChains.some((chain) => chain.some((id) => !isCliModelId(id))) ||
      (routingMode === "auto" && subagentModelChain.some((id) => !isCliModelId(id)));
    const allowThisAutoSubPlan =
      autoSubPlan &&
      autoSubPlan.tasks.length > 0 &&
      hasAnyResolvedModel &&
      hasFastNonCliSubagentModel;

    if (allowThisAutoSubPlan && autoSubPlan) {
      if (autoSubPlan.reason === "giant_repo_fast_scout") {
        send("intelligence_event", {
          kind: "fast_scout",
          label: `Fast-Scout (${repoFileCount.toLocaleString()} files)`,
          detail: autoSubPlan.tasks.map((t) => t.role).join(" + "),
        });
      }
      const autoGroupId = `subgrp_auto_${randomUUID().slice(0, 8)}`;
      send("status", {
        message: `Auto-spawning ${autoSubPlan.tasks.length} parallel sub-agents...`,
      });
      send("tool_call", {
        name: "spawn_subagents",
        path: autoSubPlan.tasks.map((t) => t.role).join(", "),
        count: autoSubPlan.tasks.length,
      });

      // 60s soft wall-clock cap on pre-flight scouts so fast non-CLI scouts finish reliably without stalling Step 0.
      // If soft cap fires with 0 completed scouts, silently dismiss the auto-group and let coordinator answer cleanly.
      const autoSubAbort = new AbortController();
      let timedOutByCap = false;
      const onParentAbort = () => autoSubAbort.abort(request.signal.reason);
      request.signal.addEventListener("abort", onParentAbort, { once: true });
      const autoSubTimer = setTimeout(() => {
        timedOutByCap = true;
        autoSubAbort.abort(new Error("Pre-flight scout timed out after 60s"));
      }, 60_000);

      if (!toolTurn.teamBudget) {
        toolTurn.teamBudget = createTeamBudgetLedger({
          rootRunId: turnCheckpointId || autoGroupId,
          totalTokens: 48_000,
          synthesisReserveTokens: 6_000,
          verificationReserveTokens: 4_000,
          isPlanMode,
        });
      }

      let autoResults: Awaited<ReturnType<typeof runParallelSubagents>> = [];
      try {
        autoResults = await runParallelSubagents({
          tasks: autoSubPlan.tasks,
          modelChain: subagentModelChain.length > 0 ? subagentModelChain : modelChain,
          liveModels: liveCatalog.models,
          smartModelChain: modelChain,
          routingMode,
          parentSelectedModel,
          parentActiveModel,
          roleModels,
          allowCrossProviderFallback,
          allowedFallbackModels,
          canUseLocalFs,
          localCwd: toolTurn.currentLocalCwd,
          allowMutations: false,
          isPlanMode,
          teamBudget: toolTurn.teamBudget,
          fileMap,
          signal: autoSubAbort.signal,
          checkpointId: turnCheckpointId,
          maxSteps: resolveScoutStepBudget(repoFileCount),
          perStepTimeoutMs: 25_000,
          onGroupUpdate: (agents) => {
            send("subagent_update", {
              id: autoGroupId,
              agents,
              autoSpawned: true,
            });
          },
        });
      } finally {
        clearTimeout(autoSubTimer);
        request.signal.removeEventListener("abort", onParentAbort);
      }

      const completedReports = autoResults
        .filter((r) => r.status === "done" && r.summary.trim().length > 0)
        .map(
          (r) =>
            `### ${r.role} (${r.stepsCount} steps, ${((r.durationMs ?? 0) / 1000).toFixed(1)}s)\n${r.summary.slice(0, 4500)}`
        );

      const shouldDismissTimedOutAutoGroup =
        completedReports.length === 0 &&
        timedOutByCap &&
        !request.signal.aborted;

      if (shouldDismissTimedOutAutoGroup) {
        send("subagent_update", {
          id: autoGroupId,
          agents: [],
          autoSpawned: true,
          dismissed: true,
        });
      } else {
        const autoGroupItem: SubagentGroupItem = {
          id: autoGroupId,
          kind: "subagent_group",
          agents: autoResults,
          autoSpawned: true,
        };
        collectedToolItems.push(autoGroupItem);
        send("subagent_update", {
          id: autoGroupId,
          agents: autoResults,
          autoSpawned: true,
        });
      }

      if (completedReports.length > 0) {
        toolsUsed.push("spawn_subagents");
        chatMessages.push({
          role: "system",
          content: [
            `<auto_subagent_briefing reason="${autoSubPlan.reason}">`,
            `Bitter AI automatically ran ${completedReports.length} parallel read-only specialist sub-agents BEFORE your first turn so you have verified codebase evidence immediately.`,
            "Use their path:line findings directly — avoid re-scanning files they already verified unless you need exact lines before calling edit_file.",
            "",
            ...completedReports,
            "</auto_subagent_briefing>",
          ].join("\n"),
        });
      }
    }
  }
}
