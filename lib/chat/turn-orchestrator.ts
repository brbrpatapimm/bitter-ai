import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { runAgentSteps } from "@/lib/chat/agent-step-loop";
import { handleFailedChatTurn } from "@/lib/chat/turn-failure";
import { createLiveUpdateEmitter } from "@/lib/chat/live-update-emitter";
import { createTurnTrace } from "@/lib/chat/turn-trace";
import { createPartialPersistence } from "@/lib/chat/persist-partial-turn";
import { createTurnPresentation } from "@/lib/chat/turn-presentation";
import { tryDesktopFastTurn } from "@/lib/chat/desktop-fast-turn";
import { prepareQueueTurn } from "@/lib/chat/prepare-queue-turn";
import { runAutomaticResearch } from "@/lib/chat/automatic-research";
import { launchAutomaticSubagents } from "@/lib/chat/automatic-subagents";
import { compactOnRequest } from "@/lib/chat/manual-compaction";
import { prepareFinalReply } from "@/lib/chat/final-reply";
import { persistFinalReply } from "@/lib/chat/persist-final-turn";
import { learnFromChatTurn } from "@/lib/chat/turn-learning";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";
import type OpenAI from "openai";
import { getClientForModel } from "@/lib/llm";
import { AdaptiveStrategyTracker } from "@/lib/agent-brain";
import { FileTimeTracker } from "@/lib/code-intel";
import { ComputerUseActionGuard } from "@/lib/mouse-control";
import { resolveSessionSubagentModelChain, resolveSubagentModelChain } from "@/lib/subagents";
import { ToolLoopBreaker } from "@/lib/bitter-guards";
import {
  buildGoalContinuationPrompt,
  evaluateGoalRoundOutcome,
  GOAL_MAX_STEPS,
  GOAL_MAX_WALL_CLOCK_MS,
  stripGoalSentinels,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import { handleGoalControlCommand } from "@/lib/chat/goal-loop";
import {
  markGoalRunActive,
  markGoalRunInactive,
  pauseGoal,
  recordGoalRound,
} from "@/lib/chat/goal-store";
import { classifyLoopGuardMode } from "@/lib/guards/loop-breaker-rules";
import { buildFastSemanticSummarizer } from "@/lib/context-compactor";
import { SemanticStuckDetector, VerifyRetryBudgetTracker } from "@/lib/swe-diagnostics";
import { FileReadDedupCache, SerialToolBatchTracker } from "@/lib/efficiency-engine";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";
import {
  emitStoppedEvent,
  emitTerminalEvent,
  emitTurnStartedEvent,
  type TimelineProducerContext,
} from "@/lib/workflow/timeline-producer";

export async function runChatTurn(
  request: Request,
  controller: ReadableStreamDefaultController<Uint8Array>,
  prepared: PreparedChatTurn,
) {
  const { modelChain, activeConversationId, autoTriggeredSkills, localCwd, workspaceId, effectivePreset, autoDeepResearch, liveCatalog, isPlanMode, isLocalMode } = prepared;
  const turnProgress = createTurnRunProgress(prepared.pendingUserInsert);
  const send = createChatSseEmitter(controller, request.signal);

  const { collectedToolItems, emitLiveUpdate } = createLiveUpdateEmitter({ ...prepared, turnProgress, send });
  const toolTurn = createToolTurnState(modelChain[0] ?? "auto", localCwd);

  const { traceRecorder } = createTurnTrace(prepared);

  const timelineContext: TimelineProducerContext | undefined =
    isLocalMode && localCwd
      ? {
          ownerId: prepared.auth.userId,
          workspaceRoot: localCwd,
          runId: prepared.currentTurnId,
          taskId: activeConversationId,
          attempt: 1,
          generation: 1,
        }
      : undefined;
  const usageContext: import("@/lib/metrics/usage-producer").UsageProducerContext | undefined =
    isLocalMode && localCwd
      ? {
          ownerId: prepared.auth.userId,
          workspaceRoot: localCwd,
          taskId: activeConversationId ?? prepared.currentTurnId,
          agentRole: "parent",
        }
      : undefined;
  if (timelineContext) {
    emitTurnStartedEvent(timelineContext, {
      modelRequested: modelChain[0] ?? "auto",
      summary: "Chat turn started in local workspace.",
    });
  }

  const { persistPartialOnInterrupt } = createPartialPersistence({ ...prepared, collectedToolItems, turnProgress, toolTurn });
  let activeGoal: PersistedGoalState | null = null;
  let goalRunRegistered = false;

  send("meta", {
    conversationId: activeConversationId,
    workspaceId,
    preset: effectivePreset,
    model: toolTurn.modelUsed,
  });

  try {
    // Immediate zero-LLM `/goal status`, `/goal pause`, `/goal cancel` handling,
    // or init/resume persistent state for autonomous multi-round `/goal` execution.
    if (prepared.isGoalMode) {
      const goalInit = await handleGoalControlCommand({ prepared, send, turnProgress });
      if (goalInit.handled) return;
      activeGoal = goalInit.activeGoal;
      if (activeGoal && activeConversationId) {
        markGoalRunActive(activeConversationId);
        goalRunRegistered = true;
        send("goal_state", { goal: activeGoal });
        if (prepared.goalAction === "resume" || !prepared.goalObjective?.trim()) {
          prepared.chatMessages.push({
            role: "system",
            content: buildGoalContinuationPrompt(
              activeGoal,
              "Resuming from persisted checkpoint. Audit what is already complete on disk, finish all remaining requirements, verify, and emit <!-- GOAL_COMPLETE --> only when fully verified."
            ),
          });
        }
      }
    }


    // Committed Antigravity-style live step-checklist tracker:
    // Strictly populated ONLY by explicit `update_plan` calls (or fixed-phase research pipelines).
    // Never auto-appends reactive per-tool steps, "Drafting response", or status noise.


    const { syncPlanToClient, usedSkillsMap, syncSkillsUsed } = createTurnPresentation({ ...prepared, toolTurn, turnProgress, send, collectedToolItems });

    // Zero-LLM Direct Fast-Path: execute crystal-clear instant desktop/browser commands in <1-2s!
    // If anything isn't verified or fails, seamlessly fall through to the Fast-Model LLM agent.
    const tryDesktopFastTurnResult = await tryDesktopFastTurn({ ...prepared, toolTurn, send, collectedToolItems, turnProgress });
    if (tryDesktopFastTurnResult === "return") return;

    const strategyTracker = new AdaptiveStrategyTracker();
    const toolsUsed: string[] = [];







    const maxTotalWebCallsForTurn = autoDeepResearch ? 28 : 12;
    const isGoalRun = Boolean(activeGoal);
    const loopBreaker = new ToolLoopBreaker(
      3,
      isGoalRun ? 8 : 5,
      isGoalRun ? 6 : 4,
      6,
      8,
      isGoalRun ? 28 : 14,
      maxTotalWebCallsForTurn,
      isGoalRun ? 10 : 6
    );
    loopBreaker.setMode(classifyLoopGuardMode(prepared.message, isPlanMode));
    const stuckDetector = new SemanticStuckDetector();
    const computerUseGuard = new ComputerUseActionGuard();
    const fileTimeTracker = new FileTimeTracker();
    const { turnCheckpointId } = await prepareQueueTurn({ ...prepared, toolTurn });
    const ACTION_GUARD_TOOLS = new Set([
      "control_app",
      "inspect_app_ui",
      "capture_screenshot",
      "write_file",
      "edit_file",
      "run_command",
      "ask_user",
      "deep_research",
      "web_search",
      "scrape_url",
      "schedule_automation",
      "run_verification",
      "rollback_checkpoint",
    ]);

    // Auto Bitter Vane Search & Deep Research (strictly disabled in Local-Only Privacy Mode)
    await runAutomaticResearch({
            ...prepared,
            request,
            toolTurn,
            syncPlanToClient,
            send,
            toolsUsed,
            collectedToolItems,
          });

    // Session-aware sub-agent model chain (R01/R05): honor inherit_parent / custom routing policy.
    // Default inherit_parent keeps the user's selected/active session model strictly first without
    // forcing silent failover onto unrelated API providers.
    const subRouting = prepared.agentPrefs.subagentRouting;
    const subagentModelChain =
      subRouting?.mode === "auto"
        ? resolveSubagentModelChain(liveCatalog.models, modelChain)
        : resolveSessionSubagentModelChain({
            mode: subRouting?.mode ?? "inherit_parent",
            preset: "reviewer",
            parentSelectedModel: modelChain[0] ?? null,
            parentActiveModel: modelChain[0] ?? null,
            roleModels: subRouting?.roleModels,
            allowCrossProviderFallback: subRouting?.allowCrossProviderFallback ?? false,
            allowedFallbackModels: subRouting?.allowedFallbackModels,
            liveModels: liveCatalog.models,
            fallbackChain: modelChain,
          }).modelChain;

    // Pre-flight Auto-Spawn Sub-Agents (parallel read-only scouts for deep audits, perf debugging & multi-module tasks)
    await launchAutomaticSubagents({
            ...prepared,
            request,
            toolTurn,
            subagentModelChain,
            send,
            turnCheckpointId,
            collectedToolItems,
            toolsUsed,
          });

    const PLAN_MODE_MAX_STEPS = 10;
    const isGoalMode = Boolean(prepared.isGoalMode);
    const isUnlimitedCodingTurn = isLocalMode && !isPlanMode && !isGoalMode;
    const MAX_AGENT_STEPS = activeGoal
      ? activeGoal.stepsPerRound
      : isGoalMode
        ? GOAL_MAX_STEPS
        : isUnlimitedCodingTurn
          ? Number.POSITIVE_INFINITY
          : 24;
    const MAX_TURN_WALL_CLOCK_MS = activeGoal
      ? activeGoal.roundWallClockMs
      : isGoalMode
        ? GOAL_MAX_WALL_CLOCK_MS
        : isUnlimitedCodingTurn
          ? Number.POSITIVE_INFINITY
          : 7 * 60_000;
    const effectiveMaxSteps = isPlanMode ? PLAN_MODE_MAX_STEPS : MAX_AGENT_STEPS;
    let turnLoopStartedAt = Date.now();

    const loadedSkillSlugs = new Set<string>(
      autoTriggeredSkills.map((s) => s.slug.toLowerCase())
    );
    const cleanPreviewCounts = new Map<string, number>();

    const fastCompactModelId =
      subagentModelChain.find((id) => !/^(antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(id)) ||
      "";
    const fastSemanticSummarizer = fastCompactModelId
      ? buildFastSemanticSummarizer({
          modelId: fastCompactModelId,
          getClient: getClientForModel,
          signal: request.signal,
          timeoutMs: 10_000,
        })
      : undefined;

    const writeFileCountByPath = new Map<string, number>();
    const serialBatchTracker = new SerialToolBatchTracker();
    const fileReadDedupCache = new FileReadDedupCache();
    const verifyRetryTracker = new VerifyRetryBudgetTracker(2, 6);
    const loadedLazyMcpTools = new Map<string, OpenAI.Chat.Completions.ChatCompletionTool>();

    const computeStepBudgetChars = () => {
      const activeTargetModel = turnProgress.stickyWorkingModel || modelChain[0] || "";
      const isHighContextAcpModel = /^antigravity::/i.test(activeTargetModel);
      // High-context ACP models (200K-1M windows) keep warm server-side KV-cache up to ~105K tokens
      // so long 20-40 step builds do NOT thrash compaction or reset sessions mid-turn.
      return isHighContextAcpModel
        ? 420_000
        : isLocalMode
          ? 96_000
          : 44_000;
    };

    await compactOnRequest({
            ...prepared,
            computeStepBudgetChars,
            fastSemanticSummarizer,
            turnProgress,
            traceRecorder,
            send,
            toolTurn,
          });

    let segmentIndex = 0;
    while (true) {
      segmentIndex += 1;
      const roundStartedAt = new Date().toISOString();
      const toolsCountBeforeRound = toolsUsed.length;
      turnProgress.stepsExecutedInRound = 0;
      turnProgress.toolCallsExecutedInRound = 0;
      turnProgress.lastStepText = "";
      turnProgress.emittedInteractiveAskUser = false;
      turnProgress.emittedInteractivePlan = false;
      turnProgress.forceFinalWrapUp = false;
      turnProgress.exitedByLimit = false;
      turnProgress.exitedByLoopBreaker = false;
      if (segmentIndex > 1) {
        // Fresh segment budgets so one segment hitting a pacing/read cap can never kill
        // step 1 of the next autonomous `/goal` continuation segment.
        turnProgress.consecutiveBlockedSteps = 0;
        turnProgress.totalBlockedSteps = 0;
        turnProgress.explorationCallsBeforeEdit = 0;
        turnProgress.actionPacingStage = 0;
        loopBreaker.resetSegmentCounters();
      }
      turnLoopStartedAt = Date.now();

      const runAgentStepsResult = await runAgentSteps({
                                          ...prepared,
                                          request,
                                          effectiveMaxSteps,
                                          computeStepBudgetChars,
                                          send,
                                          turnProgress,
                                          fastSemanticSummarizer,
                                          fileReadDedupCache,
                                          traceRecorder,
                                          PLAN_MODE_MAX_STEPS,
                                          collectedToolItems,
                                          toolsUsed,
                                          turnLoopStartedAt,
                                          MAX_TURN_WALL_CLOCK_MS,
                                          toolTurn,
                                          loadedLazyMcpTools,
                                          emitLiveUpdate,
                                          computerUseGuard,
                                          ACTION_GUARD_TOOLS,
                                          loopBreaker,
                                          syncPlanToClient,
                                          cleanPreviewCounts,
                                          fileTimeTracker,
                                          turnCheckpointId,
                                          strategyTracker,
                                          writeFileCountByPath,
                                          stuckDetector,
                                          subagentModelChain,
                                          loadedSkillSlugs,
                                          usedSkillsMap,
                                          syncSkillsUsed,
                                          verifyRetryTracker,
                                          serialBatchTracker,
                                          timelineContext,
                                          usageContext,
                                        });
      if (runAgentStepsResult === "return") {
        if (activeGoal && activeConversationId && request.signal.aborted) {
          activeGoal = pauseGoal(activeConversationId, "Stopped by user.") ?? activeGoal;
          send("goal_state", { goal: activeGoal });
        }
        return;
      }

      if (!activeGoal) break;

      const roundToolsCount = Math.max(
        turnProgress.toolCallsExecutedInRound,
        toolsUsed.length - toolsCountBeforeRound
      );
      const rawRoundOutput = turnProgress.lastStepText || toolTurn.assistantText;
      const touchedPaths = collectedToolItems
        .filter(
          (item): item is import("@/lib/types").FileProposal =>
            item.kind === "write_file" && item.status === "applied"
        )
        .map((item) => item.path);

      const evaluation = evaluateGoalRoundOutcome({
        state: activeGoal,
        aborted: request.signal.aborted,
        outputText: rawRoundOutput,
        stepsExecuted: turnProgress.stepsExecutedInRound,
        toolCallsExecuted: roundToolsCount,
        hadFileEdits: toolTurn.hadFileEdits,
        canUseLocalFs: prepared.canUseLocalFs,
        verificationStatus: toolTurn.verification.status,
        exitedByLimit: turnProgress.exitedByLimit,
        exitedByLoopBreaker: turnProgress.exitedByLoopBreaker,
        emittedInteractiveAskUser: turnProgress.emittedInteractiveAskUser,
        emittedInteractivePlan: turnProgress.emittedInteractivePlan,
        hasUnrecoveredTestFailure:
          toolTurn.unrecoveredTestStuckDetector || toolTurn.consecutivePostEditTestFailures > 0,
      });

      const shouldContinue = evaluation.action === "continue";
      activeGoal = recordGoalRound({
        state: activeGoal,
        record: {
          round: activeGoal.round,
          startedAt: roundStartedAt,
          finishedAt: new Date().toISOString(),
          steps: turnProgress.stepsExecutedInRound,
          toolCalls: roundToolsCount,
          verificationStatus: toolTurn.verification.status,
          sentinel: evaluation.sentinel,
          decision: evaluation.action,
          reason: evaluation.reason,
          summary: stripGoalSentinels(rawRoundOutput).slice(0, 280),
        },
        nextStatus: evaluation.nextStatus,
        nextReason: evaluation.reason,
        nextStallCount: evaluation.nextStallCount,
        nextLoopBreakerCount: evaluation.nextLoopBreakerCount,
        outcomeSignature: evaluation.outcomeSignature,
        touchedFiles: touchedPaths,
        checkpointId: turnCheckpointId,
        verificationStatus: toolTurn.verification.status,
        incrementRound: shouldContinue,
      });
      send("goal_state", { goal: activeGoal });

      if (!shouldContinue) {
        const cleaned = stripGoalSentinels(toolTurn.assistantText);
        if (cleaned !== toolTurn.assistantText.trim()) {
          toolTurn.assistantText = cleaned;
          send("replace_text", { text: toolTurn.assistantText });
        }
        break;
      }

      send("status", {
        message: `Goal active — ${evaluation.reason}`,
      });
      if (rawRoundOutput.trim()) {
        const cleanedRoundSummary = stripGoalSentinels(rawRoundOutput).slice(0, 4000);
        prepared.chatMessages.push({
          role: "assistant",
          content: cleanedRoundSummary,
        });
        if (activeConversationId) {
          recordLocalSessionMessage({
            conversationId: activeConversationId,
            workspaceCwd: prepared.canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
            message: {
              role: "assistant",
              content: cleanedRoundSummary,
              modelUsed: toolTurn.modelUsed,
              toolCalls: collectedToolItems,
            },
          });
        }
      }
      if (toolTurn.verification.status !== "failed") {
        toolTurn.unrecoveredTestStuckDetector = false;
        toolTurn.consecutivePostEditTestFailures = 0;
      }
      prepared.chatMessages.push({
        role: "system",
        content: buildGoalContinuationPrompt(activeGoal, evaluation.auditPromptReason),
      });
      // Reset sticky verification state only if verification passed or failed isn't cleared yet
      if (toolTurn.assistantText.trim()) {
        const sep = "\n\n";
        toolTurn.assistantText = stripGoalSentinels(toolTurn.assistantText) + sep;
        send("replace_text", { text: toolTurn.assistantText });
      }
    }

    // Finalize committed checklist cleanly without ever appending bogus steps:
    // - Normal completion: mark remaining non-terminal steps `done` so nothing is stuck in `in_progress`.
    // - Step-limit / timeout wrap-up (`exitedByLimit`): preserve already-`done`/`skipped`/`failed` steps and
    //   demote unfinished `in_progress` steps back to `pending`.
    prepareFinalReply({
      ...prepared,
      collectedToolItems,
      toolTurn,
      turnProgress,
      syncPlanToClient,
      send,
      toolsUsed,
    });

    if (request.signal.aborted) {
      if (activeGoal && activeConversationId) {
        activeGoal = pauseGoal(activeConversationId, "Stopped by user.") ?? activeGoal;
        send("goal_state", { goal: activeGoal });
      }
      if (timelineContext) {
        emitStoppedEvent(timelineContext, { summary: "Chat turn stopped by user." });
      }
      await persistPartialOnInterrupt("Stopped by user.", evaluateTurnOutcome({ aborted: true }));
      return;
    }

    // Auto-resolve any Google Vertex grounding / Bing / DDG redirect URLs in the final answer
    // (skipped in Local-Only Privacy Mode or when present_plan card already owns the display).
    const { finalContentText, turnOutcome } = await persistFinalReply({
                                         ...prepared,
                                         request,
                                         traceRecorder,
                                         persistPartialOnInterrupt,
                                         toolTurn,
                                         send,
                                         collectedToolItems,
                                         turnProgress,
                                         turnCheckpointId,
                                         goalState: activeGoal,
                                       });

    if (timelineContext) {
      emitTerminalEvent(timelineContext, {
        status: "completed",
        reasonCode: "turn_completed",
        modelActual: toolTurn.modelUsed || null,
        summary: `Chat turn completed (${toolsUsed.length} tool call(s)).`,
      });
    }

    // Closed-loop background trace persistence + self-learning reflection (runs AFTER SSE `done`, 0ms user delay)
    learnFromChatTurn({ ...prepared, turnProgress, toolTurn, traceRecorder, finalContentText, turnOutcome });
  } catch (err) {
    if (activeGoal && activeConversationId) {
      activeGoal =
        pauseGoal(
          activeConversationId,
          request.signal.aborted
            ? "Stopped by user."
            : err instanceof Error
              ? err.message.slice(0, 200)
              : "Interrupted by error."
        ) ?? activeGoal;
      send("goal_state", { goal: activeGoal });
    }
    if (timelineContext) {
      if (request.signal.aborted) {
        emitStoppedEvent(timelineContext, { summary: "Chat turn interrupted by user." });
      } else {
        emitTerminalEvent(timelineContext, {
          status: "failed",
          reasonCode: "turn_error",
          modelActual: toolTurn.modelUsed || null,
          summary: err instanceof Error ? err.message.slice(0, 180) : "Chat turn failed.",
        });
      }
    }
    await handleFailedChatTurn({
            ...prepared,
            request,
            persistPartialOnInterrupt,
            turnProgress,
            toolTurn,
            traceRecorder,
            err,
            send,
          });
  } finally {
    if (goalRunRegistered && activeConversationId) {
      markGoalRunInactive(activeConversationId);
    }
    controller.close();
  }
}
