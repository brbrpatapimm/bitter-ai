import { createTurnStepProgress } from "@/lib/chat/turn-progress";
import { prepareStepContext } from "@/lib/chat/step-compaction";
import { prepareStepLimits } from "@/lib/chat/step-limits";
import { requestStepCompletion } from "@/lib/chat/step-completion";
import { verifyBeforeFinalReply } from "@/lib/chat/verification-gate";
import { evaluateStepGuards } from "@/lib/chat/turn-guards";
import { prepareToolStep } from "@/lib/chat/prepare-tool-step";
import { preExecuteParallelTools } from "@/lib/chat/parallel-tool-execution";
import { executeStepTools } from "@/lib/chat/execute-step-tools";
import { verifyToolStep } from "@/lib/chat/verify-tool-step";
import { completeToolStep } from "@/lib/chat/complete-tool-step";
import { normalizeToolCalls } from "@/lib/stream-guard";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface RunAgentStepsInput {
  request: Request;
  effectiveMaxSteps: number;
  isManualCompactTurn: PreparedChatTurn["isManualCompactTurn"];
  manualCompactRestPrompt: PreparedChatTurn["manualCompactRestPrompt"];
  computeStepBudgetChars: () => 420000 | 96000 | 44000;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  chatMessages: PreparedChatTurn["chatMessages"];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  fastSemanticSummarizer: ((transcriptText: string, deterministicDraft: string) => Promise<string | null>) | undefined;
  fileReadDedupCache: import("@/lib/efficiency-engine").FileReadDedupCache;
  modelChain: PreparedChatTurn["modelChain"];
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  isPlanMode: PreparedChatTurn["isPlanMode"];
  PLAN_MODE_MAX_STEPS: 10;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  toolsUsed: string[];
  turnLoopStartedAt: number;
  MAX_TURN_WALL_CLOCK_MS: number;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  isDeepCoding: PreparedChatTurn["isDeepCoding"];
  isRegenerateRetry: PreparedChatTurn["isRegenerateRetry"];
  liveCatalogById: PreparedChatTurn["liveCatalogById"];
  effectiveEffort: PreparedChatTurn["effectiveEffort"];
  isActiveDesktopContext: PreparedChatTurn["isActiveDesktopContext"];
  loadedLazyMcpTools: Map<string, import("openai/resources/chat/completions/completions").ChatCompletionTool>;
  agentTools: PreparedChatTurn["agentTools"];
  message: PreparedChatTurn["message"];
  recentContextText: PreparedChatTurn["recentContextText"];
  conversationId: PreparedChatTurn["conversationId"];
  currentTurnId: PreparedChatTurn["currentTurnId"];
  isExplicitModelSelection: PreparedChatTurn["isExplicitModelSelection"];
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  activeConversationId: PreparedChatTurn["activeConversationId"];
  emitLiveUpdate: (rawText: string) => void;
  mcpBindings: PreparedChatTurn["mcpBindings"];
  hasImageAttachments: PreparedChatTurn["hasImageAttachments"];
  earlyComplexity: PreparedChatTurn["earlyComplexity"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  liveCatalog: PreparedChatTurn["liveCatalog"];
  isExplicitDesktopFastTurn: PreparedChatTurn["isExplicitDesktopFastTurn"];
  computerUseGuard: import("@/lib/mouse-control").ComputerUseActionGuard;
  allowedAgentToolNames: PreparedChatTurn["allowedAgentToolNames"];
  mcpBindingMap: PreparedChatTurn["mcpBindingMap"];
  ACTION_GUARD_TOOLS: Set<string>;
  loopBreaker: import("@/lib/bitter-guards").ToolLoopBreaker;
  syncPlanToClient: (persist?: boolean, allowEmpty?: boolean) => void;
  planTrigger: PreparedChatTurn["planTrigger"];
  attachments: PreparedChatTurn["attachments"];
  effectivePreset: PreparedChatTurn["effectivePreset"];
  liveIds: PreparedChatTurn["liveIds"];
  cleanPreviewCounts: Map<string, number>;
  fileMap: PreparedChatTurn["fileMap"];
  fileTimeTracker: import("@/lib/code-intel").FileTimeTracker;
  turnCheckpointId: string;
  checkpointOwner: PreparedChatTurn["checkpointOwner"];
  strategyTracker: import("@/lib/agent-brain").AdaptiveStrategyTracker;
  writeFileCountByPath: Map<string, number>;
  auth: PreparedChatTurn["auth"];
  activeWorkspaceId: PreparedChatTurn["activeWorkspaceId"];
  knownSecrets: PreparedChatTurn["knownSecrets"];
  isLocalMode: PreparedChatTurn["isLocalMode"];
  workspaceName: PreparedChatTurn["workspaceName"];
  stuckDetector: import("@/lib/swe-diagnostics").SemanticStuckDetector;
  controlDeviceAuthorized: PreparedChatTurn["controlDeviceAuthorized"];
  historyRows: PreparedChatTurn["historyRows"];
  subagentModelChain: string[];
  workspaceId: PreparedChatTurn["workspaceId"];
  localCwd: PreparedChatTurn["localCwd"];
  enabledSkills: PreparedChatTurn["enabledSkills"];
  loadedSkillSlugs: Set<string>;
  usedSkillsMap: Map<string, import("@/lib/types").SkillUsedEntry>;
  syncSkillsUsed: () => void;
  activeMcpBindings: PreparedChatTurn["activeMcpBindings"];
  autoDeepResearch: PreparedChatTurn["autoDeepResearch"];
  verifyRetryTracker: import("@/lib/swe-diagnostics").VerifyRetryBudgetTracker;
  serialBatchTracker: import("@/lib/efficiency-engine").SerialToolBatchTracker;
  timelineContext?: import("@/lib/workflow/timeline-producer").TimelineProducerContext;
  usageContext?: import("@/lib/metrics/usage-producer").UsageProducerContext;
}

export async function runAgentSteps(context: RunAgentStepsInput) {
  const { request, effectiveMaxSteps, isManualCompactTurn, manualCompactRestPrompt, turnProgress, isPlanMode, toolTurn, isDeepCoding } = context;
  for (let step = 0; !request.signal.aborted && step < effectiveMaxSteps; step++) {
    if (request.signal.aborted) break;
    if (isManualCompactTurn && !manualCompactRestPrompt) break;
    turnProgress.stepsExecutedInRound += 1;

    await prepareStepContext({ ...context, step });

    const { isFinalWrapUpStep } = prepareStepLimits({ ...context, step });

    const assistantTextBeforeStep = toolTurn.assistantText;
    const stepProgress = createTurnStepProgress(isFinalWrapUpStep);

    const toolCallMap = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();

    const isDeepOrPlan = isDeepCoding || isPlanMode;

    await requestStepCompletion({
      ...context,
      step,
      stepProgress,
      toolCallMap,
      isDeepOrPlan,
      isFinalWrapUpStep,
    });

    if (!stepProgress.completionOk && stepProgress.lastErr) throw stepProgress.lastErr;
    if (request.signal.aborted) break;
    if (stepProgress.stepText.trim()) {
      turnProgress.lastStepText = stepProgress.stepText;
    }

    const calls = normalizeToolCalls(Array.from(toolCallMap.values()));
    if (isFinalWrapUpStep) {
      turnProgress.exitedByLimit = true;
      break;
    }

    // Autonomous Self-Heal Verification Gate:
    // If the agent edited local code files and is about to finish without running verification,
    // automatically verify the project and bounce back into the loop to self-fix any errors!
    const verifyBeforeFinalReplyResult = await verifyBeforeFinalReply({ ...context, calls, assistantTextBeforeStep, stepProgress });
    if (verifyBeforeFinalReplyResult === "continue") continue;

    // No-Tool Action Hallucination Guard:
    // Prevent models from falsely claiming "Selesai. 5 pesan terkirim" or inventing old-turn results
    // without actually calling a tool in this turn!
    const evaluateStepGuardsResult = evaluateStepGuards({
      ...context,
      calls,
      stepProgress,
      isFinalWrapUpStep,
      assistantTextBeforeStep,
      step,
    });
    if (evaluateStepGuardsResult === "continue") continue;
    if (evaluateStepGuardsResult === "break") break;

    // Anti-Infinite-Loop Guard:
    // 1. If the model emitted a substantive final answer alongside ONLY `update_plan`,
    //    preserve the answer, apply the plan update, and exit cleanly without wiping/rewriting.
    // 2. If the model repeated an identical long draft across steps while still calling tools,
    //    preserve the draft and stop looping immediately.
    const prepareToolStepResult = prepareToolStep({ ...context, calls, stepProgress, assistantTextBeforeStep });
    if (prepareToolStepResult.action === "break") break;
    const { toolStep, turnDirectVisionImages, preserveFinalWithPlanOnly } = prepareToolStepResult;

    // Parallel pre-execution for independent read-only async I/O batches (MCP reads, web_search, scrape_url)
    // so batched multi-tool turns run concurrently (3x-6x faster) while preserving exact deterministic order.
    const {
      preExecutedWebSearch,
      preExecutedScrapeUrl,
      preExecutedGenerateImage,
      preExecutedListFiles,
      preExecutedReadFile,
      preExecutedSearchCode,
      preExecutedFindSymbol,
      preExecutedRepoMap,
      preExecutedFindCallers,
      preExecutedReadSymbol,
      preExecutedLspQuery,
      preExecutedSemanticSearch,
      preExecutedDepGraph,
      preExecutedGitInspect,
      preExecutedLspDiag,
      preExecutedMcp,
    } = await preExecuteParallelTools({ ...context, calls });

    const executeStepToolsResult = await executeStepTools({
      ...context,
      calls,
      toolStep,
      preExecutedWebSearch,
      preExecutedScrapeUrl,
      turnDirectVisionImages,
      preExecutedGenerateImage,
      preExecutedListFiles,
      preExecutedReadFile,
      step,
      preExecutedSearchCode,
      preExecutedFindSymbol,
      preExecutedRepoMap,
      preExecutedFindCallers,
      preExecutedReadSymbol,
      preExecutedLspQuery,
      preExecutedSemanticSearch,
      preExecutedDepGraph,
      preExecutedGitInspect,
      preExecutedLspDiag,
      preExecutedMcp,
    });
    if (executeStepToolsResult.action === "return") return "return" as const;
    const { stepToolStartIdx } = executeStepToolsResult;
    turnProgress.toolCallsExecutedInRound += calls.length;

    // Track serial single-tool streaks & adaptive effort signals across steps
    verifyToolStep({
      ...context,
      stepToolStartIdx,
      calls,
      stepProgress,
      toolStep,
      step,
    });

    // If the model already delivered a substantive final answer alongside `update_plan`,
    // we applied the plan update while keeping the answer — exit cleanly now!
    const completeToolStepResult = completeToolStep({ ...context, preserveFinalWithPlanOnly, calls, toolStep, turnDirectVisionImages });
    if (completeToolStepResult === "break") break;
  }
}
