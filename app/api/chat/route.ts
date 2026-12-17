import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import type OpenAI from "openai";
import { resolveAuth } from "@/lib/auth";
import {
  isNonAgentOrLowQualityModel,
  parseModelSelection,
  resolveDesktopFastModelChain,
  resolveModelChain,
  resolveVisionModelChain,
} from "@/lib/models";
import {
  clearModelCooldown,
  fetchLiveModels,
  getClientForModel,
  isModelOnCooldown,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import {
  HEDGE_DELAY_DESKTOP_MS,
  HEDGE_DELAY_MS,
  buildDiverseFailoverBackups,
  buildPartialAssistantContent,
  compactToolItemsForDb,
  getFirstTokenTimeoutMs,
  getStreamChunkIdleTimeoutMs,
  getStreamMaxStepDurationMs,
  hasSubstantiveProgress,
  isReasoningOrDeepThinkingModel,
  prioritizeFailoverCandidates,
  shouldLaunchHedgedBackup,
} from "@/lib/model-failover";
import {
  evaluateCommandPolicy,
  evaluateLocalCommandPolicy,
} from "@/lib/command-policy";
import { normalizeWorkspacePath, persistWorkspaceFile } from "@/lib/workspace-files";
import { executeWorkspaceCommand } from "@/lib/workspace-command";
import { extractDocumentFromBuffer, saveAttachmentToLocalCache } from "@/lib/doc-extract";
import {
  convertPdfToVisualEditablePptx,
  extractVideoKeyframes,
  isVideoFileName,
} from "@/lib/visual-doc";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import {
  resolveRedirectUrlsInMarkdown,
  reverseImageSearch,
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
} from "@/lib/web-tools";
import { runDeepResearch } from "@/lib/deep-research";
import {
  type VaneFocusSource,
  type VaneOptimizationMode,
} from "@/lib/vane-search";
import { getCompactLiveBrowserContext } from "@/lib/browser-cdp";
import {
  AdaptiveStrategyTracker,
  extractAutoLearnedHabits,
  generateSmartFollowUpChips,
} from "@/lib/agent-brain";
import {
  buildDeepCodingContextBlock,
  scanProposedCodeQuality,
} from "@/lib/code-quality";
import { createAutomation } from "@/lib/automations-store";
import {
  isReadmeInstallStubSkill,
  listAllSkills,
  matchAutoTriggeredSkills,
} from "@/lib/skills-store";
import {
  buildDependencyGraph,
  editLocalFileBatch,
  editLocalFileSurgical,
  FileTimeTracker,
  findSymbolInWorkspace,
  searchCodeInWorkspace,
} from "@/lib/code-intel";
import {
  findSymbolCallers,
  generateRepoMap,
  readSymbolSource,
  reindexFileInCodeGraph,
} from "@/lib/code-graph";
import { generateVisualAsset, previewWebPage } from "@/lib/web-preview";
import {
  getDevServerLogs,
  listDevServers,
  startDevServer,
  stopDevServer,
} from "@/lib/dev-server";
import {
  buildBitterMemoryPromptBlock,
  distillProceduralSkill,
  manageMemoryEntry,
  rankSessionSnippets,
} from "@/lib/bitter-memory";
import {
  buildPlanApprovalPayload,
  buildPlanModeDirective,
  detectPlanLanguage,
  shouldAutoTriggerPlanMode,
} from "@/lib/plan-mode";
import { getKnownProviderSecrets } from "@/lib/cloud-providers";
import {
  acquireProviderSlot,
  clearProviderRateLimit,
  getProviderRateLimitState,
  recordProviderRateLimit,
} from "@/lib/provider-queue";
import { redactSecrets } from "@/lib/secret-mask";
import {
  getFileDiagnostics,
  invalidateDiagnosticsCache,
} from "@/lib/lsp-diagnostics";
import {
  inspectWorkspaceStack,
  runGitAction,
  runGitInspect,
  runProjectVerification,
} from "@/lib/project-intel";
import {
  buildLiveScreenContextPrompt,
  captureDesktopSnapshot,
  getMonitorSnapshotState,
  readMonitorSettings,
} from "@/lib/screen-monitor";
import {
  captureWindowViaWorker,
  controlDesktopApp,
  evaluateAppControlSafety,
  inspectAppUi,
  isPureDesktopControlTurn,
  tryDirectDesktopFastPath,
  warmAppAutomationWorker,
  type ControlAppParams,
} from "@/lib/app-automation";
import {
  ComputerUseActionGuard,
  looksLikePrematureManualTutorial,
  parseControlDeviceCommand,
  type MouseSequenceStep,
} from "@/lib/mouse-control";
import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { classifyChatTurnIntent } from "@/lib/chat/intent-router";
import {
  collectSafeLeadingParallelCalls,
  runBoundedParallel,
} from "@/lib/chat/parallel-tools";
import {
  evaluateNoToolHallucinationGuard,
  persistTurnTrace,
  TurnTraceRecorder,
} from "@/lib/chat/turn-state";
import {
  buildEpisodicMemoryPromptBlock,
  getSuppressedSkillNames,
} from "@/lib/memory-index";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import {
  callMcpServerTool,
  loadActiveMcpToolBindings,
  type ActiveMcpToolBinding,
} from "@/lib/mcp-client";
import {
  countTrackedRepoFiles,
  MAX_PARALLEL_SUBAGENTS,
  planAutoSubagents,
  resolveSubagentModelChain,
  resumeSubagentSession,
  runParallelSubagents,
  type SubagentPreset,
} from "@/lib/subagents";
import { runGitWorktreeTournament } from "@/lib/tournament-solver";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";
import {
  runAdversarialDiffCritic,
  shouldAutoEscalateToTournament,
  shouldRunAutoAdversarialCritic,
} from "@/lib/adversarial-critic";
import { executeSandboxedCommand, type SandboxMode } from "@/lib/sandbox-exec";
import {
  buildPromptMasterBrief,
  isDirectSimpleCommand,
} from "@/lib/prompt-master";
import {
  buildHighIqLocalSystemPrompt,
  withToolRecovery,
} from "@/lib/harness-iq";
import {
  buildLazyMcpDirectoryPrompt,
  buildUnifiedStaticToolCatalog,
  capToolsForProviderApi,
  classifyToolProfile,
  LAZY_MCP_TOOL_THRESHOLD,
  measureToolCatalogChars,
  PRIVACY_BLOCKED_WEB_TOOLS,
  resolveLazyMcpToolSchemas,
  selectToolCatalogStrategy,
} from "@/lib/token-optimizer";
import {
  executeLocalShellCommand,
  formatFileWithHashAnchors,
  getDefaultLocalCwd,
  isLocalDesktopRuntime,
  listLocalEntries,
  readLocalFile,
  readLocalImageAsDataUrl,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import {
  appendMemoryNote,
  buildAutoMemoryPromptBlock,
  buildEffortAndStylePromptBlock,
  loadProjectInstructions,
  mapEffortToReasoningParam,
  readAgentPreferences,
} from "@/lib/agent-context";
import {
  ACP_NATIVE_TOOL_REJECTED_MARKER,
  detectMonologueLoop,
  extractCleanLiveUpdateText,
  extractFallbackToolCalls,
  extractImplicitUserQuestion,
  looksLikePassiveDeferral,
  looksLikeUnfulfilledActionAnnouncement,
  normalizeCommittedPlanSteps,
  normalizeToolCalls,
  parseLenientJson,
  sanitizeHistoryAssistantText,
  shouldInjectResumeCheckpoint,
  StreamSanitizer,
  stripMetaSelfTalk,
} from "@/lib/stream-guard";
import {
  buildSemanticContinuationNudge,
  computeDraftSignature,
  isSubstantiveReplyWithPlanOnly,
  ToolLoopBreaker,
  validateDestructiveOverwrite,
  validateFullFileRewriteGuard,
  verifyResponseFilePaths,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import {
  buildFastSemanticSummarizer,
  computeContextBudgetStats,
  microCompactConversationHistory,
  semanticCompactConversationHistory,
  stabilizeSystemPromptForPrefixCache,
} from "@/lib/context-compactor";
import { filterModelChainForLocalPrivacy } from "@/lib/local-llm-hub";
import {
  extractVerifyErrorWindow,
  formatTestFailureDigestBlock,
  isVerificationCommand,
  parseTestFailureDigest,
  SemanticStuckDetector,
  VerifyRetryBudgetTracker,
} from "@/lib/swe-diagnostics";
import {
  collectUncompactedToolCallIds,
  FileReadDedupCache,
  resolveAdaptiveStepEffort,
  SerialToolBatchTracker,
} from "@/lib/efficiency-engine";
import {
  createEngineeringTask,
  getEngineeringTask,
  listEngineeringTasks,
  listWorkflowRuns,
  VALID_TASK_PRIORITIES,
  VALID_WORKFLOW_PRESETS,
} from "@/lib/engineering-store";
import { enqueueWorkflowRun } from "@/lib/workflow-orchestrator";
import type { EngineeringTaskPriority, WorkflowPreset } from "@/lib/types";
import {
  buildBitterSelfHelpBlock,
  buildSlashCommandCliHintBlock,
  classifyTurnComplexity,
  matchSkillBySlashCommand,
  resolveInstantFastModelChain,
} from "@/lib/complexity-router";
import {
  ensureTurnCheckpoint,
  listWorkspaceCheckpoints,
  recordFileCheckpointSnapshot,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import {
  evaluateTurnOutcome,
  QUEUED_PROMPT_INTERNAL_NOTE,
} from "@/lib/prompt-queue";
import { setQueuedPromptStatusInDb } from "@/lib/prompt-queue-store";
import {
  buildRelevantHabitsPromptBlock,
  confirmGlobalHabit,
  deleteGlobalHabit,
  listGlobalHabits,
  normalizeProjectScopeSlug,
  readGlobalHabitsMarkdown,
  upsertGlobalHabit,
} from "@/lib/habits-engine";
import {
  buildTieredProjectDocsContext,
  readProjectDocSection,
} from "@/lib/project-docs-index";
import {
  buildDynamicSessionStateBlock,
  readSessionStateDoc,
} from "@/lib/session-state-doc";
import type {
  AgentToolItem,
  CommandRequest,
  EffortLevel,
  FileProposal,
  FollowUpSuggestionsItem,
  ImagePreviewItem,
  LiveUpdateItem,
  PlanApprovalItem,
  PlanChecklistItem,
  PlanStep,
  ResearchSourcesItem,
  SkillsUsedItem,
  SkillUsedEntry,
  SubagentGroupItem,
  UiReferenceOption,
  UiReferenceShowcaseItem,
  UserQuestionItem,
  UserQuestionSpec,
  VisualDiffItem,
} from "@/lib/types";

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(120).default("application/octet-stream"),
  size: z.number().nonnegative().max(30_000_000).default(0),
  kind: z.enum(["image", "file"]),
  dataUrl: z.string().max(35_000_000).optional(),
  textContent: z.string().max(150_000).optional(),
});

const chatSchema = z
  .object({
    conversationId: z.string().uuid().optional(),
    workspaceId: z.string().uuid().optional(),
    clientRequestId: z.string().trim().max(120).optional(),
    message: z.string().trim().max(32000).default(""),
    attachments: z.array(attachmentSchema).max(6).optional(),
    modelPreset: z.string().trim().min(1).max(120).optional(),
    executionMode: z.enum(["auto", "plan"]).optional().default("auto"),
    skipAutoPlan: z.boolean().optional().default(false),
    fromQueue: z.boolean().optional().default(false),
    queueItemId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{3,80}$/)
      .optional(),
    effort: z.enum(["low", "medium", "high", "max"]).optional(),
    localContext: z
      .object({
        enabled: z.boolean(),
        cwd: z.string().max(400).optional(),
      })
      .optional(),
  })
  .refine(
    (data) => data.message.length > 0 || (data.attachments?.length ?? 0) > 0,
    { message: "Message or attachment is required" }
  );

const NEW_CONV_DEDUP_WINDOW_MS = 12_000;
const gChatDedup = globalThis as unknown as {
  __bitterNewConvDedup?: Map<string, { conversationId: string; ts: number }>;
};
if (!gChatDedup.__bitterNewConvDedup) {
  gChatDedup.__bitterNewConvDedup = new Map();
}
const recentNewConvMap = gChatDedup.__bitterNewConvDedup;

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}


export async function POST(request: Request) {
  const reqStartMs = Date.now();
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = chatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid chat payload" }, { status: 400 });
  }

  const {
    message,
    attachments = [],
    modelPreset,
    executionMode: requestedExecutionMode,
    skipAutoPlan,
    fromQueue,
    queueItemId,
    effort: requestedEffort,
    localContext,
  } = parsed.data;
  const canUseLocalFs = Boolean(localContext?.enabled) && isLocalDesktopRuntime();
  const isLocalMode = canUseLocalFs;
  const localCwd = canUseLocalFs
    ? localContext?.cwd?.trim() || getDefaultLocalCwd()
    : getDefaultLocalCwd();

  const attachmentLabels = attachments.map((a) =>
    a.kind === "image" ? `[Attached image: ${a.name}]` : `[Attached file: ${a.name}]`
  );
  const storedUserContent = [message, ...attachmentLabels].filter(Boolean).join("\n");
  const titleSeed =
    message || attachments[0]?.name || "New conversation";

  let workspaceId = parsed.data.workspaceId;
  let workspaceName = "Default";
  let conversationId = parsed.data.conversationId;

  const preControlCmd = parseControlDeviceCommand(message);
  const preIsLikelyDesktopControl =
    canUseLocalFs &&
    (preControlCmd.invoked || isPureDesktopControlTurn(preControlCmd.instruction));
  const looksLikeApprovalOrAnswer =
    /^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(message) ||
    /\b(?:approved\.?\s*execute|setuju\.?\s*jalankan|lanjut eksekusi|setujui & jalankan)\b/i.test(message);

  // Dual-Trigger Non-Locking Planning Mode:
  // - Manual ("plan"): user toggled Plan pill, pressed Shift+Tab, or ran /plan
  // - Auto ("auto"): Smart Auto-Plan activates ONLY on large/architectural/explicit-plan tasks
  //   (normal edits, fixes, Q&A, commands, and "langsung aja" execute immediately without locking)
  const planTrigger: "manual" | "auto" | null =
    requestedExecutionMode === "plan"
      ? "manual"
      : shouldAutoTriggerPlanMode({
            message,
            skipAutoPlan: Boolean(skipAutoPlan),
            isDesktopControlTurn: preIsLikelyDesktopControl,
            lockSecondInterview: looksLikeApprovalOrAnswer,
          })
        ? "auto"
        : null;
  const isPlanMode = planTrigger !== null;
  const planLang = detectPlanLanguage(message);

  const isLikelyControlDevice = preIsLikelyDesktopControl && !isPlanMode;
  if (isLikelyControlDevice) {
    warmAppAutomationWorker();
  }

  const wantsExplicitMcp =
    /\b(mcp|figma|mobbin|supabase|shadcn|tabler|wingo|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure|codebase[-_ ]?memory|graph)\b/i.test(
      message
    );

  // Batch ALL independent lookups into ONE single parallel round-trip (eliminates 3-4 sequential DB trips + 1.8s MCP stall!)
  const [
    convLookup,
    wsLookup,
    profLookup,
    priorHistoryLookup,
    fileLookup,
    liveCatalog,
    mcpBindings,
  ] = await Promise.all([
    conversationId
      ? auth.db
          .from("conversations")
          .select("id, workspace_id, model_preset")
          .eq("id", conversationId)
          .eq("user_id", auth.userId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    workspaceId
      ? auth.db
          .from("workspaces")
          .select("id, name")
          .eq("id", workspaceId)
          .eq("user_id", auth.userId)
          .maybeSingle()
      : auth.db
          .from("workspaces")
          .select("id, name")
          .eq("user_id", auth.userId)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle(),
    !modelPreset
      ? auth.db
          .from("profiles")
          .select("default_model")
          .eq("id", auth.userId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    conversationId
      ? auth.db
          .from("messages")
          .select("role, content, tool_calls")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: false })
          .limit(24)
      : Promise.resolve({ data: [] as Array<{ role: string; content: string; tool_calls: unknown }> }),
    !canUseLocalFs && workspaceId
      ? auth.db
          .from("files")
          .select("path, content")
          .eq("workspace_id", workspaceId)
          .order("path", { ascending: true })
      : Promise.resolve({ data: [] as Array<{ path: string; content: string }> }),
    fetchLiveModels(),
    isLikelyControlDevice && !wantsExplicitMcp
      ? Promise.resolve([] as ActiveMcpToolBinding[])
      : loadActiveMcpToolBindings({
          maxWaitMs: wantsExplicitMcp ? 1_200 : 0,
        }).catch(() => [] as ActiveMcpToolBinding[]),
  ]);

  if (conversationId) {
    const conv = convLookup.data;
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    workspaceId = conv.workspace_id;
  }

  let resolvedWs = wsLookup.data;
  if (workspaceId && resolvedWs?.id !== workspaceId) {
    const { data: exactWs } = await auth.db
      .from("workspaces")
      .select("id, name")
      .eq("id", workspaceId)
      .eq("user_id", auth.userId)
      .maybeSingle();
    resolvedWs = exactWs;
  }
  if (!resolvedWs) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }
  workspaceId = resolvedWs.id;
  workspaceName = resolvedWs.name || "Default";

  const effectivePreset = modelPreset || profLookup.data?.default_model || "balanced";

  // Cloud-only fallback if workspaceId was only resolved after conv/first-workspace lookup
  let fileRows = (fileLookup.data ?? []) as Array<{ path: string; content: string }>;
  if (!canUseLocalFs && !parsed.data.workspaceId && workspaceId) {
    const { data: fallbackFiles } = await auth.db
      .from("files")
      .select("path, content")
      .eq("workspace_id", workspaceId)
      .order("path", { ascending: true });
    fileRows = (fallbackFiles ?? []) as Array<{ path: string; content: string }>;
  }

  const priorHistoryRows = (priorHistoryLookup.data ?? []) as Array<{
    role: string;
    content: string;
    tool_calls: unknown;
  }>;

  const currentTurnId = randomUUID();
  let isRegenerateRetry = false;
  const lastMsgRow = priorHistoryRows[0];

  let pendingUserInsert: Promise<unknown> | null = null;
  if (!conversationId) {
    const nowTs = Date.now();
    for (const [k, v] of recentNewConvMap.entries()) {
      if (nowTs - v.ts > NEW_CONV_DEDUP_WINDOW_MS) {
        recentNewConvMap.delete(k);
      }
    }
    const dedupKey = parsed.data.clientRequestId
      ? `req:${auth.userId}:${parsed.data.clientRequestId}`
      : `msg:${auth.userId}:${workspaceId}:${titleSeed.slice(0, 80).toLowerCase()}`;
    const existingRecent = recentNewConvMap.get(dedupKey);
    if (existingRecent && nowTs - existingRecent.ts <= NEW_CONV_DEDUP_WINDOW_MS) {
      conversationId = existingRecent.conversationId;
    } else {
      const title = titleSeed.slice(0, 48).replace(/\s+/g, " ").trim() || "New chat";
      const { data: createdConv, error: convErr } = await auth.db
        .from("conversations")
        .insert({
          workspace_id: workspaceId,
          user_id: auth.userId,
          title,
          model_preset: effectivePreset,
        })
        .select("id")
        .single();

      if (convErr || !createdConv) {
        return NextResponse.json(
          { error: convErr?.message ?? "Failed to create conversation" },
          { status: 500 }
        );
      }
      conversationId = createdConv.id;
      recentNewConvMap.set(dedupKey, { conversationId: createdConv.id, ts: nowTs });
    }
    // Fire user-message DB insert in background so the LLM stream starts without waiting an extra HTTPS trip;
    // retain the promise so assistant inserts await it first and never invert created_at ordering.
    pendingUserInsert = Promise.resolve(
      auth.db
        .from("messages")
        .insert({
          conversation_id: conversationId,
          role: "user",
          content: storedUserContent,
        })
    ).catch(() => {});
  } else {
    if (modelPreset) {
      void auth.db
        .from("conversations")
        .update({
          model_preset: modelPreset,
          updated_at: new Date().toISOString(),
        })
        .eq("id", conversationId)
        .eq("user_id", auth.userId)
        .then(() => {}, () => {});
    }
    if (
      lastMsgRow?.role === "user" &&
      lastMsgRow.content === storedUserContent
    ) {
      isRegenerateRetry = true;
    } else {
      pendingUserInsert = Promise.resolve(
        auth.db
          .from("messages")
          .insert({
            conversation_id: conversationId,
            role: "user",
            content: storedUserContent,
          })
      ).catch(() => {});
    }
  }

  // Construct historyRows identically to post-insert DESC order without waiting on a 2nd messages query!
  const historyRows = isRegenerateRetry
    ? priorHistoryRows
    : [{ role: "user", content: storedUserContent, tool_calls: null }, ...priorHistoryRows.slice(0, 23)];

  if (conversationId) {
    recordLocalSessionMessage({
      conversationId,
      title: titleSeed.slice(0, 80),
      workspaceCwd: parsed.data.localContext?.enabled ? parsed.data.localContext.cwd : undefined,
      message: {
        role: "user",
        content: storedUserContent,
      },
    });
  }

  const suppressedSkills = getSuppressedSkillNames();
  const enabledSkills = listAllSkills(isLocalMode ? localCwd : undefined).filter(
    (s) => s.enabled && !suppressedSkills.has(s.slug) && !suppressedSkills.has(s.name)
  );
  const mcpBindingMap = new Map(mcpBindings.map((b) => [b.functionName, b]));

  const workspaceFiles = (fileRows ?? []) as Array<{ path: string; content: string }>;
  const fileMap = new Map(workspaceFiles.map((f) => [f.path, f.content]));
  const liveIds = liveCatalog.models.map((m) => m.id);
  const hasImageAttachments = attachments.some(
    (a) =>
      a.kind === "image" &&
      typeof a.dataUrl === "string" &&
      a.dataUrl.startsWith("data:image/")
  );

  const intent = classifyChatTurnIntent({
    message,
    historyRows: (historyRows ?? []) as Array<{
      role?: string | null;
      content?: string | null;
      tool_calls?: unknown;
    }>,
    canUseLocalFs,
    isPlanMode,
    hasImageAttachments,
    hasAnyAttachments: attachments.length > 0,
  });
  const {
    turnMode,
    controlCmd,
    controlDeviceAuthorized,
    isExplicitControlSession,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isVaneSearchTurn,
    autoDeepResearch,
    isDeepCoding,
    recentContextText,
  } = intent;

  // Auto-learn durable user preferences, corrections & contact aliases automatically
  const agentPrefs = readAgentPreferences();
  if (agentPrefs.autoMemoryEnabled && message.trim()) {
    const prevAssistantRow = (historyRows ?? []).find((r) => r.role === "assistant");
    const learned = extractAutoLearnedHabits(message, String(prevAssistantRow?.content || ""));
    for (const h of learned) {
      appendMemoryNote(h.note, h.scope, workspaceId || localCwd);
    }
  }

  const parsedSelection = parseModelSelection(effectivePreset);
  const isExplicitModelSelection =
    parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);

  const buildExplicitWithFailoverChain = (primaryModel: string): string[] => {
    const smartBackups = resolveModelChain("smartest", liveCatalog.models);
    const balancedBackups = resolveModelChain("balanced", liveCatalog.models);
    // Keep user's explicit model strictly first; guarantee provider-diverse backups
    // so a transient rate limit on one provider seamlessly falls back across healthy providers.
    const diverseBackups = buildDiverseFailoverBackups(
      primaryModel,
      [...smartBackups, ...balancedBackups],
      6
    );
    return [primaryModel, ...diverseBackups];
  };

  const baseModelChain =
    isExplicitModelSelection && parsedSelection.customModel
      ? buildExplicitWithFailoverChain(parsedSelection.customModel)
      : hasImageAttachments
        ? resolveVisionModelChain(effectivePreset, liveIds)
        : isDeepCoding && (effectivePreset === "balanced" || effectivePreset === "auto")
          ? resolveModelChain("smartest", liveCatalog.models)
          : resolveModelChain(effectivePreset, liveCatalog.models);

  const knownSecrets = getKnownProviderSecrets();

  const trackedRepoFilesForRouting = canUseLocalFs ? countTrackedRepoFiles(localCwd) : 0;
  const hasPriorToolsInConv = (historyRows ?? []).some((row) => {
    const tc = (row as { tool_calls?: unknown }).tool_calls;
    return Array.isArray(tc) && tc.length > 0;
  });
  const preDirectSlash = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  const hasPreDirectSkill = Boolean(
    preDirectSlash?.[1] &&
      enabledSkills.some((s) => s.slug.toLowerCase() === preDirectSlash[1].toLowerCase())
  );
  const classifiedToolProfile = classifyToolProfile({
    message,
    recentContext: recentContextText,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isPlanMode,
    isDeepCoding,
    autoDeepResearch,
    hasAttachments: attachments.length > 0,
    hasImageAttachments,
    hasDirectSkill: hasPreDirectSkill,
    hasRelevantMcp: mcpBindings.length > 0,
  });

  const earlyComplexity = classifyTurnComplexity({
    message,
    historyCount: (historyRows ?? []).length,
    toolProfile: classifiedToolProfile,
    isDeepCoding,
    isDesktopControlTurn,
    autoDeepResearch,
    hasAttachments: attachments.length > 0,
    hasDirectSkill: hasPreDirectSkill,
    repoFileCount: trackedRepoFilesForRouting,
    hasLocalWorkspace: canUseLocalFs,
    hasPriorTools: hasPriorToolsInConv,
  });

  // ALWAYS honor an explicitly selected model verbatim (never silently downgrade `-high` to `-low`).
  // Auto fast-routing applies ONLY to auto presets (`balanced` / `smartest`), never explicit picks.
  const rawModelChain =
    isDesktopControlTurn && !isExplicitModelSelection
      ? resolveDesktopFastModelChain(liveCatalog.models, baseModelChain)
      : earlyComplexity.tier === "instant" && !isExplicitModelSelection
        ? resolveInstantFastModelChain(liveCatalog.models, baseModelChain)
        : baseModelChain;

  // Strict Air-Gapped / Local-Only Privacy Mode enforcement (zero cloud leakage):
  const modelChain = agentPrefs.localOnlyPrivacyMode
    ? filterModelChainForLocalPrivacy(rawModelChain, liveCatalog.models)
    : rawModelChain;

  if (agentPrefs.localOnlyPrivacyMode && modelChain.length === 0) {
    return NextResponse.json(
      {
        error:
          "Local-Only Privacy Mode is active, but no local offline LLM engine was detected on 127.0.0.1 (Ollama :11434, LM Studio :1234, llama.cpp :8080, or Atomic Chat :1337). Start a local model engine or disable Privacy Mode in Overview -> Intelligence.",
      },
      { status: 503 }
    );
  }

  // Structural desktop-continuation flag (explicit /control-device or real desktop tool used on prior turn).
  // Never downgrade effort or blind the core brain based solely on fragile language-keyword guesses.
  const isExplicitDesktopFastTurn =
    controlCmd.invoked || intent.previousTurnUsedDesktopTools;

  const effectiveEffort: EffortLevel = isExplicitDesktopFastTurn
    ? "low"
    : requestedEffort
      ? requestedEffort
      : earlyComplexity.tier === "instant" && !isExplicitModelSelection
        ? "low"
        : isDeepCoding
          ? "high"
          : agentPrefs.defaultEffort;
  const liveCatalogById = new Map(liveCatalog.models.map((m) => [m.id, m]));
  const projectInstructions = isLocalMode
    ? loadProjectInstructions(localCwd, { excludeManagedAgentsDoc: true })
    : { files: [], promptBlock: "" };
  const tieredProjectDocs = isLocalMode
    ? buildTieredProjectDocsContext({
        cwd: localCwd,
        userMessage: message,
        toolProfile: classifiedToolProfile,
      })
    : {
        docs: [],
        staticPrefixBlock: "",
        lazyDynamicBlock: "",
        loadedLazyKinds: [],
        savedCharsEstimate: 0,
      };
  const relevantHabits =
    isLocalMode && agentPrefs.autoMemoryEnabled
      ? buildRelevantHabitsPromptBlock({
          cwd: localCwd,
          userMessage: message,
          toolProfile: classifiedToolProfile,
        })
      : { promptBlock: "", activeCount: 0, candidateCount: 0 };
  const dynamicSessionStateBlock =
    isLocalMode && conversationId ? buildDynamicSessionStateBlock(conversationId) : "";
  const workspaceMemoryScope = workspaceId || localCwd || "global";
  const autoMemoryBlock = buildAutoMemoryPromptBlock(workspaceId || localCwd);
  const bitterMemoryBlock = buildBitterMemoryPromptBlock();
  const episodicMemoryRecall =
    agentPrefs.autoMemoryEnabled && message.trim()
      ? buildEpisodicMemoryPromptBlock(message, workspaceMemoryScope)
      : { block: "", count: 0 };
  const effortAndStyleBlock = buildEffortAndStylePromptBlock(effectiveEffort, agentPrefs);
  const planModeBlock = isPlanMode
    ? buildPlanModeDirective(planTrigger ?? "manual", planLang)
    : "";

  // Unified MCP Exposure + Lazy MCP Catalog (v0.9.0):
  // Keep all user-enabled MCP servers consistently visible with zero language-regex hiding.
  // When >25 MCP tools are connected (e.g. 6 servers / 130+ tools), use Antigravity-style
  // Lazy MCP Directory + `load_mcp_tools` to save ~85% upfront schema tokens while keeping
  // every MCP tool callable on demand across both ACP XML and native JSON APIs.
  const activeMcpBindings = mcpBindings;
  const useLazyMcpCatalog =
    isLocalMode && activeMcpBindings.length > LAZY_MCP_TOOL_THRESHOLD;

  const fullAgentTools = buildAgentTools(
    isLocalMode,
    localCwd,
    enabledSkills.length > 0,
    useLazyMcpCatalog ? [] : activeMcpBindings,
    isPlanMode ? "plan" : "auto",
    agentPrefs.autoMemoryEnabled,
    useLazyMcpCatalog
  );

  const CONTROL_DEVICE_GATED_TOOLS = new Set(["control_app", "inspect_app_ui"]);
  const lastAssistantHadAskUser = (historyRows ?? []).slice(0, 2).some((row) => {
    if (row.role !== "assistant") return false;
    const rawTools = (row as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(rawTools)) return false;
    return rawTools.some(
      (t) => t && typeof t === "object" && (t as { kind?: string }).kind === "ask_user"
    );
  });
  const looksLikeQuestionAnswer =
    /^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(message) ||
    /\b(?:approved\.\s*execute|lanjut eksekusi)\b/i.test(message);
  const lockSecondInterview =
    !isDesktopControlTurn && (looksLikeQuestionAnswer || lastAssistantHadAskUser);
  const noSecondInterviewBlock = lockSecondInterview
    ? "\n<no_second_interview>\nThe user ALREADY answered your clarifying questions above. DO NOT ask another round of questions — proceed IMMEDIATELY with execution (or output a concise bullet-only plan <=220 words if in Plan Mode).\n</no_second_interview>"
    : "";

  // Pre-detect direct `/<skill>` invocation so we don't bloat the system prompt with unrelated skills
  const preSlashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  const preSlashCmd = preSlashMatch ? preSlashMatch[1].toLowerCase() : null;
  const directInvokedSkill =
    preSlashCmd &&
    preSlashCmd !== "review" &&
    preSlashCmd !== "research" &&
    preSlashCmd !== "plan" &&
    preSlashCmd !== "compact" &&
    preSlashCmd !== "control-device"
      ? matchSkillBySlashCommand(preSlashCmd, enabledSkills)
      : null;
  const slashCommandCliHintBlock = buildSlashCommandCliHintBlock(
    preSlashCmd,
    directInvokedSkill
  );
  const bitterSelfHelpBlock = buildBitterSelfHelpBlock(message);

  const isSimpleDirectTurn = !isDesktopControlTurn && isDirectSimpleCommand(message);
  const authorizedFullTools = fullAgentTools.filter((t) => {
    if (t.type !== "function") return true;
    if (!controlDeviceAuthorized && CONTROL_DEVICE_GATED_TOOLS.has(t.function.name)) {
      return false;
    }
    if ((lockSecondInterview || isSimpleDirectTurn) && t.function.name === "ask_user") {
      return false;
    }
    return true;
  });

  // Unified Static Tool Catalog + Lazy MCP (v0.7.0 / v0.11.2):
  // Never hide core or enabled MCP tools via regexes so Bitter keeps 100% autonomous initiative
  // and maximum prefix KV-cache hits, while logging real `toolProfile` & schema telemetry on every turn.
  const agentTools = buildUnifiedStaticToolCatalog(authorizedFullTools, {
    localOnlyPrivacyMode: agentPrefs.localOnlyPrivacyMode,
  });
  const toolStrategy = selectToolCatalogStrategy(modelChain[0]);
  const sentCatalogChars = measureToolCatalogChars(agentTools);
  const lazyMcpDeferredCount = useLazyMcpCatalog ? activeMcpBindings.length : 0;
  // Lazy MCP defers full MCP tool schemas (~420 chars avg per MCP tool) behind `load_mcp_tools`
  const toolSchemaCharsSaved = lazyMcpDeferredCount * 420;
  const allowedAgentToolNames = new Set([
    ...agentTools
      .filter((t): t is Extract<typeof t, { type: "function" }> => t.type === "function")
      .map((t) => t.function.name),
    // Always allow invoking any connected lazy MCP tool directly as well as via `load_mcp_tools`
    ...(useLazyMcpCatalog ? activeMcpBindings.map((b) => b.functionName) : []),
  ]);
  const repoOperationalBrief =
    agentPrefs.autoMemoryEnabled && isLocalMode
      ? buildRepoOperationalBrief(workspaceMemoryScope, { cwd: localCwd })
      : { block: "", count: 0, chars: 0 };

  const skillsPromptBlock =
    enabledSkills.length > 0 && !directInvokedSkill
      ? [
          "",
          "<available_skills>",
          "Installed skills (call read_skill(name) only when clearly needed):",
          ...enabledSkills
            .slice(0, 24)
            .map(
              (s) =>
                `- ${s.slug} (${s.name}): ${s.description.replace(/\s+/g, " ").slice(0, 100)}`
            ),
          "</available_skills>",
        ].join("\n")
      : "";

  const mcpInstructionBlocks: string[] = [];
  const seenInstructionServers = new Set<string>();
  for (const b of activeMcpBindings) {
    if (!b.serverInstructions || seenInstructionServers.has(b.server.id)) continue;
    seenInstructionServers.add(b.server.id);
    mcpInstructionBlocks.push(
      `<mcp_server_instructions server="${b.server.name}">\n${b.serverInstructions}\n</mcp_server_instructions>`
    );
  }
  const mcpPromptBlock =
    activeMcpBindings.length > 0
      ? useLazyMcpCatalog
        ? buildLazyMcpDirectoryPrompt(activeMcpBindings)
        : [
            "",
            "<connected_mcp_servers>",
            `Live MCP tools attached (${activeMcpBindings.length} mcp__* functions). Call directly when relevant.`,
            ...mcpInstructionBlocks,
            "</connected_mcp_servers>",
          ].join("\n")
      : "";

  const liveScreenContextBlock = isLocalMode ? buildLiveScreenContextPrompt() : "";
  const shouldProbeBrowserCdp =
    isExplicitDesktopFastTurn &&
    !/\b(roblox|notepad|vlc|calc|calculator|paint|explorer)\b/i.test(controlCmd.instruction);
  const liveBrowserContextBlock = shouldProbeBrowserCdp
    ? await getCompactLiveBrowserContext()
    : "";
  const desktopIntelligenceBlock =
    isExplicitDesktopFastTurn || isExplicitControlSession
      ? [
          "",
          "<bitter_computer_use>",
          "FULL AUTO-INITIATIVE COMPUTER USE ACTIVE — follow Bitter Device Observe -> Act -> Verify loop:",
          "0. SPEED & INITIATIVE FIRST: Minimize total turns! Pick the fastest, cleanest path automatically — for opening/closing apps (Discord, Chrome, Spotify, Notepad, etc.), you may use `control_app` OR Windows CLI (`run_command` with `Stop-Process`/`taskkill`/`Start-Process` — especially for tray apps like Discord that minimize instead of exiting on WM_CLOSE). If an app may already be open, call control_app(action='launch', target='<app>') once. For Chromium browser tabs via CDP (`batch`, `navigate_url`, `search_youtube`, `click_element`, `type_text`, `extract_page`, `eval_js`), act DIRECTLY without taking unnecessary screenshots unless you genuinely need visual `(x_pct, y_pct)` coordinates. For creative/productivity apps supported by Bitter CLI (GIMP, Blender, OBS Studio, LibreOffice, Inkscape, Audacity, Draw.io, Shotcut, Kdenlive, Obsidian, Calibre), prefer Layer-1 `cli-anything-<app> --json` via `run_command` before GUI pixel clicking.",
          "1. OBSERVE WHEN VISUAL: Only when interacting with visual/canvas/Direct3D/unknown UI, call `capture_screenshot(app=...)` (with 0-100% percentage grid) and/or `control_app(action='mouse_position')` / `inspect_app_ui`. For all visual mouse clicks/moves/drags, ALWAYS use `x_pct` and `y_pct` (0-100%) read from the screenshot grid — NEVER pass raw pixels from downscaled screenshots.",
          "2. STAY IN TARGET APP (NO BROWSER DETOUR): If the target desktop/Direct3D/game app (e.g., RobloxPlayerBeta, Notepad, VLC, Discord) is already open, interact DIRECTLY inside that app via `capture_screenshot(app=...)` + `mouse_click(app=..., x_pct=..., y_pct=...)` — NEVER detour into Brave or call `extract_page` unless the user asked for the browser.",
          "3. ACT ATOMICALLY: Prefer `mouse_sequence` when chaining click -> wait -> type -> press_key (e.g. clicking a search box, waiting 150ms, typing a game title with `press_enter=true` in ONE single call!). Use CDP (`batch`, `click_element`, `type_text`, `eval_js`) only for Chromium tabs.",
          "4. EXECUTION-UNTIL-DONE: NEVER stop early to write a manual step-by-step tutorial or list of coordinates for the user when target `(x_pct, y_pct)` is visible. Immediately execute the clicks, typing, scrolling, and Play/Join action until the task is genuinely complete. Skip final `capture_screenshot` if tool results already confirmed success and the user did not request a screenshot.",
          "5. VERIFY STATE: Every mouse action returns `cursor`, `activeWindow`, and `elapsedMs`. If one target doesn't launch gameplay, click a clear game thumbnail card or center Play CTA rather than repeating identical clicks.",
          "6. SAFETY & LANGUAGE LOCK: UAC/OS security dialogs (`consent`, `Windows Security`, `regedit`, `diskpart`) are hard-blocked. If `abortedByKillSwitch` returns true, STOP immediately. ALWAYS reply and write any `ask_user` question in the exact language of the user's message (Indonesian if the user wrote Indonesian).",
          "</bitter_computer_use>",
          ...(isExplicitDesktopFastTurn
            ? [
                "<desktop_intelligence_rules>",
                "- Live browser/screen state ALWAYS overrides stale chat history. Never refuse or re-ask based on an old 'not found' reply from earlier in the conversation — execute or inspect live now.",
                "- NEVER claim an action succeeded ('Selesai', 'terkirim', 'dibuka', 'diputar') unless a tool call in THIS turn actually returned ok: true.",
                "- For multi-message WhatsApp requests (e.g. 'Test_1 sampai Test_5'), pass messages: ['Test_1', ...] in ONE single control_app(action='whatsapp_send') call.",
                "- Only call ask_user for WhatsApp contact disambiguation when whatsapp_send actually returns ambiguousContacts with 2+ distinct contacts.",
                "- To scrape or read data, prices, tables, emails, articles, search results, or forms from ANY open browser tab, call control_app(action='extract_page', tab_match=..., extract_mode='auto') in 1 single call.",
                "</desktop_intelligence_rules>",
              ]
            : []),
        ].join("\n")
      : "";
  const workspaceStackInfo = canUseLocalFs ? inspectWorkspaceStack(localCwd) : null;
  const workspaceStackBlock = workspaceStackInfo?.promptBlock ?? "";
  const stackHintSummary = workspaceStackInfo
    ? [...workspaceStackInfo.frameworks, ...workspaceStackInfo.languages].slice(0, 5).join(", ")
    : "";
  const promptMasterBrief = buildPromptMasterBrief({
    message,
    recentContext: recentContextText,
    workspaceCwd: canUseLocalFs ? localCwd : undefined,
    stackHint: stackHintSummary || undefined,
    isDesktopControlTurn: isExplicitDesktopFastTurn,
    isPlanMode,
  });
  const promptMasterBlock = promptMasterBrief?.promptBlock ?? "";
  const deepCodingContextBlock = isDeepCoding
    ? buildDeepCodingContextBlock(canUseLocalFs ? localCwd : null, message, {
        skipHeavyRepoMap: earlyComplexity.skipHeavyRepoMap,
        stackPrecomputed: workspaceStackInfo,
      })
    : "";
  const desktopBitterCliSkill =
    !directInvokedSkill &&
    isActiveDesktopContext &&
    /\b(bitter-cli|bitter cli|cli-anything|cli-hub|cli hub|gimp|blender|obs studio|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|voidtools|everything search|rekam layar|screen record|edit gambar|edit foto|edit video|edit audio|convert pdf|konversi pdf|3d model|transcribe audio|transkrip audio)\b/i.test(
      message
    )
      ? enabledSkills.find((s) => s.slug.toLowerCase() === "bitter-cli") ?? null
      : null;
  const rawAutoSkills =
    !directInvokedSkill &&
    !isDesktopControlTurn &&
    !isExplicitControlSession &&
    message.trim()
      ? matchAutoTriggeredSkills(message, enabledSkills, 2, recentContextText, { turnMode })
      : desktopBitterCliSkill
        ? [desktopBitterCliSkill]
        : [];
  // Step back Bitter Concise brevity during Auto Deep Research so reports are thorough & cited
  const autoTriggeredSkills = autoDeepResearch
    ? rawAutoSkills.filter(
        (s) => s.slug.toLowerCase() !== "bitter-concise" && s.slug.toLowerCase() !== "caveman"
      )
    : rawAutoSkills;
  const autoSkillsBlock =
    autoTriggeredSkills.length > 0
      ? [
          "",
          ...autoTriggeredSkills.map(
            (s) =>
              `<auto_triggered_skill name="${s.name}" slug="${s.slug}">\n${s.content.slice(0, 3_800)}\n</auto_triggered_skill>`
          ),
        ].join("\n")
      : "";

  // Unified Single-Brain System Prompt (v0.7.0):
  // Always use Bitter AI's unified core brain in local mode — never swap it out for a blind
  // desktop-only prompt that hides coding, UI references, skills, or memory.
  const systemPrompt = (
    isLocalMode
      ? buildHighIqLocalSystemPrompt({
          localCwd,
          controlDeviceAuthorized,
          hasEnabledSkills: enabledSkills.length > 0,
          autoSubagentsEnabled: agentPrefs.autoSubagentsEnabled,
        })
      : [
          "You are Bitter AI, a focused, pragmatic coding & web-research agent with VISION, LIVE INTERNET, SKILLS, and MCP access.",
          "Keep answers concise and actionable. Respond in the user's language.",
          "Available tools (all execute IMMEDIATELY and AUTOMATICALLY with zero confirmation needed): update_plan, web_search (live internet search), scrape_url (scrape any public webpage/API), list_files, read_file, write_file, run_command, plus any enabled skills and MCP server tools.",
          "NEVER claim you cannot access the internet or see attached images — use web_search/scrape_url for web info and inspect attached images directly.",
          "For multi-step tasks (3-8 steps), commit the full list upfront with update_plan using short, specific user-friendly titles matching the user's language (skip for 1-2 step tasks or Q&A), and update statuses as you progress.",
          `Current workspace files (${workspaceFiles.length}): ${workspaceFiles.map((f) => f.path).join(", ") || "(empty)"}`,
        ].join("\n")
  ) +
    promptMasterBlock +
    skillsPromptBlock +
    autoSkillsBlock +
    mcpPromptBlock +
    workspaceStackBlock +
    deepCodingContextBlock +
    liveScreenContextBlock +
    liveBrowserContextBlock +
    desktopIntelligenceBlock +
    projectInstructions.promptBlock +
    tieredProjectDocs.staticPrefixBlock +
    autoMemoryBlock +
    (bitterMemoryBlock ? `\n\n${bitterMemoryBlock}` : "") +
    (episodicMemoryRecall.block ? `\n\n${episodicMemoryRecall.block}` : "") +
    (repoOperationalBrief.block ? `\n\n${repoOperationalBrief.block}` : "") +
    effortAndStyleBlock +
    bitterSelfHelpBlock +
    slashCommandCliHintBlock +
    planModeBlock +
    noSecondInterviewBlock;

  const filteredHistory = [...(historyRows ?? [])]
    .reverse()
    .filter((r) => r.role === "user" || r.role === "assistant")
    .filter((r) => {
      if (r.role === "assistant") {
        const lower = r.content.toLowerCase();
        // Strip legacy cloud-refusal, obsolete confirmation-waiting, or stale read-only /plan refusals so the model doesn't mimic them
        if (
          lower.includes("menunggu konfirmasi anda") ||
          lower.includes("menunggu anda klik run") ||
          lower.includes("klik tombol konfirmasi") ||
          lower.includes("mode /plan (read-only)") ||
          lower.includes("tidak tersedia selama mode /plan") ||
          lower.includes("nonaktifkan toggle plan mode") ||
          lower.includes("anda mengirim `/plan`") ||
          lower.includes("anda mengirim /plan") ||
          lower.includes("menyertakan `/plan`") ||
          lower.includes("menyertakan /plan") ||
          lower.includes("plan mode is active (read-only)") ||
          (lower.includes("/control-device") &&
            (lower.includes("terkunci") ||
              lower.includes("strictly locked") ||
              lower.includes("belum aktif")))
        ) {
          return false;
        }
        if (
          isLocalMode &&
          (lower.includes("workspace cloud") ||
            lower.includes("cloud workspace") ||
            lower.includes("berjalan di cloud"))
        ) {
          return false;
        }
      }
      return Boolean(r.content?.trim());
    })
    .map((r) => ({
      role: r.role as "user" | "assistant",
      content:
        r.role === "assistant"
          ? sanitizeHistoryAssistantText(r.content)
          : r.content,
    }))
    .filter((r) => {
      if (!r.content?.trim()) return false;
      if (r.role === "assistant" && detectMonologueLoop(r.content).isLoop) {
        return false;
      }
      return true;
    });

  const lastHistoryAssistant = [...filteredHistory]
    .reverse()
    .find((m) => m.role === "assistant");
  const resumeCheckpointBlock =
    lastHistoryAssistant &&
    shouldInjectResumeCheckpoint(message, lastHistoryAssistant.content)
      ? [
          "",
          "<resume_checkpoint>",
          "The previous assistant turn was interrupted mid-execution and partial progress was saved in the conversation history above.",
          "Resume seamlessly from the first incomplete step (check the 'Resume checkpoint' / completed file actions above and verify disk state only where needed). Do NOT repeat already-completed steps or re-create files that were already written unless fixing an error.",
          "</resume_checkpoint>",
        ].join("\n")
      : "";

  const stabilizedSystemPrompt = stabilizeSystemPromptForPrefixCache(
    systemPrompt + resumeCheckpointBlock
  ).prompt;

  const chatMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: stabilizedSystemPrompt },
    ...filteredHistory,
  ];
  let isManualCompactTurn = false;
  let manualCompactRestPrompt = "";

  // Resolve `/review`, `/plan`, `/<skill-slug>`, `@file/@folder` mentions, and file/image attachments on the current user turn
  if (chatMessages.length > 1) {
    let effectiveUserText = message;
    const extraContextBlocks: string[] = [];

    // 1. Slash command & direct `/<skill>` invocation
    const slashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
    if (slashMatch) {
      const cmdName = slashMatch[1].toLowerCase();
      const restPrompt = (slashMatch[2] || "").trim();

      if (cmdName === "compact") {
        isManualCompactTurn = true;
        manualCompactRestPrompt = restPrompt;
        effectiveUserText =
          restPrompt ||
          "Context compacted cleanly. Acknowledge the compacted session state concisely and confirm the next step.";
      } else if (cmdName === "review") {
        effectiveUserText = restPrompt
          ? `Perform a thorough code review (${restPrompt}). Check git status / git diff in the active workspace, inspect modified files, and report bugs, edge cases, security issues, and concrete improvements.`
          : "Perform a thorough code review of recent changes in this workspace. Run git status and git diff (or inspect key project files), identify bugs, type/security issues, and suggest concrete fixes.";
      } else if (cmdName === "research") {
        effectiveUserText =
          restPrompt || "Run a comprehensive deep research report on the current topic.";
      } else if (cmdName === "control-device") {
        effectiveUserText =
          restPrompt ||
          "Computer Use session authorized via /control-device. Inspect active screen/cursor telemetry and report readiness or ask what Windows action to perform.";
      } else {
        const invokedSkill = directInvokedSkill;
        if (invokedSkill) {
          const isStubReadme = isReadmeInstallStubSkill(invokedSkill);
          const stubNotice = isStubReadme
            ? `[NOTE: The installed file for "/${invokedSkill.slug}" is a repository README/CLI install guide rather than an active design/workflow skill. Do NOT get stuck running \`npx ... install\` unless the user explicitly asked to install that CLI package — directly build the requested workspace files with high-craft non-generic UI and verify via \`preview_web\`.]\n\n`
            : "";
          extraContextBlocks.push(
            `<invoked_skill name="${invokedSkill.name}" slug="${invokedSkill.slug}">\n${stubNotice}${invokedSkill.content.slice(0, 14_000)}\n</invoked_skill>`
          );
          effectiveUserText =
            restPrompt ||
            `Apply the "${invokedSkill.name}" skill instructions to help with this workspace.`;
        }
      }
    }

    // 2. Auto-resolve `@file` and `@folder/` mentions (preceded by start-of-line or whitespace, ignoring emails)
    const mentionMatches = [
      ...message.matchAll(/(?:^|\s)@([a-zA-Z0-9_./\\-]+)(?=\s|$|[.,;:!?])/g),
    ];
    const seenMentions = new Set<string>();
    for (const m of mentionMatches) {
      if (seenMentions.size >= 6) break;
      const rawRef = m[1].trim().replace(/^[/\\]+/, "");
      if (!rawRef || seenMentions.has(rawRef.toLowerCase())) continue;
      seenMentions.add(rawRef.toLowerCase());

      if (canUseLocalFs) {
        if (rawRef.endsWith("/") || rawRef.endsWith("\\")) {
          const dirListed = listLocalEntries(rawRef, localCwd);
          if (!dirListed.error && dirListed.entries.length > 0) {
            const formatted = dirListed.entries.slice(0, 80).join("\n");
            extraContextBlocks.push(
              `<mentioned_folder path="${rawRef}">\n${formatted}\n</mentioned_folder>`
            );
          }
        } else {
          const readRes = readLocalFile(rawRef, localCwd);
          if (!readRes.error && typeof readRes.content === "string") {
            extraContextBlocks.push(
              `<mentioned_file path="${rawRef}">\n${readRes.content.slice(0, 60_000)}\n</mentioned_file>`
            );
          } else {
            // Maybe user wrote `@src` without trailing slash for a folder
            const dirTry = listLocalEntries(rawRef, localCwd);
            if (!dirTry.error && dirTry.entries.length > 0) {
              const formatted = dirTry.entries.slice(0, 80).join("\n");
              extraContextBlocks.push(
                `<mentioned_folder path="${rawRef}">\n${formatted}\n</mentioned_folder>`
              );
            }
          }
        }
      } else if (fileMap.has(rawRef)) {
        extraContextBlocks.push(
          `<mentioned_file path="${rawRef}">\n${(fileMap.get(rawRef) || "").slice(0, 60_000)}\n</mentioned_file>`
        );
      }
    }

    // 3. Attached files, videos & images
    const isDirectPdfToPptxRequest = /\b(ppt|pptx|powerpoint|slide|presentasi)\b/i.test(message);
    const videoKeyframeDataUrls: string[] = [];
    const fileContextBlocks = attachments
      .filter((a) => a.kind === "file")
      .map((a) => {
        let extractedText = a.textContent;
        let savedPath = "";
        if (a.dataUrl && a.dataUrl.includes(",")) {
          try {
            const b64 = a.dataUrl.slice(a.dataUrl.indexOf(",") + 1);
            const buf = Buffer.from(b64, "base64");
            if (canUseLocalFs && buf.length > 0) {
              savedPath = saveAttachmentToLocalCache(a.name, buf);
            }
            if (isVideoFileName(a.name, a.mimeType) && savedPath) {
              const vRes = extractVideoKeyframes(savedPath, { maxFrames: 6 });
              if (vRes.ok && vRes.frames.length > 0) {
                for (const fr of vRes.frames) {
                  videoKeyframeDataUrls.push(fr.dataUrl);
                }
                const tsList = vRes.frames
                  .map((f) => `#${f.index}@${f.timestampLabel}`)
                  .join(", ");
                extractedText = `Video metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. ${vRes.frames.length} chronological keyframes are attached visually below (${tsList}). Analyze motion progression, UI states, and content across frames.`;
              }
            } else if (
              !extractedText &&
              isDirectPdfToPptxRequest &&
              /\.pdf$/i.test(a.name) &&
              savedPath
            ) {
              // Skip slow pre-stream OCR when user directly asks for PDF -> PPTX:
              // `convert_pdf_to_editable_pptx` runs full-box OCR + inpainting once inside the stream.
              extractedText = `(PDF saved locally at "${savedPath}" — call convert_pdf_to_editable_pptx directly to convert with original visuals preserved and 100% editable text boxes.)`;
            } else if (!extractedText) {
              const docText = extractDocumentFromBuffer(a.name, buf);
              if (docText) {
                extractedText =
                  docText.length > 120_000
                    ? docText.slice(0, 120_000) + "\n... (truncated)"
                    : docText;
              }
            }
          } catch {
            // Keep metadata fallback
          }
        }
        const pathAttr = savedPath ? ` saved_path="${savedPath}"` : "";
        return extractedText
          ? `<attached_file name="${a.name}" mime="${a.mimeType}"${pathAttr}>\n${extractedText}\n</attached_file>`
          : `<attached_file name="${a.name}" mime="${a.mimeType}" size="${a.size}"${pathAttr}>(binary file attached without extractable text)</attached_file>`;
      });

    const imageAttachments = attachments.filter(
      (a) =>
        a.kind === "image" &&
        typeof a.dataUrl === "string" &&
        a.dataUrl.startsWith("data:image/")
    );
    const allVisualDataUrls = [
      ...imageAttachments.map((img) => img.dataUrl!),
      ...videoKeyframeDataUrls,
    ];

    // Dynamic per-turn context (lazy DESIGN/ARCHITECTURE sections, scope-filtered global HABITS,
    // and rolling SESSION.md) placed right before the current user turn to keep the static prefix KV-cache hot.
    const dynamicContextParts = [
      tieredProjectDocs.lazyDynamicBlock.trim(),
      relevantHabits.promptBlock.trim(),
      dynamicSessionStateBlock.trim(),
    ].filter(Boolean);
    if (dynamicContextParts.length > 0) {
      const insertAt = Math.max(0, chatMessages.length - 1);
      chatMessages.splice(insertAt, 0, {
        role: "system",
        content: dynamicContextParts.join("\n\n"),
      });
    }

    if (fromQueue) {
      const insertAt = Math.max(0, chatMessages.length - 1);
      chatMessages.splice(insertAt, 0, {
        role: "system",
        content: `<queued_prompt_context>\n${QUEUED_PROMPT_INTERNAL_NOTE}\n</queued_prompt_context>`,
      });
    }

    if (
      attachments.length > 0 ||
      extraContextBlocks.length > 0 ||
      effectiveUserText !== message
    ) {
      const baseText = [
        effectiveUserText ||
          (allVisualDataUrls.length > 0
            ? "Describe and analyze the attached image(s)/video keyframes in detail."
            : "Read and analyze the attached file(s)."),
        ...extraContextBlocks,
        ...fileContextBlocks,
      ].join("\n\n");

      const lastIdx = chatMessages.length - 1;
      if (chatMessages[lastIdx]?.role === "user") {
        if (allVisualDataUrls.length > 0) {
          const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
            { type: "text", text: baseText },
            ...allVisualDataUrls.slice(0, 10).map((url) => ({
              type: "image_url" as const,
              image_url: { url },
            })),
          ];
          chatMessages[lastIdx] = { role: "user", content: parts };
        } else {
          chatMessages[lastIdx] = { role: "user", content: baseText };
        }
      }
    }
  }

  const encoder = new TextEncoder();
  const activeConversationId = conversationId;
  const activeWorkspaceId: string = workspaceId ?? "";

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (request.signal.aborted) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          // Ignore enqueue when client already disconnected/aborted
        }
      };

      const collectedToolItems: AgentToolItem[] = [];
      const emittedLiveUpdateSigs = new Set<string>();
      let emittedLiveUpdateCount = 0;
      const emitLiveUpdate = (rawText: string) => {
        if (agentPrefs.personalization.liveUpdate === "off") return;
        if (emittedLiveUpdateCount >= 6) return;
        const clean = extractCleanLiveUpdateText(rawText);
        if (!clean) return;
        const sig = clean.toLowerCase().replace(/\s+/g, " ").slice(0, 140);
        if (emittedLiveUpdateSigs.has(sig)) return;
        emittedLiveUpdateSigs.add(sig);
        const phase: "lead" | "progress" = emittedLiveUpdateCount === 0 ? "lead" : "progress";
        emittedLiveUpdateCount += 1;
        const liveItem: LiveUpdateItem = {
          id: `live_${randomUUID().slice(0, 8)}`,
          kind: "live_update",
          text: clean,
          phase,
          createdAt: new Date().toISOString(),
        };
        collectedToolItems.push(liveItem);
        send("live_update", liveItem);
      };
      let assistantText = "";
      let modelUsed = modelChain[0] ?? "auto";
      let fallbackFrom: string | null = null;
      const traceRecorder = new TurnTraceRecorder({
        turnId: randomUUID(),
        conversationId: activeConversationId || "",
        workspaceScope: workspaceMemoryScope,
        turnMode,
        userPrompt: message,
        modelPrimary: modelChain[0] ?? "auto",
      });
      traceRecorder.memoriesRecalled = episodicMemoryRecall.count;
      traceRecorder.toolProfile = classifiedToolProfile;
      traceRecorder.toolStrategy = toolStrategy;
      traceRecorder.toolCount = agentTools.length;
      traceRecorder.prunedFromCount = agentTools.length + lazyMcpDeferredCount;
      traceRecorder.lazyMcpCount = lazyMcpDeferredCount;
      traceRecorder.toolSchemaChars = sentCatalogChars;
      traceRecorder.toolSchemaCharsSaved = toolSchemaCharsSaved;
      if (autoTriggeredSkills.length > 0) {
        traceRecorder.addSkills(autoTriggeredSkills.map((s) => s.slug || s.name));
      }

      const buildNormalizedToolSummary = () =>
        collectedToolItems.map((item) => {
          const rec = item as unknown as Record<string, unknown>;
          return {
            kind: typeof rec.kind === "string" ? rec.kind : undefined,
            name: typeof rec.name === "string" ? rec.name : undefined,
            path: typeof rec.path === "string" ? rec.path : undefined,
            command: typeof rec.command === "string" ? rec.command : undefined,
            status: typeof rec.status === "string" ? rec.status : undefined,
          };
        });

      const turnStartedAtIso = new Date().toISOString();
      let activePlanSnapshotForInterrupt: PlanStep[] = [];
      const persistPartialOnInterrupt = async (interruptReason: string) => {
        const normalizedTools = buildNormalizedToolSummary();
        const planForCheckpoint = activePlanSnapshotForInterrupt;
        if (
          !hasSubstantiveProgress(assistantText, normalizedTools) &&
          !planForCheckpoint.some((s) => s.status === "done")
        ) {
          return null;
        }
        // When user explicitly stopped/interrupted a turn that produced NO visible answer and NO file edits
        // (only read-only shell/list lookups), skip saving noisy raw `- run_command (executed)` logs.
        const hasRealMutationItem = collectedToolItems.some(
          (item) => item.kind === "write_file" && item.status === "applied"
        );
        if (
          interruptReason === "Stopped by user." &&
          !assistantText.trim() &&
          !hasRealMutationItem
        ) {
          return null;
        }
        // If the user already sent a newer message in this conversation after this turn started,
        // do NOT insert a stale partial reply out of order beneath their new message.
        if (activeConversationId) {
          try {
            const { data: latestRow } = await auth.db
              .from("messages")
              .select("role, created_at, content")
              .eq("conversation_id", activeConversationId)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            if (
              latestRow?.role === "user" &&
              latestRow.content !== storedUserContent &&
              latestRow.created_at &&
              Date.parse(latestRow.created_at) >= Date.parse(turnStartedAtIso) - 1000
            ) {
              return null;
            }
          } catch {
            // Non-fatal check
          }
        }
        const partialContent = buildPartialAssistantContent(
          assistantText,
          normalizedTools,
          interruptReason,
          planForCheckpoint
        );
        if (!partialContent) return null;
        // Demote any stuck `in_progress` plan step to `pending` before saving interrupted turn
        const sanitizedToolItems = collectedToolItems.map((item) =>
          item.kind === "plan"
            ? {
                ...item,
                steps: item.steps.map((s) =>
                  s.status === "in_progress" ? { ...s, status: "pending" as const } : s
                ),
              }
            : item
        );
        const insertAssistantMessageResilient = async (
          contentText: string,
          rawTools: AgentToolItem[],
          usedModel: string | null
        ) => {
          const attempts: Array<AgentToolItem[] | null> =
            rawTools.length > 0
              ? [
                  compactToolItemsForDb(rawTools, { maxTotalChars: 420_000 }),
                  compactToolItemsForDb(rawTools, { maxTotalChars: 120_000, ultraSlim: true }),
                  null,
                ]
              : [null];

          if (pendingUserInsert) {
            await pendingUserInsert;
            pendingUserInsert = null;
          }

          for (const candidateTools of attempts) {
            const { data, error } = await auth.db
              .from("messages")
              .insert({
                conversation_id: activeConversationId,
                role: "assistant",
                content: contentText,
                tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
                model_used: usedModel,
              })
              .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
              .single();
            if (!error && data) {
              return data;
            }
          }
          return null;
        };

        try {
          const savedPartial = await insertAssistantMessageResilient(
            partialContent,
            sanitizedToolItems,
            modelUsed || null
          );

          await auth.db
            .from("conversations")
            .update({ updated_at: new Date().toISOString() })
            .eq("id", activeConversationId);

          if (activeConversationId) {
            recordLocalSessionMessage({
              conversationId: activeConversationId,
              workspaceCwd: canUseLocalFs ? localCwd : undefined,
              message: {
                id: savedPartial?.id,
                role: "assistant",
                content: partialContent,
                modelUsed: modelUsed || null,
                toolCalls: sanitizedToolItems,
                createdAt: savedPartial?.created_at,
              },
            });
          }

          return savedPartial ?? null;
        } catch {
          return null;
        }
      };

      send("meta", {
        conversationId: activeConversationId,
        workspaceId,
        preset: effectivePreset,
        model: modelUsed,
      });

      try {
        let currentLocalCwd = localCwd;

        // Committed Antigravity-style live step-checklist tracker:
        // Strictly populated ONLY by explicit `update_plan` calls (or fixed-phase research pipelines).
        // Never auto-appends reactive per-tool steps, "Drafting response", or status noise.
        let currentPlanSteps: PlanStep[] = [];

        const syncPlanToClient = (persist = false, allowEmpty = false) => {
          if (currentPlanSteps.length === 0 && !allowEmpty) return;
          const snapshot = currentPlanSteps.map((s) => ({ ...s }));
          activePlanSnapshotForInterrupt = snapshot;
          send("plan", { steps: snapshot });
          if (persist) {
            const existingIdx = collectedToolItems.findIndex((i) => i.kind === "plan");
            if (snapshot.length === 0) {
              if (existingIdx >= 0) {
                collectedToolItems.splice(existingIdx, 1);
              }
              return;
            }
            const planItem: PlanChecklistItem = {
              id: existingIdx >= 0 ? collectedToolItems[existingIdx].id : `plan_auto_${randomUUID().slice(0, 8)}`,
              kind: "plan",
              steps: snapshot,
            };
            if (existingIdx >= 0) {
              collectedToolItems[existingIdx] = planItem;
            } else {
              collectedToolItems.unshift(planItem);
            }
          }
        };

        const usedSkillsMap = new Map<string, SkillUsedEntry>();
        const syncSkillsUsed = () => {
          if (usedSkillsMap.size === 0) return;
          const skillsList = Array.from(usedSkillsMap.values());
          const existingIdx = collectedToolItems.findIndex((i) => i.kind === "skills_used");
          const item: SkillsUsedItem = {
            id:
              existingIdx >= 0
                ? collectedToolItems[existingIdx].id
                : `skills_${randomUUID().slice(0, 8)}`,
            kind: "skills_used",
            skills: skillsList,
          };
          if (existingIdx >= 0) {
            collectedToolItems[existingIdx] = item;
          } else {
            collectedToolItems.push(item);
          }
          send("skills_used", item);
        };

        if (directInvokedSkill) {
          usedSkillsMap.set(directInvokedSkill.slug, {
            slug: directInvokedSkill.slug,
            name: directInvokedSkill.name,
            mode: "manual",
            sourceLabel: directInvokedSkill.sourceLabel,
          });
        }

        for (const autoSkill of autoTriggeredSkills) {
          usedSkillsMap.set(autoSkill.slug, {
            slug: autoSkill.slug,
            name: autoSkill.name,
            mode: "auto",
            sourceLabel: autoSkill.sourceLabel,
          });
          send("tool_call", {
            name: "read_skill",
            path: `Auto: ${autoSkill.name}`,
          });
        }
        syncSkillsUsed();

        // Zero-LLM Direct Fast-Path: execute crystal-clear instant desktop/browser commands in <1-2s!
        // If anything isn't verified or fails, seamlessly fall through to the Fast-Model LLM agent.
        if (
          controlDeviceAuthorized &&
          isDesktopControlTurn &&
          readMonitorSettings().allowAppControl !== false
        ) {
          const fastRes = await tryDirectDesktopFastPath(
            controlCmd.instruction || message
          );
          if (fastRes.matched && fastRes.reply) {
            modelUsed = "instant-fast-path";
            send("meta", {
              conversationId: activeConversationId,
              model: modelUsed,
            });

            // Auto-pop QuestionDock when 2+ WhatsApp contacts closely match!
            if (fastRes.ambiguousContacts && fastRes.ambiguousContacts.length >= 2) {
              const msgToSend = (fastRes.pendingMessageText || "").replace(/"/g, "'");
              const disambigItem: UserQuestionItem = {
                id: `ask_wa_${randomUUID().slice(0, 8)}`,
                kind: "ask_user",
                status: "pending",
                questions: [
                  {
                    question: `Pilih kontak WhatsApp untuk mengirim "${msgToSend}":`,
                    options: [
                      ...fastRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
                        idx === 0
                          ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                          : `Kirim "${msgToSend}" ke ${name}`
                      ),
                      "Batal — jangan kirim",
                    ],
                    isMultiSelect: false,
                  },
                ],
              };
              collectedToolItems.push(disambigItem);
              send("ask_user", disambigItem);
            }

            assistantText = fastRes.reply;
            send("delta", { text: assistantText });

            if (pendingUserInsert) {
              await pendingUserInsert;
              pendingUserInsert = null;
            }

            const { data: savedFastMsg } = await auth.db
              .from("messages")
              .insert({
                conversation_id: activeConversationId,
                role: "assistant",
                content: assistantText,
                tool_calls: collectedToolItems.length > 0 ? collectedToolItems : null,
                model_used: modelUsed,
              })
              .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
              .single();

            await auth.db
              .from("conversations")
              .update({ updated_at: new Date().toISOString() })
              .eq("id", activeConversationId);

            const fastOutcome = evaluateTurnOutcome({
              awaitingApproval: Boolean(
                fastRes.ambiguousContacts && fastRes.ambiguousContacts.length >= 2
              ),
            });
            if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
              try {
                setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sent");
              } catch {
                // Non-fatal queue status sync
              }
            }
            send("done", {
              conversationId: activeConversationId,
              modelUsed,
              fallbackFrom: null,
              message: savedFastMsg,
              turnOutcome: fastOutcome,
            });
            return;
          }
        }

        const strategyTracker = new AdaptiveStrategyTracker();
        const toolsUsed: string[] = [];
        let hadDeepResearch = false;
        let hadFileEdits = false;
        let hadVerification = false;
        let autoVerifyTriggered = false;
        let autoCriticTriggered = false;
        let consecutivePostEditTestFailures = 0;
        let unrecoveredLoopBreaker = false;
        let unrecoveredStuckDetector = false;
        let unrecoveredTestStuckDetector = false;
        let lastVerificationFailed = false;
        let tournamentEscalationSuggested = false;
        let explorationCallsBeforeEdit = 0;
        let actionPacingStage: 0 | 1 | 2 = 0;
        let hadDesktopControl = false;
        let hadMouseOrTypeAction = false;
        let computerUseTutorialNudged = false;
        let lastDesktopAction: string | undefined;
        let hadActionToolCall = false;
        let noToolGuardTriggered = false;
        const maxTotalWebCallsForTurn = autoDeepResearch ? 28 : 12;
        const loopBreaker = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, maxTotalWebCallsForTurn, 6);
        let webPacingNudged = false;
        let lastSemanticCompactStep = -99;
        const stuckDetector = new SemanticStuckDetector();
        const computerUseGuard = new ComputerUseActionGuard();
        const fileTimeTracker = new FileTimeTracker();
        const turnCheckpointId = fromQueue
          ? `cp_q_${Date.now()}_${randomUUID().slice(0, 6)}`
          : `cp_${Date.now()}_${randomUUID().slice(0, 6)}`;
        if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
          try {
            setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sending");
          } catch {
            // Non-fatal queue status sync
          }
        }
        if (fromQueue && canUseLocalFs) {
          try {
            await ensureTurnCheckpoint({
              checkpointId: turnCheckpointId,
              cwd: currentLocalCwd,
              label: `Queued prompt: ${(message || "attachment").slice(0, 64)}`,
            });
          } catch {
            // Non-fatal checkpoint pre-allocation
          }
        }
        let groundingCheckTriggered = false;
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
        if (autoDeepResearch && !agentPrefs.localOnlyPrivacyMode && !request.signal.aborted) {
          const researchSteps = isVaneSearchTurn
            ? [
                "Plan search queries & sources",
                "Search & rank web sources",
                "Synthesize cited answer",
              ]
            : [
                "Plan research sub-queries",
                "Search & rank primary sources",
                "Run follow-up deep scrape",
                "Synthesize cited report",
              ];
          const setResearchPhase = (activeIdx: number) => {
            currentPlanSteps = researchSteps.map((title, idx) => ({
              title,
              status:
                idx < activeIdx
                  ? ("done" as const)
                  : idx === activeIdx
                    ? ("in_progress" as const)
                    : ("pending" as const),
            }));
            syncPlanToClient(true);
          };
          setResearchPhase(0);
          send("tool_call", {
            name: "deep_research",
            path: message.replace(/^\/(?:research|search)\s+/i, "").slice(0, 64),
          });
          const dr = await runDeepResearch(message, {
            mode: isVaneSearchTurn ? undefined : "quality",
            localCwd: canUseLocalFs ? currentLocalCwd : undefined,
            onProgress: (prog) => {
              if (prog.stage === "round1") {
                setResearchPhase(1);
              } else if (prog.stage === "round2" && !isVaneSearchTurn) {
                setResearchPhase(2);
              }
            },
          });
          if (dr.ok && dr.sources.length > 0) {
            hadDeepResearch = true;
            toolsUsed.push("deep_research");
            const researchItem: ResearchSourcesItem = {
              id: `research_${randomUUID().slice(0, 8)}`,
              kind: "research_sources",
              topic: dr.topic,
              queriesRun: dr.queriesRun,
              sources: dr.sources,
              durationMs: dr.durationMs,
              depth: dr.depth,
              localDocsCount: dr.localDocsCount,
              mode: dr.mode,
              focusSources: dr.focusSources,
              followUpQuestions: dr.followUpQuestions,
            };
            collectedToolItems.push(researchItem);
            send("research_sources", researchItem);
            setResearchPhase(researchSteps.length - 1);
            chatMessages.push({
              role: "system",
              content: [
                "<auto_deep_research_evidence>",
                `Bitter Vane Search (${dr.mode.toUpperCase()} · sources: ${dr.focusSources.join(", ")} · Depth ${dr.depth}) ALREADY gathered ${dr.sources.length} ranked sources (${dr.localDocsCount} local) across ${dr.queriesRun.length} queries in ${(dr.durationMs / 1000).toFixed(1)}s.`,
                dr.mode === "speed"
                  ? "Give a crisp, well-structured, factual answer in the user's language with clickable single-bracket inline citations like `[domain](URL)` right at the end of claims (never double-bracket `[[1]]`)."
                  : "Act as the Publisher and write a comprehensive, deeply structured, publication-grade cited answer in the user's language:",
                ...(dr.mode === "speed"
                  ? []
                  : [
                      "- Start with an **Executive Summary** (3-4 high-signal bullets with concrete takeaways).",
                      "- Organize into clear thematic sections with concrete numbers, dates, benchmarks, and a Markdown **Comparison / Summary Table** when comparing options.",
                      "- Cite EVERY factual claim inline using clean single-bracket Markdown links like `[domain](URL)` (never double-bracket `[[1]]`) so Bitter AI renders them as compact U9 domain pills.",
                      "- End with **Key Risks / Tradeoffs**, a concrete **Recommendation**, and a concise **References** list.",
                    ]),
                "- If any provided source is off-topic or misses the exact entity the user asked for, proactively run a targeted `web_search` instead of relying on mismatched sources.",
                "",
                dr.evidenceBlock,
                "</auto_deep_research_evidence>",
              ].join("\n"),
            });
          } else {
            // Clear any in-progress research plan that yielded 0 sources so DB never saves a stuck spinner
            currentPlanSteps = [];
            syncPlanToClient(true, true);
          }
        }

        // Fast non-CLI API model chain for parallel sub-agents (avoids blocking single-session CLI daemons)
        const subagentModelChain = resolveSubagentModelChain(liveCatalog.models, modelChain);

        // Pre-flight Auto-Spawn Sub-Agents (parallel read-only scouts for deep audits, perf debugging & multi-module tasks)
        if (agentPrefs.autoSubagentsEnabled && canUseLocalFs && !autoDeepResearch && !request.signal.aborted) {
          let hasExistingWorkspaceFiles = false;
          let hasSourceCodeFiles = false;
          try {
            const topEntries = listLocalEntries(".", currentLocalCwd);
            const visibleEntries = topEntries.entries.filter((entry) => !entry.startsWith("."));
            hasExistingWorkspaceFiles = visibleEntries.length > 0;
            const SOURCE_SIGNAL_RE =
              /^(?:src|app|lib|components|pages|server|client|api|packages|tests?|cmd|internal|pkg)\/?$|\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|php|rb|vue|svelte|astro|html|css|scss|lua|luau)$|^(?:package\.json|tsconfig\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|Makefile|Dockerfile)$/i;
            hasSourceCodeFiles = visibleEntries.some((entry) => SOURCE_SIGNAL_RE.test(entry));
          } catch {
            hasExistingWorkspaceFiles = false;
            hasSourceCodeFiles = false;
          }

          const repoFileCount = canUseLocalFs ? countTrackedRepoFiles(currentLocalCwd) : 0;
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

          const hasFastNonCliSubagentModel = subagentModelChain.some(
            (id) => !/^(antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(id)
          );
          const allowThisAutoSubPlan =
            autoSubPlan &&
            autoSubPlan.tasks.length > 0 &&
            subagentModelChain.length > 0 &&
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

            let autoResults: Awaited<ReturnType<typeof runParallelSubagents>> = [];
            try {
              autoResults = await runParallelSubagents({
                tasks: autoSubPlan.tasks,
                modelChain: subagentModelChain,
                liveModels: liveCatalog.models,
                smartModelChain: modelChain,
                canUseLocalFs,
                localCwd: currentLocalCwd,
                allowMutations: false,
                fileMap,
                signal: autoSubAbort.signal,
                checkpointId: turnCheckpointId,
                maxSteps: 3,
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

        const PLAN_MODE_MAX_STEPS = 10;
        const isUnlimitedCodingTurn = isLocalMode && !isPlanMode;
        const MAX_AGENT_STEPS = isUnlimitedCodingTurn ? Number.POSITIVE_INFINITY : 24;
        const MAX_TURN_WALL_CLOCK_MS = isUnlimitedCodingTurn
          ? Number.POSITIVE_INFINITY
          : 7 * 60_000;
        const effectiveMaxSteps = isPlanMode ? PLAN_MODE_MAX_STEPS : MAX_AGENT_STEPS;
        const turnLoopStartedAt = Date.now();
        let forceFinalWrapUp = false;
        let exitedByLimit = false;
        let exitedByLoopBreaker = false;
        let passiveDeferralNudged = false;
        let unfulfilledAnnouncementNudged = false;
        let acpNativeToolRecoveries = 0;
        let consecutiveBlockedSteps = 0;
        let totalBlockedSteps = 0;
        let lastDraftSignature = "";
        let turnEmittedInteractivePlan = false;
        let stickyWorkingModel: string | null = null;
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

        let forceFreshAcpSessionNextStep = false;
        const writeFileCountByPath = new Map<string, number>();
        const serialBatchTracker = new SerialToolBatchTracker();
        const fileReadDedupCache = new FileReadDedupCache();
        const verifyRetryTracker = new VerifyRetryBudgetTracker(2, 6);
        const loadedLazyMcpTools = new Map<string, OpenAI.Chat.Completions.ChatCompletionTool>();
        let lastStepHadToolError = false;
        let lastVerificationClean = false;

        const computeStepBudgetChars = () => {
          const activeTargetModel = stickyWorkingModel || modelChain[0] || "";
          const isHighContextAcpModel = /^antigravity::/i.test(activeTargetModel);
          // High-context ACP models (200K-1M windows) keep warm server-side KV-cache up to ~105K tokens
          // so long 20-40 step builds do NOT thrash compaction or reset sessions mid-turn.
          return isHighContextAcpModel
            ? 420_000
            : isLocalMode
              ? 96_000
              : 44_000;
        };

        if (isManualCompactTurn) {
          const budget = computeStepBudgetChars();
          const compactRes = await semanticCompactConversationHistory(
            chatMessages as unknown as ChatCompressionMessage[],
            {
              maxChars: budget,
              force: true,
              keepRecentGroups: 2,
              llmSummarize: fastSemanticSummarizer,
            }
          );
          if (compactRes.compacted) {
            forceFreshAcpSessionNextStep = true;
            chatMessages.splice(
              0,
              chatMessages.length,
              ...(compactRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
            );
            traceRecorder.recordGuard(
              `context_compact:manual_${compactRes.usedLlm ? "llm" : "deterministic"}`
            );
          }
          send("context_compacted", {
            tier: "semantic",
            manual: true,
            usedLlm: compactRes.usedLlm,
            beforeChars: compactRes.beforeChars,
            afterChars: compactRes.afterChars,
            savedPct: compactRes.savedPct,
            deadEndsCount: compactRes.deadEndsCount,
          });
          send(
            "context_stats",
            computeContextBudgetStats(
              chatMessages as unknown as ChatCompressionMessage[],
              budget
            )
          );
          if (!manualCompactRestPrompt) {
            const summaryPreview = compactRes.summaryBlock
              ? `\n\n${compactRes.summaryBlock}`
              : "";
            const msgOut = compactRes.compacted
              ? `Konteks sesi berhasil dipadatkan (**-${compactRes.savedPct}%**, \`${Math.round(compactRes.beforeChars / 4).toLocaleString()} -> ${Math.round(compactRes.afterChars / 4).toLocaleString()} est. tokens\`, mode: ${compactRes.usedLlm ? "Semantic LLM" : "Structured Deterministic"}, Dead-End Ledger: ${compactRes.deadEndsCount} item). Siap lanjut ke langkah berikutnya.${summaryPreview}`
              : `Konteks sesi saat ini sudah ringkas (\`${Math.round(compactRes.beforeChars / 4).toLocaleString()} est. tokens\`), belum ada histori panjang yang perlu dipadatkan.`;
            assistantText = msgOut;
            send("text", { text: msgOut });
            forceFinalWrapUp = true;
          }
        }

        for (let step = 0; !request.signal.aborted && step < effectiveMaxSteps; step++) {
          if (request.signal.aborted) break;
          if (isManualCompactTurn && !manualCompactRestPrompt) break;

          const stepCompressBudget = computeStepBudgetChars();
          if (step === 0) {
            send(
              "context_stats",
              computeContextBudgetStats(
                chatMessages as unknown as ChatCompressionMessage[],
                stepCompressBudget
              )
            );
          } else {
            // Tier 1: Zero-LLM Micro-Compaction prunes stale (>3-4 steps) read-only built-in & MCP payloads
            // while keeping the last 14 messages intact (preventing amnesia on freshly read files!).
            if (step >= 2) {
              const microRes = microCompactConversationHistory(
                chatMessages as unknown as ChatCompressionMessage[],
                { keepRecentMessages: 14, minToolCharsToPrune: 650 }
              );
              if (microRes.compactedCount > 0) {
                chatMessages.splice(
                  0,
                  chatMessages.length,
                  ...(microRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
                );
                if (microRes.savedPct >= 10) {
                  send("context_compacted", {
                    tier: "micro",
                    manual: false,
                    usedLlm: false,
                    beforeChars: microRes.beforeChars,
                    afterChars: microRes.afterChars,
                    savedPct: microRes.savedPct,
                    prunedTools: microRes.compactedCount,
                  });
                }
              }
            }

            // Tier 2: Structured LLM Semantic Auto-Compaction + Dead-End Ledger when over budget.
            // Guard against compaction-amnesia spirals: enforce >=8-step cooldown unless hard 1.35x ceiling
            // is breached, and only reset the stateful ACP session when genuinely heavy history was dropped.
            const statsBeforeTier2 = computeContextBudgetStats(
              chatMessages as unknown as ChatCompressionMessage[],
              stepCompressBudget
            );
            const tier2CooldownReady =
              step - lastSemanticCompactStep >= 8 ||
              statsBeforeTier2.usedChars > Math.round(stepCompressBudget * 1.35);
            if (statsBeforeTier2.usedChars > stepCompressBudget && tier2CooldownReady) {
              const semRes = await semanticCompactConversationHistory(
                chatMessages as unknown as ChatCompressionMessage[],
                {
                  maxChars: stepCompressBudget,
                  force: false,
                  keepRecentGroups: 3,
                  llmSummarize: fastSemanticSummarizer,
                }
              );
              chatMessages.splice(
                0,
                chatMessages.length,
                ...(semRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
              );
              if (semRes.compacted) {
                lastSemanticCompactStep = step;
                fileReadDedupCache.invalidateAll();
                const isHighContextAcpActive = /^antigravity::/i.test(
                  stickyWorkingModel || modelChain[0] || ""
                );
                if (
                  semRes.droppedGroups >= 3 &&
                  semRes.savedPct >= 30 &&
                  (!isHighContextAcpActive || semRes.beforeChars >= 360_000)
                ) {
                  // Reset stateful server-side ACP session ONLY when compaction trimmed genuinely heavy history
                  forceFreshAcpSessionNextStep = true;
                }
                traceRecorder.recordGuard(
                  `context_compact:auto_${semRes.usedLlm ? "llm" : "deterministic"}`
                );
                send("context_compacted", {
                  tier: "semantic",
                  manual: false,
                  usedLlm: semRes.usedLlm,
                  beforeChars: semRes.beforeChars,
                  afterChars: semRes.afterChars,
                  savedPct: semRes.savedPct,
                  deadEndsCount: semRes.deadEndsCount,
                });
              }
            }

            send(
              "context_stats",
              computeContextBudgetStats(
                chatMessages as unknown as ChatCompressionMessage[],
                stepCompressBudget
              )
            );
          }

          if (isPlanMode && step === PLAN_MODE_MAX_STEPS - 2) {
            chatMessages.push({
              role: "system",
              content:
                "Stop exploring files now. Immediately emit your structured implementation plan covering Goal, Exact Files to Create/Modify, API Contract, Security Validation, and Verification Steps, and call update_plan in the user's language.",
            });
          } else if (!isPlanMode && step === effectiveMaxSteps - 4) {
            const touchedPaths = collectedToolItems
              .filter((t): t is FileProposal => t.kind === "write_file")
              .map((t) => t.path);
            const runningUrls = listDevServers()
              .filter((s) => s.running && s.url)
              .map((s) => `${s.serverId} (${s.url})`);
            const hadVerify =
              toolsUsed.includes("preview_web") || toolsUsed.includes("run_verification");
            chatMessages.push({
              role: "system",
              content: buildSemanticContinuationNudge({
                remainingSteps: effectiveMaxSteps - step - 1,
                touchedFiles: Array.from(new Set(touchedPaths)),
                hadPreviewOrVerify: hadVerify,
                runningServerUrls: runningUrls,
              }),
            });
          }

          const wallClockExpired =
            step >= 3 && Date.now() - turnLoopStartedAt >= MAX_TURN_WALL_CLOCK_MS;
          const isFinalWrapUpStep =
            forceFinalWrapUp || wallClockExpired || step === effectiveMaxSteps - 1;
          if (isFinalWrapUpStep) {
            chatMessages.push({
              role: "system",
              content: isPlanMode
                ? "Plan exploration limit reached. Do NOT call any more tools. Output your concise implementation plan now."
                : "Tool step limit reached for this turn. Do NOT call any more tools (no XML <tool_call> tags). Immediately output your complete, evidence-backed final answer in the user's language using all findings already gathered.",
            });
          }

          const assistantTextBeforeStep = assistantText;
          let stepText = "";
          let stepAcpNativeToolRejected = false;
          const toolCallMap = new Map<
            number,
            { id: string; name: string; arguments: string }
          >();

          let completionOk = false;
          let lastErr: unknown = null;

          let omitToolsForRetry = isFinalWrapUpStep;
          let omitReasoningForRetry = false;
          let coreToolsOnlyRetry = false;
          const isDeepOrPlan = isDeepCoding || isPlanMode;

          const runCandidateChain = async (rawCandidates: string[]) => {
            const isProviderRateLimited = (modelId: string): boolean => {
              const meta = getClientForModel(modelId);
              return getProviderRateLimitState(meta.providerId, meta.apiKey).limited;
            };
            const candidates = prioritizeFailoverCandidates(rawCandidates, {
              stickyModel: stickyWorkingModel,
              isOnCooldown: (id) => isModelOnCooldown(id) || isProviderRateLimited(id),
            });
            const skippedAfterHedge = new Set<string>();
            const transientRetryCounts = new Map<string, number>();

            const useFreshAcpSessionThisStep =
              (isRegenerateRetry && step === 0) || forceFreshAcpSessionNextStep;
            forceFreshAcpSessionNextStep = false;

            const buildReqPayload = (
              targetModel: string
            ): OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming => {
              const { upstreamModel } = getClientForModel(targetModel);
              const reqPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
                model: upstreamModel,
                messages: chatMessages,
                stream: true,
              };
              const candidateMeta = liveCatalogById.get(targetModel);
              const modelSupportsTools = candidateMeta?.supportsTools !== false;
              if (candidateMeta?.supportsReasoning && !omitReasoningForRetry) {
                const adaptiveEffort = resolveAdaptiveStepEffort({
                  baseEffort: effectiveEffort,
                  stepIndex: step,
                  hadRecentError: lastStepHadToolError,
                  verificationPassedCleanly: lastVerificationClean,
                  isActiveDesktopContext,
                });
                const mappedEffort = mapEffortToReasoningParam(adaptiveEffort);
                // Prevent Nemotron high-effort tool-call reasoning-in-content loops
                const safeEffort =
                  targetModel.toLowerCase().includes("nemotron") &&
                  !omitToolsForRetry &&
                  modelSupportsTools &&
                  mappedEffort === "high"
                    ? "medium"
                    : mappedEffort;
                (reqPayload as unknown as Record<string, unknown>).reasoning_effort =
                  safeEffort;
              }
              if (!omitToolsForRetry && modelSupportsTools) {
                const effectiveTurnTools =
                  loadedLazyMcpTools.size > 0
                    ? [...agentTools, ...Array.from(loadedLazyMcpTools.values())]
                    : agentTools;
                reqPayload.tools = coreToolsOnlyRetry
                  ? agentTools.filter(
                      (t) =>
                        t.type === "function" && !t.function.name.startsWith("mcp__")
                    )
                  : capToolsForProviderApi(
                      effectiveTurnTools,
                      targetModel,
                      `${message}\n${recentContextText}`
                    );
              }
              if (targetModel.startsWith("antigravity::")) {
                const acpReq = reqPayload as unknown as Record<string, unknown>;
                acpReq._bitter_conversation_id = conversationId;
                acpReq._bitter_turn_id = currentTurnId;
                if (useFreshAcpSessionThisStep) {
                  acpReq._bitter_force_fresh_session = true;
                }
              }
              return reqPayload;
            };

            const explicitPrimaryModel = isExplicitModelSelection ? rawCandidates[0] : null;
            for (let mIdx = 0; mIdx < candidates.length; mIdx++) {
              const candidateModel = candidates[mIdx];
              if (skippedAfterHedge.has(candidateModel) || (mIdx > 0 && isModelOnCooldown(candidateModel))) {
                continue;
              }

              const nextCandidate =
                candidates
                  .slice(mIdx + 1)
                  .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id)) ?? null;
              const hasMoreFallbacks = nextCandidate !== null;
              const attemptAbort = new AbortController();
              let backupAbort: AbortController | null = null;
              let timedOutBeforeFirstToken = false;
              let backupTimedOut = false;
              let backupErr: unknown = null;
              let monologueLoopReason: string | null = null;
              let nonAgentModelReason: string | null = null;
              let rolledBackForToolCall = false;
              let winningModel = candidateModel;
              const assistantTextBeforeAttempt = assistantText;
              const sanitizer = new StreamSanitizer();
              stepText = "";
              stepAcpNativeToolRejected = false;
              toolCallMap.clear();

              const isPinnedPrimary = Boolean(
                explicitPrimaryModel && candidateModel === explicitPrimaryModel
              );
              const isCandidateReasoning = isReasoningOrDeepThinkingModel(
                candidateModel,
                liveCatalogById.get(candidateModel)?.supportsReasoning
              );
              const isNextReasoning = Boolean(
                nextCandidate &&
                  isReasoningOrDeepThinkingModel(
                    nextCandidate,
                    liveCatalogById.get(nextCandidate)?.supportsReasoning
                  )
              );
              const baseTimeoutMs = getFirstTokenTimeoutMs(
                mIdx,
                isDeepOrPlan,
                isDesktopControlTurn,
                isCandidateReasoning
              );
              const primaryTimeoutMs = isPinnedPrimary
                ? Math.max(baseTimeoutMs, isCandidateReasoning ? 150_000 : 35_000)
                : baseTimeoutMs;
              const backupTimeoutMs = getFirstTokenTimeoutMs(
                mIdx + 1,
                isDeepOrPlan,
                isDesktopControlTurn,
                isNextReasoning
              );
              const desktopHedgeDelayMs = isDesktopControlTurn
                ? HEDGE_DELAY_DESKTOP_MS
                : HEDGE_DELAY_MS;
              const canHedge = isPinnedPrimary
                ? false
                : shouldLaunchHedgedBackup({
                    attemptIndex: mIdx,
                    hasNextCandidate: Boolean(nextCandidate),
                    nextOnCooldown: Boolean(nextCandidate && isModelOnCooldown(nextCandidate)),
                    hasReceivedFirstChunk: false,
                  });

              let primaryTimer: ReturnType<typeof setTimeout> | null = null;
              let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
              let backupTimer: ReturnType<typeof setTimeout> | null = null;
              const onParentAbort = () => {
                attemptAbort.abort();
                backupAbort?.abort();
              };
              request.signal.addEventListener("abort", onParentAbort, { once: true });

              const cleanupAttemptTimers = () => {
                if (primaryTimer) {
                  clearTimeout(primaryTimer);
                  primaryTimer = null;
                }
                if (hedgeTimer) {
                  clearTimeout(hedgeTimer);
                  hedgeTimer = null;
                }
                if (backupTimer) {
                  clearTimeout(backupTimer);
                  backupTimer = null;
                }
              };

              type StartedStream = {
                model: string;
                role: "primary" | "backup";
                iterator: AsyncIterator<OpenAI.Chat.Completions.ChatCompletionChunk>;
                firstChunk: OpenAI.Chat.Completions.ChatCompletionChunk | null;
                abortController: AbortController;
                releaseSlot: () => void;
              };

              const startModelFirstChunk = async (
                targetModel: string,
                role: "primary" | "backup",
                abortCtrl: AbortController
              ): Promise<StartedStream> => {
                const clientMeta = getClientForModel(targetModel);
                if (isExplicitModelSelection && targetModel === explicitPrimaryModel) {
                  const rlState = getProviderRateLimitState(clientMeta.providerId, clientMeta.apiKey);
                  if (rlState.limited) {
                    const waitSec = Math.max(1, Math.ceil(rlState.remainingMs / 1000));
                    throw Object.assign(
                      new Error(
                        `Rate limited by ${clientMeta.providerName}. Wait ${waitSec}s or switch model.`
                      ),
                      { status: 429 }
                    );
                  }
                }

                const releaseSlot = await acquireProviderSlot(clientMeta.providerId, {
                  maxConcurrency: clientMeta.maxConcurrency,
                  signal: abortCtrl.signal,
                  onWait: () => {
                    send("status", { message: "Waiting for slot" });
                  },
                });

                try {
                  const reqPayload = buildReqPayload(targetModel);
                  const completion = await clientMeta.client.chat.completions.create(
                    reqPayload,
                    { signal: abortCtrl.signal }
                  );
                  const iterator = completion[Symbol.asyncIterator]();
                  const firstNext = await iterator.next();
                  return {
                    model: targetModel,
                    role,
                    iterator,
                    firstChunk: firstNext.done ? null : firstNext.value,
                    abortController: abortCtrl,
                    releaseSlot,
                  };
                } catch (err) {
                  releaseSlot();
                  throw err;
                }
              };

              const raceFirstToken = (): Promise<StartedStream> =>
                new Promise<StartedStream>((resolve, reject) => {
                  let settled = false;
                  let activeCount = 1;
                  let primaryErr: unknown = null;

                  const win = (started: StartedStream) => {
                    if (settled) {
                      started.abortController.abort();
                      void started.iterator.return?.(undefined).catch(() => {});
                      started.releaseSlot();
                      return;
                    }
                    settled = true;
                    cleanupAttemptTimers();
                    if (started.role === "primary") {
                      backupAbort?.abort();
                    } else {
                      attemptAbort.abort();
                    }
                    resolve(started);
                  };

                  const fail = (err: unknown, role: "primary" | "backup") => {
                    if (settled) return;
                    if (role === "primary") {
                      primaryErr = err;
                    } else {
                      backupErr = err;
                    }
                    activeCount -= 1;
                    if (activeCount <= 0) {
                      settled = true;
                      cleanupAttemptTimers();
                      reject(primaryErr ?? err);
                    }
                  };

                  if (hasMoreFallbacks) {
                    primaryTimer = setTimeout(() => {
                      timedOutBeforeFirstToken = true;
                      attemptAbort.abort();
                    }, primaryTimeoutMs);
                  }

                  void startModelFirstChunk(candidateModel, "primary", attemptAbort).then(
                    win,
                    (err) => {
                      if (hedgeTimer) {
                        clearTimeout(hedgeTimer);
                        hedgeTimer = null;
                      }
                      fail(err, "primary");
                    }
                  );

                  if (canHedge && nextCandidate) {
                    hedgeTimer = setTimeout(() => {
                      if (settled || request.signal.aborted) return;
                      activeCount += 1;
                      backupAbort = new AbortController();
                      const backupMeta = liveCatalogById.get(nextCandidate);
                      const backupLabel = (backupMeta?.name || nextCandidate).replace(
                        "::",
                        " / "
                      );
                      send("status", {
                        message: `Model slow (>${Math.round(desktopHedgeDelayMs / 1000)}s) · Racing ${backupLabel} in parallel...`,
                        fromModel: candidateModel,
                        toModel: nextCandidate,
                      });
                      backupTimer = setTimeout(() => {
                        backupTimedOut = true;
                        backupAbort?.abort();
                      }, backupTimeoutMs);
                      void startModelFirstChunk(nextCandidate, "backup", backupAbort).then(
                        win,
                        (err) => fail(err, "backup")
                      );
                    }, desktopHedgeDelayMs);
                  }
                });

              let activeWinner: StartedStream | null = null;
              let winnerRole: "primary" | "backup" = "primary";
              try {
                const winner = await raceFirstToken();
                activeWinner = winner;
                winnerRole = winner.role;
                if (winner.role === "backup") {
                  timedOutBeforeFirstToken = false;
                }
                winningModel = winner.model;
                modelUsed = winningModel;
                let reportedResolvedModel = false;
                if (winner.role === "backup" || winningModel !== rawCandidates[0] || fallbackFrom) {
                  fallbackFrom = fallbackFrom || rawCandidates[0];
                  send("meta", {
                    conversationId: activeConversationId,
                    model: modelUsed,
                    fallbackFrom,
                  });
                }

                const processChunk = (
                  chunk: OpenAI.Chat.Completions.ChatCompletionChunk
                ): "continue" | "break" => {
                  if (request.signal.aborted) return "break";

                  // Guard against upstream auto-routers ("auto" / "balanced" / "smartest") silently picking
                  // a safety-classifier, roleplay/KoboldCPP, or non-agent model.
                  // NEVER abort when the user EXPLICITLY pinned this model (e.g. custom-sakelar-ai::*-uncensored).
                  const isUserPinnedExplicitModel =
                    isExplicitModelSelection && winningModel === explicitPrimaryModel;
                  if (
                    !isUserPinnedExplicitModel &&
                    typeof chunk.model === "string" &&
                    isNonAgentOrLowQualityModel(chunk.model.trim())
                  ) {
                    nonAgentModelReason = `non_agent_model:${chunk.model.trim()}`;
                    winner.abortController.abort();
                    return "break";
                  }

                  // When an alias (e.g. auto/kilo-auto/free-router) resolves to a real upstream model, report it live
                  if (
                    !reportedResolvedModel &&
                    typeof chunk.model === "string" &&
                    chunk.model.trim() &&
                    (winningModel === "auto" ||
                      winningModel.startsWith("auto:") ||
                      winningModel === "kilo-auto" ||
                      winningModel === "free-router")
                  ) {
                    reportedResolvedModel = true;
                    modelUsed = chunk.model.trim();
                    send("meta", {
                      conversationId: activeConversationId,
                      model: modelUsed,
                      ...(fallbackFrom ? { fallbackFrom } : {}),
                    });
                  }

                  const choice = chunk.choices?.[0];
                  if (!choice) return "continue";

                  if (choice.delta?.content && toolCallMap.size === 0) {
                    const visibleChunk = sanitizer.push(choice.delta.content);
                    if (visibleChunk) {
                      if (!stepText && assistantText.trim()) {
                        // Never concatenate stale prior-step draft text onto a fresh response step
                        assistantText = "";
                        send("replace_text", { text: "" });
                      }
                      stepText += visibleChunk;
                      assistantText += visibleChunk;
                      send("delta", { text: visibleChunk });
                    }

                    // Live mid-stream guard: abort runaway self-talk monologue loops immediately
                    if (sanitizer.visibleText.length >= 180) {
                      const loopCheck = detectMonologueLoop(sanitizer.visibleText);
                      if (loopCheck.isLoop) {
                        monologueLoopReason = loopCheck.reason || "monologue_loop";
                        winner.abortController.abort();
                        return "break";
                      }
                    }
                  }

                  if (choice.delta?.tool_calls) {
                    if (!rolledBackForToolCall) {
                      rolledBackForToolCall = true;
                      const preToolDraft = stepText || sanitizer.visibleText;
                      if (preToolDraft.trim()) {
                        emitLiveUpdate(preToolDraft);
                      }
                      if (assistantText !== assistantTextBeforeAttempt) {
                        assistantText = assistantTextBeforeAttempt;
                        stepText = "";
                        send("replace_text", { text: assistantText });
                      }
                    }
                    for (const tc of choice.delta.tool_calls) {
                      const existing = toolCallMap.get(tc.index) ?? {
                        id: tc.id || `tc_${randomUUID()}`,
                        name: "",
                        arguments: "",
                      };
                      if (tc.id) existing.id = tc.id;
                      if (tc.function?.name) existing.name += tc.function.name;
                      if (tc.function?.arguments) existing.arguments += tc.function.arguments;
                      toolCallMap.set(tc.index, existing);
                    }
                  }
                  return "continue";
                };

                try {
                  if (winner.firstChunk) {
                    const action = processChunk(winner.firstChunk);
                    if (action === "continue") {
                      const isWinnerReasoning = isReasoningOrDeepThinkingModel(
                        winningModel,
                        liveCatalogById.get(winningModel)?.supportsReasoning
                      );
                      const chunkIdleTimeoutMs = getStreamChunkIdleTimeoutMs(
                        isWinnerReasoning,
                        isDesktopControlTurn
                      );
                      const maxStepDurationMs = getStreamMaxStepDurationMs(
                        isWinnerReasoning,
                        isDesktopControlTurn
                      );
                      const stepStreamStartedAt = Date.now();
                      const nextChunkWithWatchdog = () =>
                        new Promise<IteratorResult<OpenAI.Chat.Completions.ChatCompletionChunk>>(
                          (resolve, reject) => {
                            if (request.signal.aborted) {
                              winner.abortController.abort();
                              reject(new Error("Aborted by client"));
                              return;
                            }
                            const remainingStepMs = maxStepDurationMs - (Date.now() - stepStreamStartedAt);
                            if (remainingStepMs <= 0) {
                              winner.abortController.abort();
                              reject(new Error("Mid-stream step duration timeout (stalled upstream stream)"));
                              return;
                            }
                            const waitMs = Math.min(chunkIdleTimeoutMs, remainingStepMs);
                            let settled = false;
                            const onAbort = () => {
                              if (settled) return;
                              settled = true;
                              clearTimeout(idleTimer);
                              winner.abortController.abort();
                              reject(new Error("Aborted by client"));
                            };
                            const idleTimer = setTimeout(() => {
                              if (settled) return;
                              settled = true;
                              request.signal.removeEventListener("abort", onAbort);
                              winner.abortController.abort();
                              reject(
                                new Error(
                                  `Mid-stream idle timeout after ${Math.round(waitMs / 1000)}s (stalled upstream stream)`
                                )
                              );
                            }, waitMs);
                            request.signal.addEventListener("abort", onAbort, { once: true });
                            winner.iterator.next().then(
                              (res) => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(idleTimer);
                                request.signal.removeEventListener("abort", onAbort);
                                resolve(res);
                              },
                              (err) => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(idleTimer);
                                request.signal.removeEventListener("abort", onAbort);
                                reject(err);
                              }
                            );
                          }
                        );
                      while (true) {
                        const next = await nextChunkWithWatchdog();
                        if (next.done) break;
                        if (processChunk(next.value) === "break") break;
                      }
                    }
                  }
                } finally {
                  void winner.iterator.return?.(undefined).catch(() => {});
                  winner.releaseSlot();
                  activeWinner = null;
                }

                // Flush remaining buffered non-tag characters (only when no tool call in step)
                if (!monologueLoopReason && !request.signal.aborted && toolCallMap.size === 0) {
                  const flushed = sanitizer.flush();
                  if (flushed) {
                    if (!stepText && assistantText.trim()) {
                      assistantText = "";
                      send("replace_text", { text: "" });
                    }
                    stepText += flushed;
                    assistantText += flushed;
                    send("delta", { text: flushed });
                  }
                }

                stepAcpNativeToolRejected = sanitizer.rawText.includes(
                  ACP_NATIVE_TOOL_REJECTED_MARKER
                );

                // Fallback XML / JSON tool-call recovery:
                // Never run XML tool recovery on final wrap-up step or tool-disabled retries.
                if (!isFinalWrapUpStep && !omitToolsForRetry && !monologueLoopReason && toolCallMap.size === 0 && sanitizer.rawText) {
                  const recoveredCalls = extractFallbackToolCalls(
                    sanitizer.rawText,
                    (i) => `xml_${randomUUID().slice(0, 8)}_${i}`
                  );
                  for (let rIdx = 0; rIdx < recoveredCalls.length; rIdx++) {
                    toolCallMap.set(rIdx, recoveredCalls[rIdx]);
                  }
                  const recoveredDraftSig = computeDraftSignature(sanitizer.visibleText);
                  const preserveRecoveredText =
                    recoveredCalls.every((c) => c.name === "ask_user") ||
                    isSubstantiveReplyWithPlanOnly(recoveredCalls, sanitizer.visibleText) ||
                    Boolean(recoveredDraftSig && recoveredDraftSig === lastDraftSignature);
                  if (recoveredCalls.length > 0 && !preserveRecoveredText) {
                    if (sanitizer.visibleText.trim()) {
                      emitLiveUpdate(sanitizer.visibleText);
                    }
                    if (assistantText !== "") {
                      assistantText = "";
                      stepText = "";
                      send("replace_text", { text: "" });
                    }
                  }
                }

                // Post-stream check for monologue loop or safety-classifier output if no tool calls were produced
                if (!monologueLoopReason && toolCallMap.size === 0) {
                  const finalLoop = detectMonologueLoop(sanitizer.visibleText);
                  if (finalLoop.isLoop) {
                    monologueLoopReason = finalLoop.reason || "monologue_loop";
                  }
                }
                if (
                  !nonAgentModelReason &&
                  toolCallMap.size === 0 &&
                  /^\s*Safety:\s*(?:Safe|Unsafe)\b/i.test(stepText.trim())
                ) {
                  nonAgentModelReason = "guard_classifier_output";
                }

                if (monologueLoopReason) {
                  throw new Error(`Model monologue loop detected (${monologueLoopReason})`);
                }
                if (nonAgentModelReason) {
                  throw new Error(`Non-agent classifier model rejected (${nonAgentModelReason})`);
                }

                if (
                  !request.signal.aborted &&
                  !stepText.trim() &&
                  toolCallMap.size === 0 &&
                  hasMoreFallbacks
                ) {
                  throw new Error("Empty response from model");
                }

                completionOk = true;
                stickyWorkingModel = winningModel;
                clearModelCooldown(winningModel);
                const winClientMeta = getClientForModel(winningModel);
                clearProviderRateLimit(winClientMeta.providerId, winClientMeta.apiKey);
                if (modelUsed && modelUsed !== winningModel) {
                  clearModelCooldown(modelUsed);
                }
                return;
              } catch (err) {
                const isPrimaryFirstTokenTimeout =
                  timedOutBeforeFirstToken && winnerRole === "primary";
                lastErr = isPrimaryFirstTokenTimeout
                  ? new Error(`Model ${winningModel} timed out waiting for first token`)
                  : err;
                if (request.signal.aborted) return;

                // Roll back any leaked/partial text emitted during the failed or looping attempt
                if (assistantText !== assistantTextBeforeAttempt) {
                  assistantText = assistantTextBeforeAttempt;
                  stepText = "";
                  send("replace_text", { text: assistantText });
                }
                toolCallMap.clear();

                if (winnerRole === "backup") {
                  skippedAfterHedge.add(winningModel);
                }

                // If parallel hedged backup also failed during attempt 0, put it on cooldown and skip double-trying it
                if (nextCandidate && (backupErr !== null || backupTimedOut)) {
                  const backupInfo = isRateLimitOrRetryableError(backupErr);
                  if (backupTimedOut || backupInfo.retryable) {
                    markModelTemporarilyUnavailable(
                      nextCandidate,
                      backupInfo.rateLimited ? 60_000 : 90_000
                    );
                  }
                  skippedAfterHedge.add(nextCandidate);
                }

                const followUpCandidate =
                  candidates
                    .slice(mIdx + 1)
                    .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id)) ?? null;
                const hasFollowUp = followUpCandidate !== null;

                const errMsg =
                  lastErr instanceof Error ? lastErr.message.toLowerCase() : "";

                const errStatus =
                  typeof lastErr === "object" && lastErr !== null && "status" in lastErr
                    ? Number((lastErr as { status?: unknown }).status)
                    : undefined;

                // If a model entered a self-talk monologue loop or resolved to a safety classifier / roleplay model, switch immediately to next healthy model
                if (monologueLoopReason || nonAgentModelReason) {
                  markModelTemporarilyUnavailable(winningModel, 90_000);
                  if (modelUsed && modelUsed !== winningModel) {
                    markModelTemporarilyUnavailable(modelUsed, 90_000);
                  }
                  if (nonAgentModelReason?.startsWith("non_agent_model:")) {
                    const rejectedResolved = nonAgentModelReason.slice("non_agent_model:".length).trim();
                    if (rejectedResolved) {
                      markModelTemporarilyUnavailable(rejectedResolved, 90_000);
                    }
                  }
                  if (hasFollowUp && followUpCandidate) {
                    const nextLabel =
                      liveCatalogById.get(followUpCandidate)?.name || followUpCandidate;
                    send("status", {
                      message: nonAgentModelReason
                        ? `Bypassed safety classifier · Switching to ${nextLabel}...`
                        : `Model looped internally · Auto-switching to ${nextLabel}...`,
                      fromModel: winningModel,
                      toModel: followUpCandidate,
                    });
                    omitToolsForRetry = false;
                    omitReasoningForRetry = true;
                    coreToolsOnlyRetry = false;
                    continue;
                  }
                  // Last model in chain: retry once without reasoning_effort
                  if (!omitReasoningForRetry && winnerRole === "primary") {
                    omitReasoningForRetry = true;
                    mIdx -= 1;
                    continue;
                  }
                  return;
                }

                // If a model rejects `reasoning_effort` with HTTP 400, retry the same model once without `reasoning_effort`
                if (
                  winnerRole === "primary" &&
                  errStatus === 400 &&
                  !omitReasoningForRetry &&
                  liveCatalogById.get(winningModel)?.supportsReasoning
                ) {
                  omitReasoningForRetry = true;
                  mIdx -= 1;
                  continue;
                }

                // If a provider rejects MCP tool schemas with HTTP 400, retry once with core built-in tools only
                if (
                  winnerRole === "primary" &&
                  errStatus === 400 &&
                  !coreToolsOnlyRetry &&
                  mcpBindings.length > 0
                ) {
                  coreToolsOnlyRetry = true;
                  mIdx -= 1;
                  continue;
                }

                // If a model rejects tool definitions (vision or chat-only model), retry THAT model without tools
                if (
                  winnerRole === "primary" &&
                  !omitToolsForRetry &&
                  (errMsg.includes("lacks tool") ||
                    (hasImageAttachments &&
                      (errMsg.includes("tool") || errMsg.includes("function"))))
                ) {
                  omitToolsForRetry = true;
                  mIdx -= 1;
                  continue;
                }

                const lacksVision =
                  errMsg.includes("lacks vision") ||
                  errMsg.includes("vision") ||
                  errMsg.includes("image") ||
                  errMsg.includes("multimodal");

                const info = isRateLimitOrRetryableError(lastErr);
                const failedMeta = getClientForModel(winningModel);
                const isHardQuotaError =
                  /\b(individual quota reached|quota(?:\s+has\s+been)?\s+(?:reached|exceeded|exhausted)|out of quota|no quota|model quota|usage limit|credit balance|upgrade your subscription|limit reached for this model)\b/i.test(
                    errMsg
                  );
                const isPerModelAntigravityQuota =
                  winningModel.startsWith("antigravity::") && (info.rateLimited || isHardQuotaError);

                // For transient rate-limit / gateway hiccups / ACP session resets (NOT hard quota exhaustion),
                // auto-wait & retry the chosen model up to 2 times before failing over so marathon turns
                // automatically resume without forcing the user to type "lanjut".
                const priorRetries = transientRetryCounts.get(winningModel) ?? 0;
                const isDeadCustomGateway =
                  winningModel.startsWith("custom-") && !info.rateLimited && !isExplicitModelSelection;
                const maxAutoRetries =
                  ((earlyComplexity.tier === "instant" && !isExplicitModelSelection) || isDeadCustomGateway) &&
                  hasFollowUp
                    ? 0
                    : isPinnedPrimary
                      ? 2
                      : 1;
                const canAutoWaitRateLimit =
                  !info.rateLimited ||
                  info.retryAfterMs === null ||
                  info.retryAfterMs <= 25_000;
                if (
                  winnerRole === "primary" &&
                  !isHardQuotaError &&
                  canAutoWaitRateLimit &&
                  (info.transientRetryable || info.rateLimited || isPrimaryFirstTokenTimeout) &&
                  priorRetries < maxAutoRetries &&
                  !request.signal.aborted
                ) {
                  transientRetryCounts.set(winningModel, priorRetries + 1);
                  const baseWait = priorRetries === 0 ? 2_200 : 4_500;
                  const retryWaitMs = info.rateLimited && info.retryAfterMs
                    ? Math.min(20_000, Math.max(2_000, info.retryAfterMs))
                    : Math.min(6_000, Math.max(baseWait, info.retryAfterMs ?? baseWait));
                  send("status", {
                    message: `Transient ${info.rateLimited ? "rate limit" : "gateway hiccup"} · auto-resuming ${(liveCatalogById.get(winningModel)?.name || winningModel).replace("::", " / ")} in ${Math.round(retryWaitMs / 1000)}s...`,
                  });
                  await abortableSleep(retryWaitMs, request.signal);
                  if (!request.signal.aborted) {
                    mIdx -= 1;
                    continue;
                  }
                }

                if (info.rateLimited && !isPerModelAntigravityQuota) {
                  recordProviderRateLimit(
                    failedMeta.providerId,
                    failedMeta.apiKey,
                    info.retryAfterMs
                  );
                }
                if (isPrimaryFirstTokenTimeout || info.retryable || isHardQuotaError) {
                  markModelTemporarilyUnavailable(
                    winningModel,
                    isHardQuotaError ? 300_000 : info.rateLimited ? 60_000 : 90_000
                  );
                  // If a custom-* gateway (e.g. offline local proxy/router) fails with a non-rate-limit hiccup,
                  // skip & cool down all sibling models on that same custom prefix so failover jumps to a healthy provider immediately.
                  if (winningModel.startsWith("custom-") && !info.rateLimited) {
                    const customPrefix = winningModel.slice(0, winningModel.indexOf("::") + 2);
                    if (customPrefix.length > 2) {
                      for (const cid of candidates) {
                        if (cid !== winningModel && cid.startsWith(customPrefix)) {
                          skippedAfterHedge.add(cid);
                          markModelTemporarilyUnavailable(cid, 90_000);
                        }
                      }
                    }
                  }
                  // If OpenRouter Free hits a 429 rate limit, skip & cool down sibling openrouter:: models
                  // (they share the same per-minute free RPM bucket) so failover jumps to Antigravity / FreeLLMAPI immediately.
                  if (winningModel.startsWith("openrouter::") && info.rateLimited) {
                    for (const cid of candidates) {
                      if (cid !== winningModel && cid.startsWith("openrouter::")) {
                        skippedAfterHedge.add(cid);
                        markModelTemporarilyUnavailable(cid, 45_000);
                      }
                    }
                  }
                  // If an Antigravity Claude model hits hard quota, also skip & cool down sibling Claude variants so failover jumps directly to Gemini
                  if (isPerModelAntigravityQuota && isHardQuotaError && /claude/i.test(winningModel)) {
                    for (const cid of candidates) {
                      if (cid !== winningModel && cid.startsWith("antigravity::") && /claude/i.test(cid)) {
                        skippedAfterHedge.add(cid);
                        markModelTemporarilyUnavailable(cid, 300_000);
                      }
                    }
                  }
                }

                const effectiveFollowUp =
                  candidates
                    .slice(mIdx + 1)
                    .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id)) ?? null;

                if (
                  (!info.retryable && !lacksVision && !timedOutBeforeFirstToken && !isHardQuotaError) ||
                  !effectiveFollowUp
                ) {
                  return;
                }

                // Notify user cleanly in real-time while seamlessly switching to the next healthy model
                if (effectiveFollowUp) {
                  const rawMeta = liveCatalogById.get(effectiveFollowUp);
                  const followMeta = getClientForModel(effectiveFollowUp);
                  const nextLabel = (rawMeta?.name || effectiveFollowUp).replace("::", " / ");
                  const failedLabel = (liveCatalogById.get(winningModel)?.name || winningModel).replace("::", " / ");
                  const statusNote = isHardQuotaError
                    ? `${failedLabel} quota reached · auto-switched to ${nextLabel}`
                    : info.rateLimited
                      ? `Rate limited · switched to ${nextLabel} (${followMeta.providerName})`
                      : timedOutBeforeFirstToken
                        ? `Slow response · switched to ${nextLabel}`
                        : `Busy · switched to ${nextLabel}`;
                  send("status", {
                    message: statusNote,
                    fromModel: winningModel,
                    toModel: effectiveFollowUp,
                    rateLimited: info.rateLimited,
                  });
                }

                omitToolsForRetry = isFinalWrapUpStep;
                omitReasoningForRetry = false;
                coreToolsOnlyRetry = false;
              } finally {
                activeWinner?.releaseSlot();
                activeWinner = null;
                cleanupAttemptTimers();
                request.signal.removeEventListener("abort", onParentAbort);
              }
            }
          };

          await runCandidateChain(modelChain);

          // Wave 2 Automatic Recovery:
          // Fires in Auto mode, OR mid-turn after real tool progress / full Wave-1 rate-limit exhaustion
          // so a 95%-completed coding turn never aborts right on the final summary/fix step.
          const allowWave2Recovery =
            !isExplicitModelSelection || step > 0 || hadFileEdits || isRateLimitOrRetryableError(lastErr).rateLimited;
          if (allowWave2Recovery && !completionOk && !request.signal.aborted && lastErr) {
            const firstWaveInfo = isRateLimitOrRetryableError(lastErr);
            if (firstWaveInfo.rateLimited || firstWaveInfo.retryable) {
              send("status", {
                message: "Providers momentarily busy · Auto-switching in 1.5s...",
                rateLimited: true,
              });
              await abortableSleep(1500, request.signal);
              if (!request.signal.aborted) {
                const refreshed = await fetchLiveModels(true);
                const wave2Pool = hasImageAttachments
                  ? ["auto", "nemotron-3.5-super-vl"]
                  : buildDiverseFailoverBackups(
                      modelChain[0],
                      [
                        ...resolveModelChain("balanced", refreshed.models),
                        ...resolveModelChain("smartest", refreshed.models),
                      ],
                      6
                    );
                const rawWave2Chain = wave2Pool.length > 0 ? wave2Pool : ["auto"];
                const wave2Chain = agentPrefs.localOnlyPrivacyMode
                  ? filterModelChainForLocalPrivacy(rawWave2Chain, refreshed.models)
                  : rawWave2Chain;
                if (wave2Chain.length > 0) {
                  omitToolsForRetry = isFinalWrapUpStep;
                  omitReasoningForRetry = false;
                  coreToolsOnlyRetry = true;
                  fallbackFrom = fallbackFrom || modelChain[0];
                  send("status", {
                    message: `Retrying automatically with ${wave2Chain[0] || "auto"}...`,
                    toModel: wave2Chain[0] || "auto",
                    rateLimited: true,
                  });
                  await runCandidateChain(wave2Chain);
                }
              }
            }
          }

          if (!completionOk && lastErr) throw lastErr;
          if (request.signal.aborted) break;

          const calls = normalizeToolCalls(Array.from(toolCallMap.values()));
          if (isFinalWrapUpStep) {
            exitedByLimit = true;
            break;
          }

          // Autonomous Self-Heal Verification Gate:
          // If the agent edited local code files and is about to finish without running verification,
          // automatically verify the project and bounce back into the loop to self-fix any errors!
          if (
            calls.length === 0 &&
            hadFileEdits &&
            !hadVerification &&
            !autoVerifyTriggered &&
            canUseLocalFs &&
            !isPlanMode
          ) {
            autoVerifyTriggered = true;
            const touchedPaths = collectedToolItems
              .filter((t): t is FileProposal => t.kind === "write_file" && t.status !== "rejected")
              .map((t) => t.path);
            const autoVer = await runProjectVerification(currentLocalCwd, "auto", {
              touchedPaths,
            });
            const noVerifierAvailable = /no recognized package manager\/test runner/i.test(
              autoVer.output || ""
            );
            if (noVerifierAvailable) {
              hadVerification = true;
            } else {
              send("tool_call", { name: "run_verification", path: "auto (self-check)" });
              const verReq: CommandRequest = {
                id: `autover_${randomUUID().slice(0, 8)}`,
                kind: "run_command",
                command: autoVer.command || "verify:auto",
                allowed: true,
                output: autoVer.output,
                exitCode: autoVer.exitCode,
                status: "executed",
              };
              collectedToolItems.push(verReq);
              send("command_request", { ...verReq, cwd: currentLocalCwd });

              if (autoVer.exitCode === 0) {
                hadVerification = true;
                lastVerificationFailed = false;
                unrecoveredLoopBreaker = false;
                unrecoveredStuckDetector = false;
                unrecoveredTestStuckDetector = false;
                consecutivePostEditTestFailures = 0;
              } else {
                lastVerificationFailed = true;
                consecutivePostEditTestFailures += 1;
                // Verification failed — notify user clearly before rolling back pre-fix draft
                send("status", {
                  message: "Auto-check found an error — fixing before final reply...",
                });
                if (assistantText !== assistantTextBeforeStep) {
                  assistantText = assistantTextBeforeStep;
                  send("replace_text", { text: assistantText });
                }
                chatMessages.push({
                  role: "assistant",
                  content: stepText || "Applied code changes.",
                });
                chatMessages.push({
                  role: "system",
                  content: `<autonomous_verification_failed command="${autoVer.command}" exitCode="${autoVer.exitCode}">\nAutomatic project verification detected real errors after your edits. Do NOT report completion yet — read the exact errors below, fix ALL of them cleanly with edit_file, and re-run run_verification until exit code is 0:\n\n${(autoVer.output || "").slice(0, 5000)}\n</autonomous_verification_failed>`,
                });
                continue;
              }
            }
          }

          // Phase 2: Autonomous Cross-Family Adversarial Diff Critic Gate
          // Runs once on substantive/multi-file edits after verification passes:
          //   1. Instant (<40ms) persistent TypeScript LSP cross-file caller breakage check
          //   2. Fast (<18s) cross-family LLM diff audit hunting critical/high logic, edge-case, or security defects
          if (calls.length === 0 && hadFileEdits && hadVerification && canUseLocalFs && !isPlanMode) {
            const fileProposals = collectedToolItems.filter(
              (t): t is FileProposal => t.kind === "write_file" && t.status !== "rejected"
            );
            const uniqueEditedPaths = Array.from(new Set(fileProposals.map((t) => t.path)));
            const approxDiffLines = fileProposals.reduce((sum, p) => {
              const a = (p.originalContent || "").split(/\r?\n/).length;
              const b = (p.proposedContent || "").split(/\r?\n/).length;
              return sum + Math.max(Math.abs(b - a), 10);
            }, 0);
            if (
              shouldRunAutoAdversarialCritic({
                editedFilesCount: uniqueEditedPaths.length,
                totalDiffLines: approxDiffLines,
                alreadyRan: autoCriticTriggered,
                isPlanMode,
                isDesktopControlTurn,
                isLocalMode: canUseLocalFs,
              })
            ) {
              autoCriticTriggered = true;
              send("intelligence_event", {
                kind: "critic",
                label: "Adversarial Critic",
                detail: `Auditing ${uniqueEditedPaths.length} modified file(s)`,
              });
              const criticRes = await runAdversarialDiffCritic({
                cwd: currentLocalCwd,
                userRequest: message,
                touchedPaths: uniqueEditedPaths,
                coderModelId: modelUsed,
                liveModels: liveCatalog.models,
                fallbackChain: modelChain,
                signal: request.signal,
              });
              if (criticRes.verdict === "issues_found" && criticRes.criticalIssues.length > 0) {
                send("intelligence_event", {
                  kind: "critic",
                  label: `Critic caught ${criticRes.criticalIssues.length} issue(s)`,
                  detail: criticRes.criticModel || "deterministic-lsp",
                });
                send("tool_call", {
                  name: "adversarial_critic",
                  path: `${criticRes.criticModel || "lsp"} (${criticRes.criticalIssues.length} issue(s))`,
                });
                send("status", {
                  message: `Self-review found ${criticRes.criticalIssues.length} issue(s) — refining patch...`,
                });
                if (assistantText !== assistantTextBeforeStep) {
                  assistantText = assistantTextBeforeStep;
                  send("replace_text", { text: assistantText });
                }
                const issueList = criticRes.criticalIssues
                  .map(
                    (iss, idx) =>
                      `${idx + 1}. [${iss.severity.toUpperCase()}] ${iss.file}${iss.line ? `:${iss.line}` : ""} — ${iss.issue}\n   Fix: ${iss.fix}`
                  )
                  .join("\n");
                chatMessages.push({
                  role: "assistant",
                  content: stepText || "Applied code changes.",
                });
                chatMessages.push({
                  role: "system",
                  content: `<adversarial_diff_critic_findings source="${criticRes.source}" critic="${criticRes.criticModel || "lsp"}">\nAn independent ${criticRes.source === "deterministic-lsp" ? "compiler LSP check" : `cross-family reviewer (${criticRes.criticModel})`} found critical/high issue(s) in your patch before finalization. Fix EVERY genuine issue below with edit_file and re-verify before replying:\n\n${issueList}\n</adversarial_diff_critic_findings>`,
                });
                continue;
              }
            }
          }

          // No-Tool Action Hallucination Guard:
          // Prevent models from falsely claiming "Selesai. 5 pesan terkirim" or inventing old-turn results
          // without actually calling a tool in this turn!
          const noToolGuard = evaluateNoToolHallucinationGuard({
            callsCount: calls.length,
            hadActionToolCall,
            alreadyTriggered: noToolGuardTriggered,
            isPlanMode,
            isDesktopControlTurn: isExplicitDesktopFastTurn,
            userMessage: message,
            stepText,
          });
          if (noToolGuard.trigger) {
            const trimmedStep = stepText.trim();
            noToolGuardTriggered = true;
            traceRecorder.recordGuard(`no_tool_hallucination:${noToolGuard.reason || "triggered"}`);
            assistantText = "";
            send("replace_text", { text: "" });
            chatMessages.push({
              role: "assistant",
              content: trimmedStep,
            });
            chatMessages.push({
              role: "system",
              content:
                "<no_tool_hallucination_guard>\nYou did NOT invoke any real tool in this turn yet, so you MUST NOT claim the action was completed or repeat old conversation status. Invoke the appropriate tool (e.g. control_app, inspect_app_ui, scrape_url, edit_file) NOW with verified parameters.\n</no_tool_hallucination_guard>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            isActiveDesktopContext &&
            !isFinalWrapUpStep &&
            !computerUseTutorialNudged &&
            !hadMouseOrTypeAction &&
            !computerUseGuard.isHalted().halted &&
            looksLikePrematureManualTutorial(stepText)
          ) {
            computerUseTutorialNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            chatMessages.push({
              role: "system",
              content:
                "EXECUTION REQUIRED: Do NOT give manual instructions to the user. You already have /control-device authorization — immediately invoke control_app(action='mouse_sequence' | 'mouse_click' | 'type_text') using the x_pct/y_pct coordinates you found, then verify and reply in the user's language.",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            !isPlanMode &&
            !isFinalWrapUpStep &&
            !passiveDeferralNudged &&
            step < 8 &&
            looksLikePassiveDeferral(stepText, message)
          ) {
            passiveDeferralNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            chatMessages.push({
              role: "system",
              content:
                "<proactive_follow_through>\nDo NOT stop early to offer 'Jika Anda mau, saya bisa mencari artikel aslinya...', list unopened domains under 'Domain yang perlu dicek' / 'Domains to check', or say 'saya belum membuka artikelnya'. The user ALREADY asked for this result/link in this turn. Immediately call `web_search` (e.g. `site:<domain> \"exact name\"` for each listed domain) or `scrape_url` right now to fetch the real direct article URLs and verify their contents, then present the final answer with clickable `[domain](https://...)` links.\n</proactive_follow_through>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            !isFinalWrapUpStep &&
            acpNativeToolRecoveries < 2 &&
            stepAcpNativeToolRejected
          ) {
            acpNativeToolRecoveries += 1;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "system",
              content:
                "<acp_native_tool_recovery>\nCRITICAL: Your previous attempt streamed an intro sentence and then tried to call a native Antigravity/host tool, which was REJECTED in Bitter AI headless bridge mode and cancelled your turn!\nNEVER invoke native host tools and NEVER write an intro sentence before a tool call. Output ONLY raw Bitter AI XML starting immediately at character 1:\n<tool_call><function=TOOL_NAME><parameter=PARAM_NAME>VALUE</parameter></function></tool_call>\nFor example, to create a file, start immediately with `<tool_call><function=write_file><parameter=path>index.html</parameter><parameter=content>...</parameter></function></tool_call>` right now.\n</acp_native_tool_recovery>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            canUseLocalFs &&
            !isPlanMode &&
            !isFinalWrapUpStep &&
            !unfulfilledAnnouncementNudged &&
            toolsUsed.length === 0 &&
            step < 4 &&
            looksLikeUnfulfilledActionAnnouncement(stepText, message)
          ) {
            unfulfilledAnnouncementNudged = true;
            assistantText = assistantTextBeforeStep;
            send("replace_text", { text: assistantText });
            chatMessages.push({
              role: "assistant",
              content: stepText.trim(),
            });
            const isCliXmlBridgeModel =
              /^(?:antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(modelUsed || "");
            chatMessages.push({
              role: "system",
              content: isCliXmlBridgeModel
                ? "<proactive_follow_through>\nYou announced what you are about to create/do without emitting any Bitter AI XML `<tool_call>` block. Do NOT stop with narration alone and NEVER call native host tools — start your next output IMMEDIATELY at character 1 with `<tool_call><function=write_file><parameter=path>...</parameter><parameter=content>...</parameter></function></tool_call>` (or `generate_image`/`edit_file`/`preview_web`) to actually build and verify the files on disk in this SAME turn.\n</proactive_follow_through>"
                : "<proactive_follow_through>\nYou announced what you are about to create/do without executing any tool calls (`write_file`, `edit_file`, `generate_image`, `run_command`). Do NOT stop with narration alone — immediately invoke the required declared tools right now to actually write the files to disk and verify them via `preview_web` / `run_verification` in this SAME turn.\n</proactive_follow_through>",
            });
            continue;
          }

          if (
            calls.length === 0 &&
            canUseLocalFs &&
            !groundingCheckTriggered &&
            !isPlanMode &&
            stepText.trim().length > 0
          ) {
            const verification = verifyResponseFilePaths(stepText, currentLocalCwd);
            if (verification.unverifiedPaths.length > 0) {
              groundingCheckTriggered = true;
              send("status", {
                message: "Verifying cited file paths before final reply...",
              });
              assistantText = assistantTextBeforeStep;
              send("replace_text", { text: assistantText });
              chatMessages.push({
                role: "assistant",
                content: stepText,
              });
              chatMessages.push({
                role: "system",
                content: `<grounding_verification_failed>\nYour draft cited file paths that do NOT exist under ${currentLocalCwd}: ${verification.unverifiedPaths.join(", ")}. Never invent or guess file paths. Inspect real workspace files using list_files, find_by_name, grep_search, or read_file, or rewrite your answer without fabricated paths.\n</grounding_verification_failed>`,
              });
              continue;
            }
          }

          if (calls.length === 0) break;

          // Anti-Infinite-Loop Guard:
          // 1. If the model emitted a substantive final answer alongside ONLY `update_plan`,
          //    preserve the answer, apply the plan update, and exit cleanly without wiping/rewriting.
          // 2. If the model repeated an identical long draft across steps while still calling tools,
          //    preserve the draft and stop looping immediately.
          const preserveFinalWithPlanOnly = isSubstantiveReplyWithPlanOnly(calls, stepText);
          const stepDraftSig = computeDraftSignature(stepText);
          const repeatedIdenticalDraft = Boolean(
            stepDraftSig && stepDraftSig === lastDraftSignature
          );
          if (repeatedIdenticalDraft) {
            if (!assistantText.trim() && stepText.trim()) {
              assistantText = stepText.trim();
              send("replace_text", { text: assistantText });
            }
            break;
          }
          if (stepDraftSig) {
            lastDraftSignature = stepDraftSig;
          }

          // Strip any text emitted alongside tool invocations so intermediate steps never stack into duplicate replies
          if (!calls.every((c) => c.name === "ask_user") && !preserveFinalWithPlanOnly) {
            if (assistantText !== assistantTextBeforeStep) {
              assistantText = assistantTextBeforeStep;
              send("replace_text", { text: assistantText });
            }
          }

          chatMessages.push({
            role: "assistant",
            content: stepText || null,
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.arguments },
            })),
          });

          const turnDirectVisionImages: Array<{ label: string; dataUrl: string }> = [];

          let emittedInteractiveAskUser = false;
          let emittedInteractivePlan = false;
          let blockedCallsInStep = 0;

          // Parallel pre-execution for independent read-only async I/O batches (MCP reads, web_search, scrape_url)
          // so batched multi-tool turns run concurrently (3x-6x faster) while preserving exact deterministic order.
          const READONLY_MCP_TOOL_RE =
            /^mcp__[^_]+__(?:ping|list_|get_|read_|search_|recall_|find_|check_|script_grep|gc_scan|dump_|decode_)/i;
          const preExecutedWebSearch = new Map<
            string,
            Awaited<ReturnType<typeof runWebSearch>>
          >();
          const preExecutedScrapeUrl = new Map<
            string,
            Awaited<ReturnType<typeof scrapeWebUrl>>
          >();
          const preExecutedMcp = new Map<
            string,
            Awaited<ReturnType<typeof callMcpServerTool>>
          >();
          const preExecutedGenerateImage = new Map<
            string,
            Awaited<ReturnType<typeof generateVisualAsset>>
          >();
          const preExecutedReadFile = new Map<
            string,
            ReturnType<typeof readLocalFile>
          >();
          const preExecutedListFiles = new Map<
            string,
            ReturnType<typeof listLocalEntries>
          >();
          const preExecutedSearchCode = new Map<
            string,
            ReturnType<typeof searchCodeInWorkspace>
          >();
          const preExecutedFindSymbol = new Map<
            string,
            ReturnType<typeof findSymbolInWorkspace>
          >();
          const preExecutedDepGraph = new Map<
            string,
            ReturnType<typeof buildDependencyGraph>
          >();
          const preExecutedRepoMap = new Map<
            string,
            ReturnType<typeof generateRepoMap>
          >();
          const preExecutedFindCallers = new Map<
            string,
            ReturnType<typeof findSymbolCallers>
          >();
          const preExecutedReadSymbol = new Map<
            string,
            ReturnType<typeof readSymbolSource>
          >();
          const preExecutedLspQuery = new Map<
            string,
            Awaited<ReturnType<typeof queryLspSymbol>>
          >();
          const preExecutedSemanticSearch = new Map<
            string,
            ReturnType<typeof semanticCodeSearch>
          >();
          const preExecutedGitInspect = new Map<
            string,
            Awaited<ReturnType<typeof runGitInspect>>
          >();
          const preExecutedLspDiag = new Map<
            string,
            Awaited<ReturnType<typeof getFileDiagnostics>>
          >();

          const safeParallelCalls = collectSafeLeadingParallelCalls(
            calls.filter(
              (c) =>
                allowedAgentToolNames.has(c.name) &&
                (!agentPrefs.localOnlyPrivacyMode || !PRIVACY_BLOCKED_WEB_TOOLS.has(c.name))
            ),
            {
              isReadOnlyMcpTool: (name) =>
                mcpBindingMap.has(name) && READONLY_MCP_TOOL_RE.test(name),
            }
          );
          if (safeParallelCalls.length >= 2) {
            const seenImageSavePaths = new Set<string>();
            const parallelTasks: Array<() => Promise<void>> = [];
            for (const c of safeParallelCalls) {
              let cArgs: Record<string, unknown> = {};
              try {
                cArgs = c.arguments ? JSON.parse(c.arguments) : {};
              } catch {
                cArgs = {};
              }
              if (c.name === "web_search") {
                const q = String(cArgs.query ?? "").trim();
                const maxResults =
                  typeof cArgs.max_results === "number" ? cArgs.max_results : 8;
                const rawSrc = String(cArgs.source ?? "all").toLowerCase().trim();
                const vSrc: VaneSearchSource =
                  rawSrc === "web" ||
                  rawSrc === "social" ||
                  rawSrc === "academic" ||
                  rawSrc === "discussions" ||
                  rawSrc === "code" ||
                  rawSrc === "news"
                    ? rawSrc
                    : "all";
                parallelTasks.push(async () => {
                  preExecutedWebSearch.set(c.id, await runWebSearch(q, maxResults, vSrc));
                });
              } else if (c.name === "scrape_url") {
                const targetUrl = String(cArgs.url ?? "").trim();
                const rawMode = String(cArgs.mode ?? "markdown");
                const mode: "markdown" | "links" | "raw" | "structured" =
                  rawMode === "links" || rawMode === "raw" || rawMode === "structured"
                    ? rawMode
                    : "markdown";
                parallelTasks.push(async () => {
                  preExecutedScrapeUrl.set(c.id, await scrapeWebUrl(targetUrl, mode));
                });
              } else if (c.name === "read_file" && canUseLocalFs) {
                const p = String(
                  cArgs.path ?? cArgs.filePath ?? cArgs.file_path ?? cArgs.filename ?? cArgs.Path ?? ""
                ).trim();
                if (p) {
                  parallelTasks.push(async () => {
                    preExecutedReadFile.set(c.id, readLocalFile(p, currentLocalCwd));
                  });
                }
              } else if (c.name === "list_files" && canUseLocalFs) {
                const rawDir = typeof cArgs.path === "string" ? cArgs.path : undefined;
                parallelTasks.push(async () => {
                  preExecutedListFiles.set(c.id, listLocalEntries(rawDir, currentLocalCwd));
                });
              } else if (c.name === "search_code" && canUseLocalFs) {
                const q = String(cArgs.query ?? "").trim();
                parallelTasks.push(async () => {
                  preExecutedSearchCode.set(
                    c.id,
                    searchCodeInWorkspace(currentLocalCwd, q, {
                      subpath: typeof cArgs.path === "string" ? cArgs.path : undefined,
                      extension: typeof cArgs.extension === "string" ? cArgs.extension : undefined,
                      regex: Boolean(cArgs.regex),
                    })
                  );
                });
              } else if (c.name === "find_symbol" && canUseLocalFs) {
                const sym = String(cArgs.symbol ?? "").trim();
                parallelTasks.push(async () => {
                  preExecutedFindSymbol.set(
                    c.id,
                    findSymbolInWorkspace(
                      currentLocalCwd,
                      sym,
                      typeof cArgs.path === "string" ? cArgs.path : undefined
                    )
                  );
                });
              } else if (c.name === "get_dependency_graph" && canUseLocalFs) {
                const focusFile =
                  typeof cArgs.focus_file === "string" ? cArgs.focus_file : undefined;
                parallelTasks.push(async () => {
                  preExecutedDepGraph.set(c.id, buildDependencyGraph(currentLocalCwd, focusFile));
                });
              } else if (c.name === "repo_map" && canUseLocalFs) {
                const focusQuery =
                  typeof cArgs.focus_query === "string" ? cArgs.focus_query : undefined;
                const subpath = typeof cArgs.subpath === "string" ? cArgs.subpath : undefined;
                const maxTokens =
                  typeof cArgs.max_tokens === "number" ? cArgs.max_tokens : undefined;
                parallelTasks.push(async () => {
                  preExecutedRepoMap.set(
                    c.id,
                    generateRepoMap(currentLocalCwd, { focusQuery, subpath, maxTokens })
                  );
                });
              } else if (c.name === "find_callers" && canUseLocalFs) {
                const sym = String(cArgs.symbol ?? "").trim();
                const fileHint =
                  typeof cArgs.file_hint === "string" ? cArgs.file_hint : undefined;
                const limit = typeof cArgs.limit === "number" ? cArgs.limit : undefined;
                parallelTasks.push(async () => {
                  preExecutedFindCallers.set(
                    c.id,
                    findSymbolCallers(currentLocalCwd, sym, { fileHint, limit })
                  );
                });
              } else if (c.name === "read_symbol" && canUseLocalFs) {
                const sym = String(cArgs.symbol ?? "").trim();
                const fileHint =
                  typeof cArgs.file_hint === "string" ? cArgs.file_hint : undefined;
                const maxLines =
                  typeof cArgs.max_lines === "number" ? cArgs.max_lines : undefined;
                parallelTasks.push(async () => {
                  preExecutedReadSymbol.set(
                    c.id,
                    readSymbolSource(currentLocalCwd, sym, { fileHint, maxLines })
                  );
                });
              } else if (c.name === "lsp_query" && canUseLocalFs) {
                const rawAct = String(cArgs.action ?? "definition");
                const action: "definition" | "references" | "hover" | "diagnostics" =
                  rawAct === "references" || rawAct === "hover" || rawAct === "diagnostics"
                    ? rawAct
                    : "definition";
                const targetPath = String(cArgs.path ?? "").trim();
                parallelTasks.push(async () => {
                  preExecutedLspQuery.set(
                    c.id,
                    await queryLspSymbol({
                      cwd: currentLocalCwd,
                      action,
                      filePath: targetPath,
                      line: typeof cArgs.line === "number" ? cArgs.line : undefined,
                      column: typeof cArgs.column === "number" ? cArgs.column : undefined,
                      symbol: typeof cArgs.symbol === "string" ? cArgs.symbol : undefined,
                    })
                  );
                });
              } else if (c.name === "semantic_code_search" && canUseLocalFs) {
                const q = String(cArgs.query ?? "").trim();
                const subpath = typeof cArgs.subpath === "string" ? cArgs.subpath : undefined;
                const limit = typeof cArgs.limit === "number" ? cArgs.limit : undefined;
                parallelTasks.push(async () => {
                  preExecutedSemanticSearch.set(
                    c.id,
                    semanticCodeSearch(currentLocalCwd, q, { subpath, limit })
                  );
                });
              } else if (c.name === "git_inspect" && canUseLocalFs) {
                const rawMode = String(cArgs.mode ?? "status");
                const mode: "status" | "diff" | "staged" | "log" | "blame" =
                  rawMode === "diff" ||
                  rawMode === "staged" ||
                  rawMode === "log" ||
                  rawMode === "blame"
                    ? rawMode
                    : "status";
                const target = typeof cArgs.target === "string" ? cArgs.target : undefined;
                parallelTasks.push(async () => {
                  preExecutedGitInspect.set(c.id, await runGitInspect(currentLocalCwd, mode, target));
                });
              } else if (c.name === "lsp_diagnostics" && canUseLocalFs) {
                const targetPath = String(cArgs.path ?? "").trim();
                if (targetPath) {
                  parallelTasks.push(async () => {
                    preExecutedLspDiag.set(
                      c.id,
                      await getFileDiagnostics(targetPath, currentLocalCwd)
                    );
                  });
                }
              } else if (c.name === "generate_image" && canUseLocalFs) {
                const imgPrompt = String(cArgs.prompt ?? "").trim();
                const imgSavePath = typeof cArgs.save_path === "string" ? cArgs.save_path.trim() : "";
                const resolvedSaveKey = imgSavePath
                  ? resolveLocalPath(imgSavePath, currentLocalCwd).toLowerCase()
                  : `auto_${c.id}`;
                if (imgPrompt && !seenImageSavePaths.has(resolvedSaveKey)) {
                  seenImageSavePaths.add(resolvedSaveKey);
                  const aspectRatio =
                    cArgs.aspect_ratio === "16:9" ||
                    cArgs.aspect_ratio === "4:3" ||
                    cArgs.aspect_ratio === "1:1" ||
                    cArgs.aspect_ratio === "3:4" ||
                    cArgs.aspect_ratio === "9:16"
                      ? cArgs.aspect_ratio
                      : "16:9";
                  const style =
                    cArgs.style === "editorial" ||
                    cArgs.style === "monochrome" ||
                    cArgs.style === "minimal" ||
                    cArgs.style === "photorealistic" ||
                    cArgs.style === "illustration"
                      ? cArgs.style
                      : undefined;
                  const embedDataUrl = Boolean(cArgs.embed_data_url);
                  parallelTasks.push(async () => {
                    preExecutedGenerateImage.set(
                      c.id,
                      await generateVisualAsset({
                        prompt: imgPrompt,
                        cwd: currentLocalCwd,
                        savePath: imgSavePath || undefined,
                        aspectRatio,
                        style,
                        embedDataUrl,
                      })
                    );
                  });
                }
              } else if (mcpBindingMap.has(c.name) && READONLY_MCP_TOOL_RE.test(c.name)) {
                const binding = mcpBindingMap.get(c.name)!;
                parallelTasks.push(async () => {
                  preExecutedMcp.set(
                    c.id,
                    await callMcpServerTool(
                      binding.server,
                      binding.tool.name,
                      cArgs,
                      binding.tool.inputSchema
                    )
                  );
                });
              }
            }
            if (parallelTasks.length >= 2) {
              await runBoundedParallel(parallelTasks, 6, request.signal);
            }
          }

          traceRecorder.stepsCount += 1;
          traceRecorder.transition("execute_tools");
          const stepToolStartIdx = traceRecorder.getToolCount();
          const pendingSystemNudges: string[] = [];
          for (const call of calls) {
            if (request.signal.aborted) break;
            if (
              !allowedAgentToolNames.has(call.name) ||
              (agentPrefs.localOnlyPrivacyMode && PRIVACY_BLOCKED_WEB_TOOLS.has(call.name))
            ) {
              blockedCallsInStep += 1;
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  ok: false,
                  blocked: true,
                  error: `Tool "${call.name}" is not authorized in this turn.`,
                }),
              });
              continue;
            }
            const toolStartedAt = Date.now();
            if (ACTION_GUARD_TOOLS.has(call.name)) {
              hadActionToolCall = true;
            }
            let args: Record<string, unknown> = {};
            if (call.arguments) {
              const parsedRes = parseLenientJson(call.arguments);
              if (
                parsedRes.ok &&
                parsedRes.value &&
                typeof parsedRes.value === "object" &&
                !Array.isArray(parsedRes.value)
              ) {
                args = parsedRes.value as Record<string, unknown>;
              }
            }

            const resolvedLoopPath =
              canUseLocalFs && typeof args.path === "string" && args.path.trim()
                ? resolveLocalPath(args.path, currentLocalCwd)
                : typeof args.path === "string"
                  ? args.path
                  : undefined;
            const loopCheck = loopBreaker.checkAndRecord(
              call.name,
              call.arguments || "{}",
              resolvedLoopPath
            );
            if (!loopCheck.allowed) {
              const isSoftContextDedupe = Boolean(
                loopCheck.message?.startsWith("ALREADY_IN_CONTEXT:")
              );
              const isSoftPacingBudget =
                loopCheck.reason === "exploration_budget" ||
                loopCheck.reason === "web_budget";
              if (!isSoftContextDedupe && !isSoftPacingBudget) {
                unrecoveredLoopBreaker = true;
              }
              blockedCallsInStep += 1;
              send("tool_call", {
                name: call.name,
                path: typeof args.path === "string" ? args.path : "blocked by loop breaker",
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  blocked: true,
                  reason: loopCheck.reason,
                  error: loopCheck.message,
                }),
              });
              continue;
            }

            if (call.name === "ask_user") {
              const rawQs = Array.isArray(args.questions) ? args.questions : [];
              const normalizedQs: UserQuestionSpec[] = rawQs
                .slice(0, 4)
                .map((q) => {
                  const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
                  const question = String(rec.question ?? "").trim();
                  const options = Array.isArray(rec.options)
                    ? rec.options
                        .map((o) => String(o ?? "").trim())
                        .filter((o) => o.length > 0 && !/^other\b/i.test(o))
                        .slice(0, 6)
                    : [];
                  const isMultiSelect = Boolean(rec.is_multi_select ?? rec.isMultiSelect);
                  return { question, options, isMultiSelect };
                })
                .filter((q) => q.question.length > 0 && q.options.length >= 2);

              if (normalizedQs.length > 0) {
                const existingIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                const qItem: UserQuestionItem = {
                  id: `ask_${call.id}`,
                  kind: "ask_user",
                  questions: normalizedQs,
                  status: "pending",
                };
                if (existingIdx >= 0) collectedToolItems[existingIdx] = qItem;
                else collectedToolItems.push(qItem);
                send("tool_call", {
                  name: "ask_user",
                  path: normalizedQs[0].question.slice(0, 52),
                });
                send("ask_user", qItem);
                emittedInteractiveAskUser = true;
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    displayedInteractiveQuestionDock: true,
                    instruction:
                      "Interactive clickable question dock is now shown above the user's chat input. Give at most 1 short sentence if helpful, then stop and wait for the user to click an option.",
                  }),
                });
              } else {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Provide 1-4 questions each with at least 2 options.",
                  }),
                });
              }
            } else if (call.name === "present_ui_references") {
              let rawOpts: unknown = args.options;
              if (typeof rawOpts === "string") {
                const cleanedOpts = rawOpts
                  .trim()
                  .replace(/^```(?:json)?\s*/i, "")
                  .replace(/\s*```\s*$/i, "");
                const parsed = parseLenientJson(cleanedOpts);
                rawOpts = parsed.ok ? parsed.value : [];
              }
              const optArr = Array.isArray(rawOpts) ? rawOpts : [];
              const normalizedOptions: UiReferenceOption[] = optArr
                .slice(0, 8)
                .map((item, idx) => {
                  const rec = (item && typeof item === "object" ? item : {}) as Record<
                    string,
                    unknown
                  >;
                  const optTitle = String(rec.title ?? "").trim() || `Option ${idx + 1}`;
                  const optSub =
                    typeof rec.subtitle === "string" && rec.subtitle.trim()
                      ? rec.subtitle.trim().slice(0, 140)
                      : undefined;
                  const optBadge =
                    typeof rec.badge === "string" && rec.badge.trim()
                      ? rec.badge.trim().slice(0, 32)
                      : undefined;
                  const rawHtml = String(rec.html ?? "").trim().slice(0, 48_000);
                  return {
                    id: `uiref_opt_${idx + 1}`,
                    title: optTitle.slice(0, 80),
                    ...(optSub ? { subtitle: optSub } : {}),
                    ...(optBadge ? { badge: optBadge } : {}),
                    html: rawHtml,
                  };
                })
                .filter((o) => o.html.length >= 16);

              const showcaseTitle =
                String(args.title ?? "").trim().slice(0, 80) || "UI References";
              const showcaseSummary =
                typeof args.summary === "string" && args.summary.trim()
                  ? args.summary.trim().slice(0, 200)
                  : undefined;

              if (normalizedOptions.length > 0) {
                const uiItem: UiReferenceShowcaseItem = {
                  id: `uiref_${randomUUID().slice(0, 8)}`,
                  kind: "ui_references",
                  title: showcaseTitle,
                  ...(showcaseSummary ? { summary: showcaseSummary } : {}),
                  options: normalizedOptions,
                };
                collectedToolItems.push(uiItem);
                toolsUsed.push("present_ui_references");
                send("tool_call", {
                  name: "present_ui_references",
                  path: showcaseTitle,
                  count: normalizedOptions.length,
                });
                send("ui_references", uiItem);
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    id: uiItem.id,
                    title: showcaseTitle,
                    optionsCount: normalizedOptions.length,
                    instruction:
                      "Interactive live UI references are now displayed in Bitter AI's Preview Studio card. Reply concisely (2-4 lines max) listing the options and inviting the user to click Open Preview and pick their favorite.",
                  }),
                });
              } else {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error:
                      "Provide 2-6 options each containing a title and complete self-contained HTML+CSS string in `html`.",
                  }),
                });
              }
            } else if (call.name === "present_plan") {
              const planTitle = String(args.title ?? "").trim().slice(0, 110);
              const planSummary = String(args.summary ?? "").trim().slice(0, 320);
              let rawPlanSteps: unknown[] = [];
              if (Array.isArray(args.steps)) {
                rawPlanSteps = args.steps;
              } else if (typeof args.steps === "string") {
                const cleanedStepsStr = args.steps
                  .trim()
                  .replace(/^```(?:json)?\s*/i, "")
                  .replace(/\s*```\s*$/i, "");
                const parsedSteps = parseLenientJson(cleanedStepsStr);
                if (parsedSteps.ok && Array.isArray(parsedSteps.value)) {
                  rawPlanSteps = parsedSteps.value;
                } else {
                  rawPlanSteps = args.steps.split(/\r?\n/);
                }
              }
              const normalizedPlanSteps = rawPlanSteps
                .map((s) =>
                  String(s ?? "")
                    .replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "")
                    .trim()
                )
                .filter(Boolean)
                .slice(0, 6);

              if (planTitle && normalizedPlanSteps.length > 0) {
                const detectedLang = detectPlanLanguage(
                  message || `${planTitle} ${planSummary}`
                );
                currentPlanSteps = normalizedPlanSteps.map((t) => ({
                  title: t,
                  status: "pending" as const,
                }));
                syncPlanToClient(false);

                const approvalItem: PlanApprovalItem = {
                  id: `plan_approval_${randomUUID()}`,
                  kind: "plan_approval",
                  status: "pending",
                  trigger: planTrigger ?? "auto",
                  title: planTitle,
                  summary: planSummary || undefined,
                  steps: normalizedPlanSteps,
                  lang: detectedLang,
                };
                for (let idx = collectedToolItems.length - 1; idx >= 0; idx--) {
                  if (collectedToolItems[idx]?.kind === "plan_approval") {
                    collectedToolItems.splice(idx, 1);
                  }
                }
                collectedToolItems.push(approvalItem);
                toolsUsed.push("present_plan");
                send("tool_call", {
                  name: "present_plan",
                  path: planTitle,
                  count: normalizedPlanSteps.length,
                });
                send("plan_approval", approvalItem);
                emittedInteractivePlan = true;
                turnEmittedInteractivePlan = true;

                // Keep compact plain-text copy in DB history so follow-up execution turns have full context
                assistantText = [
                  planTitle,
                  ...(planSummary ? [planSummary] : []),
                  ...normalizedPlanSteps.map((s, i) => `${i + 1}. ${s}`),
                ].join("\n");
                send("replace_text", { text: "" });

                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    id: approvalItem.id,
                    title: planTitle,
                    stepsCount: normalizedPlanSteps.length,
                    status: "displayed_to_user",
                  }),
                });
              } else {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Provide a concise plain-language `title`, 1-sentence `summary`, and 3-6 `steps`.",
                  }),
                });
              }
            } else if (call.name === "update_plan") {
              const rawSteps = Array.isArray(args.steps) ? args.steps : [];
              const normalizedSteps: PlanStep[] = normalizeCommittedPlanSteps(
                rawSteps,
                isPlanMode
              );

              if (normalizedSteps.length > 0) {
                currentPlanSteps = normalizedSteps;
                syncPlanToClient(true);
              }

              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ ok: true, count: normalizedSteps.length }),
              });
            } else if (call.name === "deep_research") {
              const manualScrapeCount = toolsUsed.filter((t) => t === "scrape_url").length;
              if (manualScrapeCount >= 6 && !args.force) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    skippedRedundant: true,
                    message: `You already scraped and verified ${manualScrapeCount} web pages directly in this turn. Synthesize your verified findings now without duplicating deep_research.`,
                  }),
                });
                continue;
              }
              const topic = String(args.topic ?? message).trim();
              const angles = Array.isArray(args.angles)
                ? args.angles.map((a) => String(a ?? "").trim()).filter(Boolean)
                : undefined;
              const rawMode = String(args.mode ?? "").toLowerCase();
              const vaneMode: VaneOptimizationMode | undefined =
                rawMode === "speed" || rawMode === "balanced" || rawMode === "quality"
                  ? rawMode
                  : undefined;
              const validFocus = new Set(["web", "social", "academic", "discussions", "code", "news"]);
              const focusSources = Array.isArray(args.sources)
                ? (args.sources
                    .map((s) => String(s ?? "").toLowerCase().trim())
                    .filter((s) => validFocus.has(s)) as VaneFocusSource[])
                : undefined;
              const maxSources =
                typeof args.max_sources === "number" ? args.max_sources : undefined;
              const depth: 1 | 2 | undefined =
                args.depth === 1 ? 1 : args.depth === 2 ? 2 : undefined;
              const includeLocalDocs = Boolean(args.include_local);
              send("tool_call", {
                name: "deep_research",
                path: topic.slice(0, 64),
              });
              const dr = await runDeepResearch(topic, {
                mode: vaneMode,
                focusSources: focusSources && focusSources.length > 0 ? focusSources : undefined,
                angles,
                maxSources,
                depth,
                localCwd: canUseLocalFs ? currentLocalCwd : undefined,
                includeLocalDocs,
              });
              toolsUsed.push("deep_research");
              if (dr.ok && dr.sources.length > 0) {
                hadDeepResearch = true;
                const researchItem: ResearchSourcesItem = {
                  id: `research_${call.id}`,
                  kind: "research_sources",
                  topic: dr.topic,
                  queriesRun: dr.queriesRun,
                  sources: dr.sources,
                  durationMs: dr.durationMs,
                  depth: dr.depth,
                  localDocsCount: dr.localDocsCount,
                  mode: dr.mode,
                  focusSources: dr.focusSources,
                  followUpQuestions: dr.followUpQuestions,
                };
                collectedToolItems.push(researchItem);
                send("research_sources", researchItem);
              }
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(
                  dr.ok
                    ? {
                        ok: true,
                        mode: dr.mode,
                        focusSources: dr.focusSources,
                        sourceCount: dr.sources.length,
                        queriesRun: dr.queriesRun,
                        instruction:
                          "Synthesize a thorough Bitter Vane Deep Research report citing these sources inline with clickable single-bracket markdown links like `[domain](url)` (never `[[1]](url)` and never bare unopened domain lists).",
                        evidence: dr.evidenceBlock,
                      }
                    : { ok: false, error: dr.error || "Deep research returned no sources." }
                ),
              });
            } else if (call.name === "schedule_automation") {
              const name = String(args.name ?? "Scheduled Routine").trim();
              const prompt = String(args.prompt ?? "").trim();
              const intervalMinutes = Number(args.interval_minutes ?? 60);
              if (!prompt) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ ok: false, error: "prompt is required" }),
                });
              } else {
                const created = createAutomation({
                  name,
                  prompt,
                  intervalMinutes,
                  workspaceCwd: canUseLocalFs ? currentLocalCwd : undefined,
                });
                toolsUsed.push("schedule_automation");
                send("tool_call", {
                  name: "schedule_automation",
                  path: `${created.name} (every ${created.intervalMinutes}m)`,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    automation: created,
                    message:
                      "Scheduled routine created and saved. The user can inspect, run now, pause, or delete it anytime from the Automations tab in the left sidebar.",
                  }),
                });
              }
            } else if (call.name === "web_search") {
              const query = String(args.query ?? "").trim();
              const maxResults =
                typeof args.max_results === "number" ? args.max_results : 8;
              const rawSource = String(args.source ?? "all").toLowerCase().trim();
              const vaneSource: VaneSearchSource =
                rawSource === "web" ||
                rawSource === "social" ||
                rawSource === "academic" ||
                rawSource === "discussions" ||
                rawSource === "code" ||
                rawSource === "news"
                  ? rawSource
                  : "all";
              const searchRes =
                preExecutedWebSearch.get(call.id) ??
                (await runWebSearch(query, maxResults, vaneSource));
              send("tool_call", {
                name: "web_search",
                path: vaneSource !== "all" ? `[${vaneSource}] ${query}` : query,
                count: searchRes.results.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(searchRes),
              });
            } else if (call.name === "scrape_url") {
              const targetUrl = String(args.url ?? "").trim();
              const rawMode = String(args.mode ?? "markdown");
              const mode: "markdown" | "links" | "raw" | "structured" =
                rawMode === "links" || rawMode === "raw" || rawMode === "structured"
                  ? rawMode
                  : "markdown";
              const scrapeRes =
                preExecutedScrapeUrl.get(call.id) ??
                (await scrapeWebUrl(targetUrl, mode));
              send("tool_call", {
                name: "scrape_url",
                path: scrapeRes.url || targetUrl,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(scrapeRes),
              });
            } else if (call.name === "reverse_image_search") {
              const imageUrl = String(args.image_url ?? "").trim();
              const rawLocalPath = String(args.local_path ?? "").trim();
              const maxResults =
                typeof args.max_results === "number" ? args.max_results : 10;
              let resolvedLocalPath: string | undefined;
              if (rawLocalPath && canUseLocalFs) {
                try {
                  resolvedLocalPath = resolveLocalPath(rawLocalPath, currentLocalCwd);
                } catch {
                  resolvedLocalPath = undefined;
                }
              }
              const attachedImage =
                !imageUrl && !resolvedLocalPath
                  ? attachments.find((a) => a.kind === "image" && typeof a.dataUrl === "string")
                  : undefined;
              const imgSearchRes = await reverseImageSearch({
                imageUrl: imageUrl || undefined,
                localImagePath: resolvedLocalPath,
                imageDataUrl: attachedImage?.dataUrl,
                maxResults,
              });
              toolsUsed.push("reverse_image_search");
              send("tool_call", {
                name: "reverse_image_search",
                path: imageUrl || rawLocalPath || attachedImage?.name || "attached image",
                count: imgSearchRes.matches.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(imgSearchRes),
              });
            } else if (call.name === "convert_pdf_to_editable_pptx") {
              const rawInput = String(args.input_pdf ?? "").trim();
              const rawOutput = String(args.output_pptx ?? "").trim();
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to convert local PDF files to PPTX.",
                  }),
                });
              } else {
                const resolvedIn = resolveLocalPath(rawInput, currentLocalCwd);
                const resolvedOut = resolveLocalPath(
                  rawOutput.endsWith(".pptx") ? rawOutput : `${rawOutput}.pptx`,
                  currentLocalCwd
                );
                const maxPages =
                  typeof args.max_pages === "number" ? args.max_pages : 30;
                const cleanWatermark =
                  typeof args.clean_watermark === "boolean" ? args.clean_watermark : true;
                const convRes = convertPdfToVisualEditablePptx(resolvedIn, resolvedOut, {
                  maxPages,
                  cleanCornerWatermark: cleanWatermark,
                });
                toolsUsed.push("convert_pdf_to_editable_pptx");
                send("tool_call", {
                  name: "convert_pdf_to_editable_pptx",
                  path: convRes.outputPptx || resolvedOut,
                  count: convRes.slidesCount,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(convRes),
                });
              }
            } else if (call.name === "inspect_image") {
              const rawPath = String(args.path ?? "").trim();
              const question =
                String(args.question ?? "").trim() ||
                "Describe everything visible in this image in detail, including any text, logos, colors, layout, or errors.";
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    error: "Local filesystem mode is required to read local image files.",
                  }),
                });
              } else {
                const imgRes = readLocalImageAsDataUrl(rawPath, currentLocalCwd);
                send("tool_call", {
                  name: "inspect_image",
                  path: imgRes.resolvedPath,
                });
                if (imgRes.error || !imgRes.dataUrl) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      path: imgRes.resolvedPath,
                      error: imgRes.error || "Failed to load image",
                    }),
                  });
                } else {
                  // Also display the local image directly inside the chat UI when reasonable size
                  if (imgRes.dataUrl.length <= 2_500_000) {
                    const previewItem: ImagePreviewItem = {
                      id: `img_${call.id}`,
                      kind: "image_preview",
                      title: imgRes.resolvedPath.split(/[\\/]/).pop() || rawPath,
                      subtitle: imgRes.resolvedPath,
                      dataUrl: imgRes.dataUrl,
                    };
                    collectedToolItems.push(previewItem);
                    send("image_preview", previewItem);
                  }
                  // Analyze the local image with the verified Vision model chain
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  let visualAnalysis = "";
                  let visionErr = "";
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: 900,
                          messages: [
                            {
                              role: "user",
                              content: [
                                { type: "text", text: question },
                                {
                                  type: "image_url",
                                  image_url: { url: imgRes.dataUrl },
                                },
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(
                      visualAnalysis
                        ? {
                            path: imgRes.resolvedPath,
                            mimeType: imgRes.mimeType,
                            size: imgRes.size,
                            analysis: visualAnalysis,
                          }
                        : {
                            path: imgRes.resolvedPath,
                            error: visionErr || "No vision model available to analyze image",
                          }
                    ),
                  });
                }
              }
            } else if (call.name === "inspect_video") {
              const rawPath = String(args.path ?? "").trim();
              const question =
                String(args.question ?? "").trim() ||
                "Describe the chronological sequence of events, UI states, text, animations, or issues visible across these video keyframes in detail.";
              const maxFrames = typeof args.max_frames === "number" ? args.max_frames : 6;
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to inspect local video files.",
                  }),
                });
              } else {
                const resolvedVideo = resolveLocalPath(rawPath, currentLocalCwd);
                const vRes = extractVideoKeyframes(resolvedVideo, { maxFrames });
                toolsUsed.push("inspect_video");
                send("tool_call", {
                  name: "inspect_video",
                  path: resolvedVideo,
                  count: vRes.frames.length,
                });
                if (!vRes.ok || vRes.frames.length === 0) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      path: resolvedVideo,
                      error: vRes.error || "Failed to extract frames from video",
                    }),
                  });
                } else {
                  const tsSummary = vRes.frames
                    .map((f) => `Frame ${f.index} (${f.timestampLabel})`)
                    .join(", ");
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  let visualAnalysis = "";
                  let visionErr = "";
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: 1100,
                          messages: [
                            {
                              role: "user",
                              content: [
                                {
                                  type: "text",
                                  text: `${question}\n\nVideo metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. Chronological frames attached: ${tsSummary}.`,
                                },
                                ...vRes.frames.map((fr) => ({
                                  type: "image_url" as const,
                                  image_url: { url: fr.dataUrl },
                                })),
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(
                      visualAnalysis
                        ? {
                            ok: true,
                            path: resolvedVideo,
                            durationSec: vRes.durationSec,
                            fps: vRes.fps,
                            resolution: `${vRes.width ?? "?"}x${vRes.height ?? "?"}`,
                            framesSampled: vRes.frames.map((f) => f.timestampLabel),
                            analysis: visualAnalysis,
                          }
                        : {
                            ok: false,
                            path: resolvedVideo,
                            error: visionErr || "No vision model available to analyze video frames",
                          }
                    ),
                  });
                }
              }
            } else if (call.name === "preview_web") {
              const rawTarget = String(args.target ?? "").trim();
              const fullPage = Boolean(args.full_page);
              const desktopOnly = Boolean(args.desktop_only);
              const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 650;
              let rawInteractions: unknown[] = Array.isArray(args.interactions) ? args.interactions : [];
              if (rawInteractions.length === 0 && typeof args.interactions === "string") {
                try {
                  const parsedInt = JSON.parse(args.interactions);
                  if (Array.isArray(parsedInt)) rawInteractions = parsedInt;
                } catch {
                  // Ignore malformed JSON string
                }
              }
              const interactions = rawInteractions
                .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
                .map((it) => {
                  const rawAct = String(it.action ?? it.type ?? it.kind ?? "wait")
                    .trim()
                    .toLowerCase();
                  const normalizedAct:
                    | "click"
                    | "press"
                    | "type"
                    | "wait"
                    | "assert_text"
                    | "assert_selector"
                    | "assert_absent" =
                    rawAct === "click" ||
                    rawAct === "press" ||
                    rawAct === "type" ||
                    rawAct === "wait" ||
                    rawAct === "assert_text" ||
                    rawAct === "assert_selector" ||
                    rawAct === "assert_absent"
                      ? rawAct
                      : "wait";
                  const rawWait =
                    typeof it.wait_ms === "number"
                      ? it.wait_ms
                      : typeof it.waitMs === "number"
                        ? it.waitMs
                        : typeof it.ms === "number"
                          ? it.ms
                          : typeof it.duration === "number"
                            ? it.duration
                            : undefined;
                  return {
                    action: normalizedAct,
                    ...(typeof it.selector === "string" ? { selector: it.selector } : {}),
                    ...(typeof it.key === "string" ? { key: it.key } : {}),
                    ...(typeof it.text === "string"
                      ? { text: it.text }
                      : typeof it.value === "string"
                        ? { text: it.value }
                        : {}),
                    ...(typeof rawWait === "number" ? { waitMs: rawWait } : {}),
                  };
                });
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to render headless browser previews.",
                  }),
                });
              } else {
                const viewports = desktopOnly
                  ? [{ name: "desktop", width: 1440, height: 900, mobile: false }]
                  : [
                      { name: "desktop", width: 1440, height: 900, mobile: false },
                      { name: "mobile", width: 390, height: 844, mobile: true },
                    ];
                const previewRes = await previewWebPage({
                  target: rawTarget,
                  cwd: currentLocalCwd,
                  viewports,
                  fullPage,
                  waitMs,
                  ...(interactions.length > 0 ? { interactions } : {}),
                });
                toolsUsed.push("preview_web");
                send("tool_call", {
                  name: "preview_web",
                  path: previewRes.targetUrl,
                  count: previewRes.viewports.length,
                });
                if (!previewRes.ok) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      targetUrl: previewRes.targetUrl,
                      error: previewRes.error || "Preview failed",
                    }),
                  });
                } else {
                  const isDirectAntigravityVision = (modelUsed || "").startsWith("antigravity::");
                  for (const vp of previewRes.viewports) {
                    const previewItem: ImagePreviewItem = {
                      id: `web_${call.id}_${vp.name}`,
                      kind: "image_preview",
                      title: `${vp.name} (${vp.width}x${vp.height})`,
                      subtitle: vp.screenshotPath,
                      dataUrl: vp.dataUrl,
                      width: vp.width,
                      height: vp.height,
                    };
                    collectedToolItems.push(previewItem);
                    send("image_preview", previewItem);
                    if (isDirectAntigravityVision && vp.dataUrl) {
                      turnDirectVisionImages.push({
                        label: `web_preview_${vp.name}_${vp.width}x${vp.height}`,
                        dataUrl: vp.dataUrl,
                      });
                    }
                  }

                  let visualCritique = "";
                  if (isDirectAntigravityVision) {
                    visualCritique =
                      "Rendered desktop/mobile screenshots are attached directly to this turn. Inspect visual hierarchy, alignment, contrast, and typography directly, then apply fixes via batch edit_file(path, edits=[...]) if any issues remain.";
                  } else if (previewRes.viewports.length > 0) {
                    const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                    for (const vModel of visionCandidates) {
                      try {
                        const { client: visionClient, upstreamModel: visionUpstreamModel } =
                          getClientForModel(vModel);
                        const vResp = await visionClient.chat.completions.create(
                          {
                            model: visionUpstreamModel,
                            max_tokens: 700,
                            messages: [
                              {
                                role: "user",
                                content: [
                                  {
                                    type: "text",
                                    text: "Critique these rendered desktop/mobile screenshots concisely: call out any visual defects (clipped text, overflow, weak contrast, empty wireframe boxes, poor hierarchy, awkward spacing) with exact actionable CSS fixes.",
                                  },
                                  ...previewRes.viewports.map((vp) => ({
                                    type: "image_url" as const,
                                    image_url: { url: vp.dataUrl },
                                  })),
                                ],
                              },
                            ],
                          },
                          { signal: request.signal }
                        );
                        const txt = vResp.choices?.[0]?.message?.content?.trim() || "";
                        if (txt) {
                          visualCritique = txt;
                          break;
                        }
                      } catch {
                        // Try next vision candidate
                      }
                    }
                  }

                  const previewIsClean =
                    previewRes.consoleErrors.length === 0 &&
                    previewRes.pageErrors.length === 0 &&
                    previewRes.viewports.every((vp) => vp.horizontalOverflowPx === 0 && vp.brokenImgCount === 0) &&
                    (!previewRes.interactionAudit || previewRes.interactionAudit.anyStateChanged);
                  const prevCleanCount = previewIsClean
                    ? (cleanPreviewCounts.get(previewRes.targetUrl) ?? 0) + 1
                    : 0;
                  cleanPreviewCounts.set(previewRes.targetUrl, prevCleanCount);
                  const repeatPreviewNudge =
                    prevCleanCount >= 2
                      ? `Verification already passed cleanly ${prevCleanCount} times on ${previewRes.targetUrl} with 0 errors and 0 overflow. Stop calling preview_web again and present your concise final summary now.`
                      : undefined;

                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: true,
                      targetUrl: previewRes.targetUrl,
                      browserUsed: previewRes.browserUsed,
                      elapsedMs: previewRes.elapsedMs,
                      summary: previewRes.summary,
                      consoleErrors: previewRes.consoleErrors,
                      pageErrors: previewRes.pageErrors,
                      viewports: previewRes.viewports.map((vp) => ({
                        name: vp.name,
                        size: `${vp.width}x${vp.height}`,
                        screenshotPath: vp.screenshotPath,
                        scrollWidth: vp.scrollWidth,
                        clientWidth: vp.clientWidth,
                        scrollHeight: vp.scrollHeight,
                        horizontalOverflowPx: vp.horizontalOverflowPx,
                        overflowingElements: vp.overflowingElements,
                        imgCount: vp.imgCount,
                        brokenImgCount: vp.brokenImgCount,
                        svgCount: vp.svgCount,
                        fontsLoaded: vp.fontsLoaded,
                        h1Text: vp.h1Text,
                      })),
                      ...(previewRes.interactionAudit
                        ? { interactionAudit: previewRes.interactionAudit }
                        : {}),
                      ...(repeatPreviewNudge ? { nextStepHint: repeatPreviewNudge } : {}),
                      ...(visualCritique ? { visualCritique } : {}),
                    }),
                  });
                }
              }
            } else if (call.name === "generate_image") {
              const prompt = String(args.prompt ?? "").trim();
              const savePath = typeof args.save_path === "string" ? args.save_path : undefined;
              const aspectRatio =
                args.aspect_ratio === "16:9" ||
                args.aspect_ratio === "4:3" ||
                args.aspect_ratio === "1:1" ||
                args.aspect_ratio === "3:4" ||
                args.aspect_ratio === "9:16"
                  ? args.aspect_ratio
                  : "16:9";
              const style =
                args.style === "editorial" ||
                args.style === "monochrome" ||
                args.style === "minimal" ||
                args.style === "photorealistic" ||
                args.style === "illustration"
                  ? args.style
                  : undefined;
              const embedDataUrl = Boolean(args.embed_data_url);
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to generate and save visual assets.",
                  }),
                });
              } else {
                const imgOut =
                  preExecutedGenerateImage.get(call.id) ??
                  (await generateVisualAsset({
                    prompt,
                    cwd: currentLocalCwd,
                    savePath,
                    aspectRatio,
                    style,
                    embedDataUrl,
                  }));
                toolsUsed.push("generate_image");
                send("tool_call", {
                  name: "generate_image",
                  path: imgOut.savedPath || savePath || prompt.slice(0, 60),
                });
                if (imgOut.ok && imgOut.savedPath) {
                  try {
                    const previewDataUrl =
                      imgOut.dataUrl ||
                      `data:${imgOut.mimeType || "image/jpeg"};base64,${fs.readFileSync(imgOut.savedPath).toString("base64")}`;
                    if (previewDataUrl.length < 1_400_000) {
                      const previewItem: ImagePreviewItem = {
                        id: `gen_${call.id}`,
                        kind: "image_preview",
                        title: imgOut.relativePath || path.basename(imgOut.savedPath),
                        subtitle: `${imgOut.provider}${imgOut.attribution ? ` · ${imgOut.attribution}` : ""}`,
                        dataUrl: previewDataUrl,
                      };
                      collectedToolItems.push(previewItem);
                      send("image_preview", previewItem);
                    }
                  } catch {
                    // Skip preview emit on huge image
                  }
                }
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(imgOut),
                });
              }
            } else if (call.name === "manage_dev_server") {
              const action = String(args.action ?? "list");
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: "Local desktop mode is required to manage background dev servers.",
                  }),
                });
              } else {
                toolsUsed.push("manage_dev_server");
                if (action === "start") {
                  const cmd = String(args.command ?? "").trim();
                  const port = typeof args.port === "number" ? args.port : undefined;
                  const readyUrl = typeof args.ready_url === "string" ? args.ready_url : undefined;
                  const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 14_000;
                  const startRes = await startDevServer({
                    command: cmd,
                    cwd: currentLocalCwd,
                    port,
                    readyUrl,
                    waitMs,
                  });
                  send("tool_call", {
                    name: "manage_dev_server",
                    path: startRes.url || cmd,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(startRes),
                  });
                } else if (action === "list") {
                  const servers = listDevServers();
                  send("tool_call", { name: "manage_dev_server", count: servers.length });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({ ok: true, servers }),
                  });
                } else if (action === "logs" || action === "status") {
                  const serverId = String(args.server_id ?? "").trim();
                  const tailLines = typeof args.tail_lines === "number" ? args.tail_lines : 50;
                  const logRes = getDevServerLogs(serverId, tailLines);
                  send("tool_call", { name: "manage_dev_server", path: serverId });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(logRes),
                  });
                } else if (action === "stop") {
                  const serverId = String(args.server_id ?? "").trim();
                  const stopRes = stopDevServer(serverId);
                  send("tool_call", { name: "manage_dev_server", path: serverId });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(stopRes),
                  });
                } else {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({ ok: false, error: `Unknown manage_dev_server action: ${action}` }),
                  });
                }
              }
            } else if (call.name === "list_files") {
              if (canUseLocalFs) {
                const rawDir = typeof args.path === "string" ? args.path : undefined;
                const listed =
                  preExecutedListFiles.get(call.id) ??
                  listLocalEntries(rawDir, currentLocalCwd);
                send("tool_call", {
                  name: "list_files",
                  path: listed.resolvedDir,
                  count: listed.entries.length,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: listed.error
                    ? `Error: ${listed.error}`
                    : JSON.stringify({
                        directory: listed.resolvedDir,
                        entries: listed.entries,
                      }),
                });
              } else {
                const list = Array.from(fileMap.keys());
                send("tool_call", { name: "list_files", count: list.length });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ files: list }),
                });
              }
            } else if (call.name === "read_file") {
              const rawPath = String(
                args.path ?? args.filePath ?? args.file_path ?? args.filename ?? args.Path ?? ""
              ).trim();
              const parseLineArg = (v: unknown): number | undefined => {
                if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
                if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) {
                  const n = Number(v.trim());
                  if (Number.isFinite(n) && n >= 1) return Math.floor(n);
                }
                return undefined;
              };
              const startLine = parseLineArg(
                args.start_line ?? args.startLine ?? args.StartLine
              );
              const endLine = parseLineArg(
                args.end_line ?? args.endLine ?? args.EndLine
              );
              let resultText = "";
              const activeFullToolCallIds = collectUncompactedToolCallIds(
                chatMessages as unknown as Array<{ role?: string; tool_call_id?: string; content?: unknown }>
              );
              if (canUseLocalFs) {
                const readRes =
                  preExecutedReadFile.get(call.id) ??
                  readLocalFile(rawPath, currentLocalCwd);
                if (!readRes.error) {
                  fileTimeTracker.recordRead(readRes.resolvedPath);
                  const dedup = fileReadDedupCache.checkAndRecord({
                    filePath: readRes.resolvedPath,
                    startLine,
                    endLine,
                    content: readRes.content ?? "",
                    step,
                    toolCallId: call.id,
                    activeFullToolCallIds,
                  });
                  resultText = dedup.hit && dedup.stub
                    ? dedup.stub
                    : formatFileWithHashAnchors(readRes.content ?? "", startLine, endLine, {
                        maxUnslicedLines: 450,
                        maxSliceLines: 600,
                        includeHeader: true,
                      });
                } else {
                  resultText = JSON.stringify({
                    ok: false,
                    path: readRes.resolvedPath,
                    error: readRes.error || "Failed to read file",
                  });
                }
              } else {
                try {
                  const norm = normalizeWorkspacePath(rawPath);
                  const content = fileMap.get(norm);
                  if (content !== undefined) {
                    const dedup = fileReadDedupCache.checkAndRecord({
                      filePath: norm,
                      startLine,
                      endLine,
                      content,
                      step,
                      toolCallId: call.id,
                      activeFullToolCallIds,
                    });
                    resultText = dedup.hit && dedup.stub
                      ? dedup.stub
                      : formatFileWithHashAnchors(content, startLine, endLine, {
                          maxUnslicedLines: 450,
                          maxSliceLines: 600,
                          includeHeader: true,
                        });
                  } else {
                    resultText = JSON.stringify({
                      ok: false,
                      path: norm,
                      error: `File not found: ${norm}`,
                    });
                  }
                } catch {
                  resultText = JSON.stringify({
                    ok: false,
                    path: rawPath,
                    error: "Invalid file path",
                  });
                }
              }
              send("tool_call", { name: "read_file", path: rawPath });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: resultText,
              });
            } else if (call.name === "search_code") {
              const q = String(args.query ?? "").trim();
              if (!canUseLocalFs) {
                const hits = Array.from(fileMap.entries())
                  .filter(([, content]) => content.toLowerCase().includes(q.toLowerCase()))
                  .map(([p]) => p);
                send("tool_call", { name: "search_code", path: q, count: hits.length });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ query: q, matchingFiles: hits }),
                });
              } else {
                const res =
                  preExecutedSearchCode.get(call.id) ??
                  searchCodeInWorkspace(currentLocalCwd, q, {
                    subpath: typeof args.path === "string" ? args.path : undefined,
                    extension: typeof args.extension === "string" ? args.extension : undefined,
                    regex: Boolean(args.regex),
                  });
                send("tool_call", {
                  name: "search_code",
                  path: q,
                  count: res.matches.length,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(res),
                });
              }
            } else if (call.name === "find_symbol") {
              const sym = String(args.symbol ?? "").trim();
              const res = canUseLocalFs
                ? (preExecutedFindSymbol.get(call.id) ??
                  findSymbolInWorkspace(
                    currentLocalCwd,
                    sym,
                    typeof args.path === "string" ? args.path : undefined
                  ))
                : { symbol: sym, definitions: [], references: [], filesScanned: 0, error: "Requires local desktop mode" };
              send("tool_call", {
                name: "find_symbol",
                path: sym,
                count: res.definitions.length + res.references.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "repo_map") {
              const focusQuery =
                typeof args.focus_query === "string" ? args.focus_query : undefined;
              const subpath = typeof args.subpath === "string" ? args.subpath : undefined;
              const maxTokens =
                typeof args.max_tokens === "number" ? args.max_tokens : undefined;
              const res = canUseLocalFs
                ? (preExecutedRepoMap.get(call.id) ??
                  generateRepoMap(currentLocalCwd, { focusQuery, subpath, maxTokens }))
                : {
                    ok: false,
                    root: "",
                    stats: { totalFiles: 0, totalSymbols: 0, totalEdges: 0, durationMs: 0 },
                    topDirectories: [],
                    rankedFiles: [],
                    formattedMap: "Requires local desktop mode.",
                  };
              send("tool_call", {
                name: "repo_map",
                path: subpath || focusQuery || `${res.stats.totalFiles} files`,
                count: res.stats.totalSymbols,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: res.ok ? res.formattedMap : JSON.stringify(res),
              });
            } else if (call.name === "find_callers") {
              const sym = String(args.symbol ?? "").trim();
              const fileHint =
                typeof args.file_hint === "string" ? args.file_hint : undefined;
              const limit = typeof args.limit === "number" ? args.limit : undefined;
              const res = canUseLocalFs
                ? (preExecutedFindCallers.get(call.id) ??
                  findSymbolCallers(currentLocalCwd, sym, { fileHint, limit }))
                : {
                    ok: false,
                    symbol: sym,
                    definitions: [],
                    callers: [],
                    totalCallers: 0,
                    stats: { totalFiles: 0, totalSymbols: 0, durationMs: 0 },
                    error: "Requires local desktop mode.",
                  };
              send("tool_call", {
                name: "find_callers",
                path: sym,
                count: res.definitions.length + res.callers.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "read_symbol") {
              const sym = String(args.symbol ?? "").trim();
              const fileHint =
                typeof args.file_hint === "string" ? args.file_hint : undefined;
              const maxLines =
                typeof args.max_lines === "number" ? args.max_lines : undefined;
              const res = canUseLocalFs
                ? (preExecutedReadSymbol.get(call.id) ??
                  readSymbolSource(currentLocalCwd, sym, { fileHint, maxLines }))
                : { ok: false, symbol: sym, error: "Requires local desktop mode." };
              if (res.ok && res.resolvedPath) {
                fileTimeTracker.recordRead(res.resolvedPath);
              }
              send("tool_call", {
                name: "read_symbol",
                path: res.file ? `${res.file}:${res.startLine}-${res.endLine} (${sym})` : sym,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: res.ok
                  ? JSON.stringify({
                      ok: true,
                      file: res.file,
                      qualifiedName: res.qualifiedName,
                      kind: res.kind,
                      lines: `${res.startLine}-${res.endLine}`,
                      code: res.code,
                      ...(res.otherMatches ? { otherMatches: res.otherMatches } : {}),
                    })
                  : JSON.stringify(res),
              });
            } else if (call.name === "lsp_query") {
              const rawAct = String(args.action ?? "definition");
              const action: "definition" | "references" | "hover" | "diagnostics" =
                rawAct === "references" || rawAct === "hover" || rawAct === "diagnostics"
                  ? rawAct
                  : "definition";
              const targetPath = String(args.path ?? "").trim();
              const sym = typeof args.symbol === "string" ? args.symbol.trim() : undefined;
              const res = canUseLocalFs
                ? (preExecutedLspQuery.get(call.id) ??
                  (await queryLspSymbol({
                    cwd: currentLocalCwd,
                    action,
                    filePath: targetPath,
                    line: typeof args.line === "number" ? args.line : undefined,
                    column: typeof args.column === "number" ? args.column : undefined,
                    symbol: sym,
                  })))
                : {
                    ok: false,
                    engine: "ast-fallback" as const,
                    action,
                    file: targetPath,
                    durationMs: 0,
                    error: "Requires local desktop mode.",
                  };
              send("tool_call", {
                name: "lsp_query",
                path: `${action}: ${sym || targetPath}`,
                count: res.locations?.length ?? res.diagnostics?.length ?? 0,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "semantic_code_search") {
              const q = String(args.query ?? "").trim();
              const subpath = typeof args.subpath === "string" ? args.subpath : undefined;
              const limit = typeof args.limit === "number" ? args.limit : 8;
              const res = canUseLocalFs
                ? (preExecutedSemanticSearch.get(call.id) ??
                  semanticCodeSearch(currentLocalCwd, q, { subpath, limit }))
                : {
                    ok: false,
                    query: q,
                    expandedConcepts: [],
                    matches: [],
                    stats: { totalChunks: 0, indexedNow: 0, durationMs: 0 },
                    error: "Requires local desktop mode.",
                  };
              send("tool_call", {
                name: "semantic_code_search",
                path: q.slice(0, 60),
                count: res.matches.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "get_dependency_graph") {
              const focusFile =
                typeof args.focus_file === "string" ? args.focus_file : undefined;
              const res = canUseLocalFs
                ? (preExecutedDepGraph.get(call.id) ??
                  buildDependencyGraph(currentLocalCwd, focusFile))
                : { root: "", totalFiles: 0, totalEdges: 0, topHubs: [], circularDeps: [] };
              send("tool_call", {
                name: "get_dependency_graph",
                path: focusFile || `${res.totalFiles} files`,
                count: res.totalEdges,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "git_inspect") {
              const rawMode = String(args.mode ?? "status");
              const mode: "status" | "diff" | "staged" | "log" | "blame" =
                rawMode === "diff" ||
                rawMode === "staged" ||
                rawMode === "log" ||
                rawMode === "blame"
                  ? rawMode
                  : "status";
              const target = typeof args.target === "string" ? args.target : undefined;
              const res = canUseLocalFs
                ? (preExecutedGitInspect.get(call.id) ??
                  (await runGitInspect(currentLocalCwd, mode, target)))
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
            } else if (call.name === "git_action") {
              const rawAction = String(args.action ?? "stage");
              const action: "stage" | "unstage" | "commit" | "branch" =
                rawAction === "unstage" || rawAction === "commit" || rawAction === "branch"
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
                  send("command_request", { ...cmdReq, cwd: currentLocalCwd });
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
                const res = await runGitAction(currentLocalCwd, action, {
                  files: Array.isArray(args.files) ? args.files.map(String) : undefined,
                  message: typeof args.message === "string" ? args.message : undefined,
                  branchName: typeof args.branch_name === "string" ? args.branch_name : undefined,
                });
                send("tool_call", { name: "git_action", path: res.command });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(res),
                });
              }
            } else if (call.name === "run_verification") {
              const rawKind = String(args.kind ?? "auto");
              const kind: "auto" | "typecheck" | "lint" | "test" | "build" =
                rawKind === "typecheck" ||
                rawKind === "lint" ||
                rawKind === "test" ||
                rawKind === "build"
                  ? rawKind
                  : "auto";
              const res = canUseLocalFs
                ? await runProjectVerification(currentLocalCwd, kind)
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
              hadVerification = true;
              lastVerificationFailed = res.exitCode !== 0;
              if (res.exitCode === 0) {
                unrecoveredLoopBreaker = false;
                unrecoveredStuckDetector = false;
                unrecoveredTestStuckDetector = false;
              }
              toolsUsed.push("run_verification");
              send("tool_call", { name: "run_verification", path: res.command || kind });
              send("command_request", { ...verReq, cwd: currentLocalCwd });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "list_checkpoints") {
              send("tool_call", { name: "list_checkpoints", path: currentLocalCwd });
              const checkpoints = canUseLocalFs
                ? await listWorkspaceCheckpoints(currentLocalCwd)
                : [];
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  ok: canUseLocalFs,
                  cwd: currentLocalCwd,
                  checkpoints,
                }),
              });
            } else if (call.name === "rollback_checkpoint") {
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
                  cwd: currentLocalCwd,
                  checkpointId: requestedCpId,
                });
                toolsUsed.push("rollback_checkpoint");
                hadVerification = true;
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
            } else if (call.name === "edit_file") {
              const rawPath = String(
                args.path ??
                  args.filePath ??
                  args.file_path ??
                  args.filepath ??
                  args.target_file ??
                  args.targetFile ??
                  args.filename ??
                  args.file ??
                  args.Path ??
                  ""
              ).trim();
              let rawEdits: unknown[] | null = Array.isArray(args.edits) ? args.edits : null;
              if (!rawEdits && typeof args.edits === "string") {
                try {
                  const parsedEditsStr = JSON.parse(args.edits);
                  if (Array.isArray(parsedEditsStr)) rawEdits = parsedEditsStr;
                } catch {
                  // Ignore malformed JSON string
                }
              }
              const target = String(args.target ?? args.old_string ?? args.oldString ?? "");
              const replacement = String(args.replacement ?? args.new_string ?? args.newString ?? "");
              const replaceAll = Boolean(args.replace_all ?? args.replaceAll);
              const startAnchor = String(args.start_anchor ?? args.startAnchor ?? "").trim();
              const endAnchor = String(args.end_anchor ?? args.endAnchor ?? "").trim();
              const insertAfter = String(args.insert_after ?? args.insertAfter ?? "").trim();
              if (!canUseLocalFs) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({ applied: false, error: "Use write_file in cloud workspace mode." }),
                });
              } else if (!rawPath) {
                send("tool_call", { name: "edit_file", path: "(missing path)" });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    applied: false,
                    error: "Missing required 'path' parameter. Provide the exact file path to edit.",
                  }),
                });
              } else {
                const resolvedEditPath = resolveLocalPath(rawPath, currentLocalCwd);
                const freshness = fileTimeTracker.checkFreshness(resolvedEditPath);
                if (!freshness.fresh) {
                  send("tool_call", { name: "edit_file", path: resolvedEditPath });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(
                      withToolRecovery("edit_file", args, {
                        applied: false,
                        stale: true,
                        path: resolvedEditPath,
                        error: freshness.reason,
                      })
                    ),
                  });
                  continue;
                }
                await recordFileCheckpointSnapshot({
                  checkpointId: turnCheckpointId,
                  cwd: currentLocalCwd,
                  targetPath: resolvedEditPath,
                  label: "Auto snapshot before edit_file",
                });
                const editRes =
                  rawEdits && rawEdits.length > 0
                    ? editLocalFileBatch(
                        rawPath,
                        rawEdits.map((item: unknown) => {
                          const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
                          const sAnc = String(rec.start_anchor ?? rec.startAnchor ?? "").trim();
                          const eAnc = String(rec.end_anchor ?? rec.endAnchor ?? "").trim();
                          const insAnc = String(rec.insert_after ?? rec.insertAfter ?? "").trim();
                          return {
                            ...(sAnc ? { start_anchor: sAnc } : {}),
                            ...(eAnc ? { end_anchor: eAnc } : {}),
                            ...(insAnc ? { insert_after: insAnc } : {}),
                            target: String(
                              rec.target ?? rec.Target ?? rec.old_string ?? rec.oldString ?? rec.find ?? ""
                            ),
                            replacement: String(
                              rec.replacement ?? rec.Replacement ?? rec.new_string ?? rec.newString ?? rec.replace ?? ""
                            ),
                            replaceAll: Boolean(rec.replace_all ?? rec.replaceAll),
                          };
                        }),
                        currentLocalCwd
                      )
                    : startAnchor || insertAfter
                      ? editLocalFileBatch(
                          rawPath,
                          [
                            {
                              ...(startAnchor ? { start_anchor: startAnchor } : {}),
                              ...(endAnchor ? { end_anchor: endAnchor } : {}),
                              ...(insertAfter ? { insert_after: insertAfter } : {}),
                              replacement,
                            },
                          ],
                          currentLocalCwd
                        )
                      : editLocalFileSurgical(
                          rawPath,
                          target,
                          replacement,
                          currentLocalCwd,
                          replaceAll
                        );
                if (editRes.ok) {
                  cleanPreviewCounts.clear();
                  fileTimeTracker.recordWrite(editRes.resolvedPath);
                  fileReadDedupCache.invalidatePath(editRes.resolvedPath);
                  const proposal: FileProposal = {
                    id: call.id,
                    kind: "write_file",
                    path: editRes.resolvedPath,
                    originalContent: editRes.originalContent,
                    proposedContent: editRes.proposedContent,
                    status: "applied",
                  };
                  collectedToolItems.push(proposal);
                  hadFileEdits = true;
                  toolsUsed.push("edit_file");
                  send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
                  send("proposal", proposal);
                } else {
                  send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
                }
                const editQualityWarnings = editRes.ok
                  ? scanProposedCodeQuality(editRes.resolvedPath, editRes.proposedContent)
                  : [];
                if (editRes.ok) {
                  invalidateDiagnosticsCache(editRes.resolvedPath, currentLocalCwd);
                  reindexFileInCodeGraph(currentLocalCwd, editRes.resolvedPath);
                }
                const editDiagnostics = editRes.ok
                  ? await getFileDiagnostics(editRes.resolvedPath, currentLocalCwd)
                  : null;
                const editReflection = strategyTracker.record(
                  "edit_file",
                  editRes.resolvedPath,
                  editRes.ok,
                  editRes.error
                );
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(
                    editRes.ok
                      ? {
                          applied: true,
                          path: editRes.resolvedPath,
                          replacementsCount: editRes.replacementsCount,
                          ...(editRes.matchStrategy ? { matchStrategy: editRes.matchStrategy } : {}),
                          ...(editRes.editPreview ? { editPreview: editRes.editPreview } : {}),
                          ...(editQualityWarnings.length > 0
                            ? { qualityWarnings: editQualityWarnings }
                            : {}),
                          ...(editDiagnostics && editDiagnostics.diagnostics.length > 0
                            ? {
                                diagnostics: editDiagnostics.diagnostics,
                                diagnosticsSummary: editDiagnostics.summary,
                              }
                            : {}),
                        }
                      : {
                          applied: false,
                          path: editRes.resolvedPath,
                          error: editRes.error,
                        }
                  ),
                });
                if (editReflection) {
                  pendingSystemNudges.push(editReflection);
                }
              }
            } else if (call.name === "write_file") {
              const rawPath = String(
                args.path ?? args.filePath ?? args.file_path ?? args.filename ?? args.Path ?? ""
              ).trim();
              const proposedContent = String(args.content ?? args.Content ?? "");
              let finalPath = rawPath;
              let originalContent = "";
              let writeError: string | null = null;

              const normalizedWriteCheck = rawPath.replace(/\\/g, "/").toLowerCase();
              const isAntigravityBrainArtifact =
                /\/\.gemini\/[^/]+\/brain\//i.test(normalizedWriteCheck) ||
                (/(?:^|\/)(?:implementation_plan|walkthrough)\.md$/i.test(normalizedWriteCheck) &&
                  !/\b(implementation_plan|walkthrough)\b/i.test(message));

              if (!rawPath) {
                writeError =
                  "Missing file path: pass a concrete filename in 'path' (e.g. 'script.lua'), not an empty string or folder.";
              } else if (isAntigravityBrainArtifact) {
                writeError = `BLOCKED: Do NOT write Antigravity brain artifacts (${rawPath}). Directly create the actual requested project files inside the active workspace (${currentLocalCwd}) NOW.`;
              } else if (canUseLocalFs) {
                finalPath = resolveLocalPath(rawPath, currentLocalCwd);
                let isExistingDir = false;
                try {
                  isExistingDir = fs.existsSync(finalPath) && fs.statSync(finalPath).isDirectory();
                } catch {
                  isExistingDir = false;
                }
                if (isExistingDir) {
                  writeError = `Path '${finalPath}' is a directory, not a file. Specify a concrete filename inside it (e.g. '${path.join(finalPath, "script.lua")}').`;
                } else {
                  const existing = readLocalFile(finalPath, currentLocalCwd);
                  originalContent = existing.content ?? "";
                  const isScaffoldBoilerplate =
                    /Get started by editing|nextjs\.org\/docs|create-next-app|Vite \+ React|Edit <code>src\/App/i.test(
                      originalContent
                    );
                  const overwriteCheck = isScaffoldBoilerplate
                    ? { allowed: true }
                    : validateDestructiveOverwrite({
                        targetPath: finalPath,
                        existingContent: originalContent,
                        proposedContent,
                      });
                  const normWriteKey = finalPath.toLowerCase();
                  const priorWritesToPath = writeFileCountByPath.get(normWriteKey) ?? 0;
                  const fullRewriteCheck =
                    isScaffoldBoilerplate || !overwriteCheck.allowed
                      ? { allowed: true }
                      : validateFullFileRewriteGuard({
                          targetPath: finalPath,
                          existingContent: originalContent,
                          proposedContent,
                          priorWritesToPath,
                          wasReadInTurn: fileTimeTracker.hasRead(finalPath),
                        });
                  if (!overwriteCheck.allowed) {
                    writeError =
                      overwriteCheck.reason ??
                      "Destructive overwrite blocked; use edit_file for existing files.";
                  } else if (!fullRewriteCheck.allowed) {
                    writeError =
                      fullRewriteCheck.reason ??
                      "Use edit_file for surgical edits to existing large files.";
                  } else {
                    await recordFileCheckpointSnapshot({
                      checkpointId: turnCheckpointId,
                      cwd: currentLocalCwd,
                      targetPath: finalPath,
                      label: "Auto snapshot before write_file",
                    });
                    try {
                      finalPath = writeLocalFile(finalPath, proposedContent, currentLocalCwd);
                      writeFileCountByPath.set(normWriteKey, priorWritesToPath + 1);
                    } catch (err) {
                      writeError = err instanceof Error ? err.message : "Gagal menulis file lokal";
                    }
                  }
                }
              } else {
                try {
                  finalPath = normalizeWorkspacePath(rawPath);
                  originalContent = fileMap.get(finalPath) ?? "";
                  const overwriteCheck = validateDestructiveOverwrite({
                    targetPath: finalPath,
                    existingContent: originalContent,
                    proposedContent,
                  });
                  if (!overwriteCheck.allowed) {
                    writeError =
                      overwriteCheck.reason ??
                      "Destructive overwrite blocked; use edit_file for existing files.";
                  } else {
                    await persistWorkspaceFile(
                      auth.db,
                      auth.userId,
                      activeWorkspaceId,
                      finalPath,
                      proposedContent
                    );
                    fileMap.set(finalPath, proposedContent);
                  }
                } catch (err) {
                  writeError = err instanceof Error ? err.message : "Gagal menyimpan file";
                }
              }

              const proposal: FileProposal = {
                id: call.id,
                kind: "write_file",
                path: finalPath,
                originalContent,
                proposedContent,
                status: writeError ? "rejected" : "applied",
              };
              if (!writeError) {
                cleanPreviewCounts.clear();
                hadFileEdits = true;
                toolsUsed.push("write_file");
                if (canUseLocalFs) {
                  fileTimeTracker.recordWrite(finalPath);
                  fileReadDedupCache.invalidatePath(finalPath);
                }
              }
              collectedToolItems.push(proposal);
              send("tool_call", { name: "write_file", path: finalPath });
              send("proposal", proposal);
              const writeQualityWarnings = !writeError
                ? scanProposedCodeQuality(finalPath, proposedContent)
                : [];
              if (!writeError && canUseLocalFs) {
                invalidateDiagnosticsCache(finalPath, currentLocalCwd);
                reindexFileInCodeGraph(currentLocalCwd, finalPath);
              }
              const writeDiagnostics =
                !writeError && canUseLocalFs
                  ? await getFileDiagnostics(finalPath, currentLocalCwd)
                  : null;
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(
                  writeError
                    ? { applied: false, path: finalPath, error: writeError }
                    : {
                        applied: true,
                        path: finalPath,
                        ...(writeQualityWarnings.length > 0
                          ? { qualityWarnings: writeQualityWarnings }
                          : {}),
                        ...(writeDiagnostics && writeDiagnostics.diagnostics.length > 0
                          ? {
                              diagnostics: writeDiagnostics.diagnostics,
                              diagnosticsSummary: writeDiagnostics.summary,
                            }
                          : {}),
                      }
                ),
              });
            } else if (call.name === "run_command") {
              const command = String(
                args.command ?? args.CommandLine ?? args.cmd ?? args.script ?? ""
              ).trim();

              // Reject malformed empty run_command calls cleanly as schema validation feedback
              // instead of emitting a bogus security-denied `exitCode: 126` command card.
              if (!command) {
                blockedCallsInStep += 1;
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    executed: false,
                    invalidArguments: true,
                    error:
                      'Invalid run_command arguments: missing non-empty "command" string. Pass {"command": "<PowerShell command>"} or use web_search/scrape_url/read_file.',
                  }),
                });
                continue;
              }

              const safeCommand = redactSecrets(command, knownSecrets);
              const check = isLocalMode
                ? evaluateLocalCommandPolicy(command)
                : evaluateCommandPolicy(command);

              if (!check.allowed) {
                const blockedReq: CommandRequest = {
                  id: call.id,
                  kind: "run_command",
                  command: safeCommand,
                  allowed: false,
                  reason: check.reason,
                  output: check.reason ?? "Command blocked.",
                  exitCode: 126,
                  status: "denied",
                };
                collectedToolItems.push(blockedReq);
                send("command_request", blockedReq);
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    executed: false,
                    blocked: true,
                    reason: check.reason,
                  }),
                });
              } else {
                let output = "";
                let exitCode = 0;

                if (canUseLocalFs) {
                  const explicitTimeoutMs =
                    typeof args.timeout_ms === "number" ? args.timeout_ms : undefined;
                  const rawSandbox = String(args.sandbox ?? "local").toLowerCase();
                  const sandboxMode: SandboxMode =
                    rawSandbox === "docker" || rawSandbox === "wsl" || rawSandbox === "auto"
                      ? rawSandbox
                      : "local";
                  const res =
                    sandboxMode !== "local"
                      ? await executeSandboxedCommand(command, currentLocalCwd, {
                          sandbox: sandboxMode,
                          timeoutMs: explicitTimeoutMs,
                          signal: request.signal,
                        })
                      : await executeLocalShellCommand(command, currentLocalCwd, {
                          timeoutMs: explicitTimeoutMs,
                          signal: request.signal,
                        });
                  output = res.output;
                  exitCode = res.exitCode;
                  currentLocalCwd = res.cwd;
                } else {
                  const filesList = Array.from(fileMap.entries()).map(([p, c]) => ({
                    path: p,
                    content: c,
                  }));
                  const res = executeWorkspaceCommand(workspaceName, command, filesList);
                  output = res.output;
                  exitCode = res.exitCode;
                }

                const safeOutput = redactSecrets(output, knownSecrets);
                const executedReq: CommandRequest = {
                  id: call.id,
                  kind: "run_command",
                  command: safeCommand,
                  allowed: true,
                  output: safeOutput,
                  exitCode,
                  status: "executed",
                };
                collectedToolItems.push(executedReq);
                const isVerifyOrTestCmd =
                  /\b(node\s+--test|npm test|npm run test|npx\b.*tsc|npm run lint|vitest|jest|pytest|runtests\.py|python(?:3)?\s+-m\s+(?:unittest|pytest)|cargo (?:check|test)|go test|gradlew(?:\.bat)?\s+(?:test|check|build)|mvn\s+(?:test|verify))\b/i.test(
                    command
                  );
                let tournamentEscalationHint: string | undefined;
                let testDigestBlock: string | undefined;
                let stuckDirective: string | undefined;
                if (isVerifyOrTestCmd) {
                  const parsedDigest = parseTestFailureDigest(
                    safeCommand,
                    safeOutput,
                    exitCode,
                    canUseLocalFs ? currentLocalCwd : undefined
                  );
                  if (parsedDigest) {
                    const { delta, stuck } = stuckDetector.recordTestDigest(parsedDigest);
                    if (exitCode !== 0 || delta.newRegressions.length > 0) {
                      testDigestBlock = formatTestFailureDigestBlock(parsedDigest, delta);
                    }
                    if (stuck.stuck && stuck.directive) {
                      unrecoveredStuckDetector = true;
                      unrecoveredTestStuckDetector = true;
                      stuckDirective = stuck.directive;
                      traceRecorder.recordGuard(`stuck_detector:${stuck.kind || "test"}`);
                      send("intelligence_event", {
                        kind: stuck.severity === "escalate_tournament" ? "tournament" : "critic",
                        label:
                          stuck.kind === "regression_spiral"
                            ? "Stuck: Regression Spiral"
                            : "Stuck: Test Stall",
                        detail: stuck.reason,
                      });
                    }
                  }
                  if (exitCode === 0) {
                    hadVerification = true;
                    lastVerificationFailed = false;
                    unrecoveredLoopBreaker = false;
                    unrecoveredStuckDetector = false;
                    unrecoveredTestStuckDetector = false;
                    consecutivePostEditTestFailures = 0;
                  } else {
                    lastVerificationFailed = true;
                    if (hadFileEdits) {
                      consecutivePostEditTestFailures += 1;
                      const isGitWorkspace =
                        canUseLocalFs && fs.existsSync(path.join(currentLocalCwd, ".git"));
                      if (
                        shouldAutoEscalateToTournament({
                          consecutiveVerifyFailures: consecutivePostEditTestFailures,
                          alreadyEscalated: tournamentEscalationSuggested,
                          isGitRepo: isGitWorkspace,
                          isLocalMode: canUseLocalFs,
                          isPlanMode,
                          isDesktopControlTurn,
                          hadFileEdits,
                        })
                      ) {
                        tournamentEscalationSuggested = true;
                        tournamentEscalationHint =
                          `[AUTO-ESCALATION] Tests failed ${consecutivePostEditTestFailures} consecutive times after edits. Instead of repeating single-model guesses, call solve_with_tournament(problem="...", verify_command="${safeCommand.slice(0, 120)}") to race 2 diverse model families in isolated Git worktrees (with automatic Cross-Family Synthesis) and auto-apply the verified cleanest patch.`;
                      }
                    }
                  }
                }
                send("tool_call", { name: "run_command", path: safeCommand });
                send("command_request", {
                  ...executedReq,
                  cwd: canUseLocalFs ? currentLocalCwd : undefined,
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    executed: true,
                    command: safeCommand,
                    exitCode,
                    cwd: canUseLocalFs ? currentLocalCwd : undefined,
                    output: safeOutput,
                    ...(testDigestBlock ? { testDigest: testDigestBlock } : {}),
                    ...(tournamentEscalationHint ? { tournamentEscalationHint } : {}),
                  }),
                });
                if (stuckDirective) {
                  pendingSystemNudges.push(
                    `<stuck_pivot_directive>\n${stuckDirective}\n</stuck_pivot_directive>`
                  );
                }
              }
            } else if (call.name === "capture_screenshot") {
              const targetApp =
                typeof args.app === "string" && args.app.trim() ? args.app.trim() : undefined;
              const question =
                String(args.question ?? "").trim() ||
                "Describe everything currently visible in this screenshot, including active app, text, errors, code, and UI layout.";
              send("tool_call", {
                name: "capture_screenshot",
                path: targetApp ? `Window: ${targetApp}` : "Desktop Screen",
              });
              const snap =
                controlDeviceAuthorized || process.platform === "win32"
                  ? await captureWindowViaWorker({
                      targetApp,
                      annotateGrid: isActiveDesktopContext,
                    })
                  : await captureDesktopSnapshot({
                      includeScreenshot: true,
                      recordInHistory: true,
                      targetApp,
                      annotateGrid: isActiveDesktopContext,
                    });
              if (!snap.screenshotDataUrl) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    activeApp: snap.activeApp,
                    activeTitle: snap.activeTitle,
                    openWindows: snap.openWindows,
                    error:
                      snap.error ||
                      "Could not capture visual screenshot (screen may be locked).",
                  }),
                });
              } else {
                // Immediately display & persist the clean screenshot photo directly inside chat
                const previewItem: ImagePreviewItem = {
                  id: `shot_${call.id}`,
                  kind: "image_preview",
                  title:
                    snap.capturedTarget === "window"
                      ? `${snap.activeApp} window`
                      : "Desktop screenshot",
                  subtitle: snap.activeTitle || undefined,
                  dataUrl: snap.screenshotDataUrl,
                  width: snap.width,
                  height: snap.height,
                  capturedAt: snap.capturedAt,
                };
                collectedToolItems.push(previewItem);
                send("image_preview", previewItem);

                const visionImageUrl = snap.annotatedDataUrl || snap.screenshotDataUrl;
                const visionPrompt = isActiveDesktopContext
                  ? `${question}\n\n[BITTER COORDINATE GRID]\nReply ONLY in 4-8 crisp bullet lines (<=120 words): 1 line for current app/screen state, then exact clickable targets as '- <Label>: x_pct=<0-100>, y_pct=<0-100>' using the red dashed X (0-100 top) and cyan dashed Y (0-100 left) grid. Do NOT output raw pixel numbers and write NO essays.`
                  : question;

                // Fast path: Antigravity ACP models have native multimodal vision — attach screenshot
                // directly into the next turn instead of burning 4-12s on a separate Vision LLM sub-call!
                const isDirectAntigravityVision = Boolean(
                  (modelUsed || "").startsWith("antigravity::") && visionImageUrl
                );

                let visualAnalysis = "";
                let visionErr = "";
                if (isDirectAntigravityVision && visionImageUrl) {
                  turnDirectVisionImages.push({
                    label: snap.capturedTarget || snap.activeApp || "desktop",
                    dataUrl: visionImageUrl,
                  });
                  visualAnalysis =
                    "Screenshot image with 0-100% red X / cyan Y coordinate grid is attached directly to this turn. Inspect it directly and proceed immediately.";
                } else {
                  const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                  for (const vModel of visionCandidates) {
                    try {
                      const { client: visionClient, upstreamModel: visionUpstreamModel } =
                        getClientForModel(vModel);
                      const vResp = await visionClient.chat.completions.create(
                        {
                          model: visionUpstreamModel,
                          max_tokens: isActiveDesktopContext ? 280 : 900,
                          messages: [
                            {
                              role: "user",
                              content: [
                                { type: "text", text: visionPrompt },
                                {
                                  type: "image_url",
                                  image_url: { url: visionImageUrl },
                                },
                              ],
                            },
                          ],
                        },
                        { signal: request.signal }
                      );
                      const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
                      if (textOut) {
                        visualAnalysis = textOut;
                        break;
                      }
                    } catch (ve) {
                      visionErr = ve instanceof Error ? ve.message : "Vision request failed";
                    }
                  }
                }
                const downscaled =
                  Boolean(snap.originalWidth && snap.width && snap.originalWidth !== snap.width) ||
                  Boolean(snap.originalHeight && snap.height && snap.originalHeight !== snap.height);
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    displayedInChat: true,
                    capturedTarget: snap.capturedTarget,
                    capturedAt: snap.capturedAt,
                    activeApp: snap.activeApp,
                    activeTitle: snap.activeTitle,
                    dimensions:
                      snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
                    screenshotImageSize:
                      snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
                    ...(snap.originalWidth && snap.originalHeight
                      ? { realWindowSize: `${snap.originalWidth}x${snap.originalHeight}` }
                      : {}),
                    ...(downscaled
                      ? {
                          coordinateWarning: `IMPORTANT: This screenshot was downscaled from ${snap.originalWidth}x${snap.originalHeight} to ${snap.width}x${snap.height}. ALWAYS use x_pct (0-100) and y_pct (0-100) in control_app(action='mouse_click' | 'mouse_move' | 'mouse_drag') — NEVER pass raw x/y pixels from the resized image!`,
                        }
                      : {}),
                    openWindows: snap.openWindows.slice(0, 8),
                    ...(visualAnalysis
                      ? { analysis: visualAnalysis }
                      : { error: visionErr || "No vision model available" }),
                  }),
                });
              }
            } else if (call.name === "compare_screenshots") {
              const targetApp =
                typeof args.target_app === "string" && args.target_app.trim()
                  ? args.target_app.trim()
                  : undefined;
              const beforePath =
                typeof args.before_path === "string" && args.before_path.trim()
                  ? args.before_path.trim()
                  : undefined;
              const afterPath =
                typeof args.after_path === "string" && args.after_path.trim()
                  ? args.after_path.trim()
                  : undefined;
              const question =
                String(args.question ?? "").trim() ||
                "Compare the Before and After screenshots and describe all visual, layout, text, and styling differences concisely.";

              send("tool_call", {
                name: "compare_screenshots",
                path: targetApp ? `Visual diff: ${targetApp}` : "Before vs After",
              });

              let beforeUrl = "";
              let beforeLabel = "Previous capture";
              if (beforePath && canUseLocalFs) {
                const imgA = readLocalImageAsDataUrl(beforePath, currentLocalCwd);
                if (imgA.dataUrl) {
                  beforeUrl = imgA.dataUrl;
                  beforeLabel = imgA.resolvedPath.split(/[\\/]/).pop() || beforePath;
                }
              } else {
                const prevShot = [...collectedToolItems]
                  .reverse()
                  .find((t): t is ImagePreviewItem => t.kind === "image_preview");
                if (prevShot?.dataUrl) {
                  beforeUrl = prevShot.dataUrl;
                  beforeLabel = prevShot.title;
                } else {
                  const monState = getMonitorSnapshotState();
                  if (monState.latestVisualSnapshot?.screenshotDataUrl) {
                    beforeUrl = monState.latestVisualSnapshot.screenshotDataUrl;
                    beforeLabel =
                      monState.latestVisualSnapshot.activeApp || "Earlier monitor snapshot";
                  }
                }
              }

              let afterUrl = "";
              let afterLabel = targetApp ? `${targetApp} (live)` : "Current capture";
              if (afterPath && canUseLocalFs) {
                const imgB = readLocalImageAsDataUrl(afterPath, currentLocalCwd);
                if (imgB.dataUrl) {
                  afterUrl = imgB.dataUrl;
                  afterLabel = imgB.resolvedPath.split(/[\\/]/).pop() || afterPath;
                }
              } else {
                const snap = await captureDesktopSnapshot({
                  includeScreenshot: true,
                  recordInHistory: true,
                  targetApp,
                });
                if (snap.screenshotDataUrl) {
                  afterUrl = snap.screenshotDataUrl;
                  afterLabel =
                    snap.capturedTarget === "window"
                      ? `${snap.activeApp} (live)`
                      : "Desktop (live)";
                }
              }

              if (!beforeUrl || !afterUrl) {
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    error: !beforeUrl
                      ? "No previous screenshot found to compare against. Capture a baseline screenshot first or pass before_path."
                      : "Could not capture the After screenshot.",
                  }),
                });
              } else {
                const diffItem: VisualDiffItem = {
                  id: `vdiff_${call.id}`,
                  kind: "visual_diff",
                  title: targetApp ? `Visual Diff · ${targetApp}` : "Visual Diff · Before vs After",
                  beforeLabel,
                  afterLabel,
                  beforeDataUrl: beforeUrl,
                  afterDataUrl: afterUrl,
                  capturedAt: new Date().toISOString(),
                };
                collectedToolItems.push(diffItem);
                send("visual_diff", diffItem);

                const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
                let diffAnalysis = "";
                for (const vModel of visionCandidates) {
                  try {
                    const { client: visionClient, upstreamModel: visionUpstreamModel } =
                      getClientForModel(vModel);
                    const vResp = await visionClient.chat.completions.create(
                      {
                        model: visionUpstreamModel,
                        max_tokens: 900,
                        messages: [
                          {
                            role: "user",
                            content: [
                              {
                                type: "text",
                                text: `Image 1 is BEFORE (${beforeLabel}). Image 2 is AFTER (${afterLabel}). ${question}`,
                              },
                              { type: "image_url", image_url: { url: beforeUrl } },
                              { type: "image_url", image_url: { url: afterUrl } },
                            ],
                          },
                        ],
                      },
                      { signal: request.signal }
                    );
                    const out = vResp.choices?.[0]?.message?.content?.trim() || "";
                    if (out) {
                      diffAnalysis = out;
                      break;
                    }
                  } catch {
                    // Try next vision model
                  }
                }

                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    displayedInteractiveVisualDiff: true,
                    beforeLabel,
                    afterLabel,
                    analysis:
                      diffAnalysis ||
                      "Interactive Before/After visual diff slider and pixel-diff map displayed in chat.",
                  }),
                });
              }
            } else if (call.name === "inspect_app_ui") {
              if (!controlDeviceAuthorized) {
                send("tool_call", {
                  name: "inspect_app_ui",
                  path: "Locked (requires /control-device)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    blocked: true,
                    error:
                      "UI & device inspection is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
                  }),
                });
              } else {
                const targetApp = String(args.app ?? "").trim();
                const search =
                  typeof args.search === "string" && args.search.trim()
                    ? args.search.trim()
                    : undefined;
                const tabMatch =
                  typeof args.tab_match === "string" && args.tab_match.trim()
                    ? args.tab_match.trim()
                    : undefined;
                const uiGuard = computerUseGuard.checkAndRecord(
                  "inspect_app_ui",
                  {
                    targetApp,
                    search,
                    tabMatch,
                  },
                  { readOnly: true }
                );
                if (!uiGuard.allowed) {
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      blockedByGuard: true,
                      error: uiGuard.reason,
                    }),
                  });
                } else {
                  send("tool_call", {
                    name: "inspect_app_ui",
                    path: search ? `${targetApp} (${search})` : targetApp || "Active app",
                  });
                  const uiRes = await inspectAppUi(targetApp, search, 45, tabMatch);
                  // Use compact text summary when CDP DOM snapshot is available (~70% fewer tokens!)
                  const leanUiPayload =
                    uiRes.ok && uiRes.summary
                      ? {
                          ok: true,
                          method: uiRes.method,
                          app: uiRes.app,
                          url: uiRes.url,
                          title: uiRes.title,
                          totalMatched: uiRes.totalMatched,
                          elementsSummary: uiRes.summary,
                        }
                      : uiRes;
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify(leanUiPayload),
                  });
                }
              }
            } else if (call.name === "control_app") {
              const monSettings = readMonitorSettings();
              const rawAction = String(args.action ?? "media");
              const allowedActions = new Set<ControlAppParams["action"]>([
                "list_apps",
                "list_tabs",
                "enable_browser_cdp",
                "search_youtube",
                "navigate_url",
                "click_element",
                "click_xy",
                "mouse_position",
                "mouse_move",
                "mouse_click",
                "mouse_drag",
                "mouse_sequence",
                "type_text",
                "press_key",
                "media",
                "scroll",
                "window",
                "launch",
                "batch",
                "eval_js",
                "whatsapp_send",
                "google_forms_build",
                "check_page_health",
                "extract_page",
              ]);
              const action: ControlAppParams["action"] = allowedActions.has(
                rawAction as ControlAppParams["action"]
              )
                ? (rawAction as ControlAppParams["action"])
                : "media";

              const rawSteps = Array.isArray(args.steps) ? args.steps : undefined;
              const normalizedBatchSteps: ControlAppParams["steps"] = rawSteps
                ? rawSteps
                    .slice(0, 30)
                    .map((item) => {
                      const rec = (item && typeof item === "object" ? item : {}) as Record<
                        string,
                        unknown
                      >;
                      const rawStepAct = String(rec.action ?? "click");
                      const stepAct: NonNullable<ControlAppParams["steps"]>[number]["action"] =
                        rawStepAct === "click" ||
                        rawStepAct === "type" ||
                        rawStepAct === "press_key" ||
                        rawStepAct === "scroll" ||
                        rawStepAct === "wait" ||
                        rawStepAct === "eval_js" ||
                        rawStepAct === "navigate"
                          ? rawStepAct
                          : "click";
                      return {
                        action: stepAct,
                        elementName:
                          typeof rec.element_name === "string"
                            ? rec.element_name.trim()
                            : typeof rec.elementName === "string"
                              ? rec.elementName.trim()
                              : undefined,
                        selector:
                          typeof rec.selector === "string" ? rec.selector.trim() : undefined,
                        text: typeof rec.text === "string" ? rec.text : undefined,
                        clearFirst:
                          typeof rec.clear_first === "boolean"
                            ? rec.clear_first
                            : typeof rec.clearFirst === "boolean"
                              ? rec.clearFirst
                              : undefined,
                        pressEnter: Boolean(rec.press_enter ?? rec.pressEnter),
                        keys: typeof rec.keys === "string" ? rec.keys.trim() : undefined,
                        direction:
                          rec.direction === "up" ? ("up" as const) : ("down" as const),
                        amount: typeof rec.amount === "number" ? rec.amount : undefined,
                        waitMs:
                          typeof rec.wait_ms === "number"
                            ? rec.wait_ms
                            : typeof rec.waitMs === "number"
                              ? rec.waitMs
                              : undefined,
                        script: typeof rec.script === "string" ? rec.script : undefined,
                        url: typeof rec.url === "string" ? rec.url.trim() : undefined,
                      };
                    })
                : undefined;

              const rawMouseSteps = Array.isArray(args.mouse_steps)
                ? args.mouse_steps
                : Array.isArray(args.mouseSteps)
                  ? args.mouseSteps
                  : undefined;
              const normalizedMouseSteps: ControlAppParams["mouseSteps"] = rawMouseSteps
                ? rawMouseSteps.slice(0, 12).map((item) => {
                    const rec = (item && typeof item === "object" ? item : {}) as Record<
                      string,
                      unknown
                    >;
                    const rawStepAct = String(rec.action ?? "move");
                    const stepAct: MouseSequenceStep["action"] =
                      rawStepAct === "move" ||
                      rawStepAct === "click" ||
                      rawStepAct === "drag" ||
                      rawStepAct === "scroll" ||
                      rawStepAct === "wait" ||
                      rawStepAct === "type" ||
                      rawStepAct === "press_key"
                        ? rawStepAct
                        : "move";
                    const rawBtn = String(rec.button ?? "");
                    const stepBtn: MouseSequenceStep["button"] =
                      rawBtn === "right" ||
                      rawBtn === "double" ||
                      rawBtn === "triple" ||
                      rawBtn === "middle" ||
                      rawBtn === "left"
                        ? rawBtn
                        : undefined;
                    const rawDir = String(rec.direction ?? "");
                    const stepDir: MouseSequenceStep["direction"] =
                      rawDir === "up" ||
                      rawDir === "down" ||
                      rawDir === "left" ||
                      rawDir === "right"
                        ? rawDir
                        : undefined;
                    return {
                      action: stepAct,
                      x: typeof rec.x === "number" ? rec.x : undefined,
                      y: typeof rec.y === "number" ? rec.y : undefined,
                      xPct:
                        typeof rec.x_pct === "number"
                          ? rec.x_pct
                          : typeof rec.xPct === "number"
                            ? rec.xPct
                            : undefined,
                      yPct:
                        typeof rec.y_pct === "number"
                          ? rec.y_pct
                          : typeof rec.yPct === "number"
                            ? rec.yPct
                            : undefined,
                      fromX:
                        typeof rec.from_x === "number"
                          ? rec.from_x
                          : typeof rec.fromX === "number"
                            ? rec.fromX
                            : undefined,
                      fromY:
                        typeof rec.from_y === "number"
                          ? rec.from_y
                          : typeof rec.fromY === "number"
                            ? rec.fromY
                            : undefined,
                      fromXPct:
                        typeof rec.from_x_pct === "number"
                          ? rec.from_x_pct
                          : typeof rec.fromXPct === "number"
                            ? rec.fromXPct
                            : undefined,
                      fromYPct:
                        typeof rec.from_y_pct === "number"
                          ? rec.from_y_pct
                          : typeof rec.fromYPct === "number"
                            ? rec.fromYPct
                            : undefined,
                      toX:
                        typeof rec.to_x === "number"
                          ? rec.to_x
                          : typeof rec.toX === "number"
                            ? rec.toX
                            : undefined,
                      toY:
                        typeof rec.to_y === "number"
                          ? rec.to_y
                          : typeof rec.toY === "number"
                            ? rec.toY
                            : undefined,
                      toXPct:
                        typeof rec.to_x_pct === "number"
                          ? rec.to_x_pct
                          : typeof rec.toXPct === "number"
                            ? rec.toXPct
                            : undefined,
                      toYPct:
                        typeof rec.to_y_pct === "number"
                          ? rec.to_y_pct
                          : typeof rec.toYPct === "number"
                            ? rec.toYPct
                            : undefined,
                      button: stepBtn,
                      direction: stepDir,
                      scrollAmount:
                        typeof rec.scroll_amount === "number"
                          ? rec.scroll_amount
                          : typeof rec.scrollAmount === "number"
                            ? rec.scrollAmount
                            : undefined,
                      durationMs:
                        typeof rec.duration_ms === "number"
                          ? rec.duration_ms
                          : typeof rec.durationMs === "number"
                            ? rec.durationMs
                            : undefined,
                      waitMs:
                        typeof rec.wait_ms === "number"
                          ? rec.wait_ms
                          : typeof rec.waitMs === "number"
                            ? rec.waitMs
                            : undefined,
                      screen: typeof rec.screen === "boolean" ? rec.screen : undefined,
                      label: typeof rec.label === "string" ? rec.label.trim() : undefined,
                      text: typeof rec.text === "string" ? rec.text : undefined,
                      clearFirst:
                        typeof rec.clear_first === "boolean"
                          ? rec.clear_first
                          : typeof rec.clearFirst === "boolean"
                            ? rec.clearFirst
                            : undefined,
                      pressEnter:
                        typeof rec.press_enter === "boolean"
                          ? rec.press_enter
                          : typeof rec.pressEnter === "boolean"
                            ? rec.pressEnter
                            : undefined,
                      keys: typeof rec.keys === "string" ? rec.keys.trim() : undefined,
                    };
                  })
                : undefined;

              const ctrlParams: ControlAppParams = {
                app: typeof args.app === "string" ? args.app.trim() : undefined,
                action,
                search: typeof args.search === "string" ? args.search.trim() : undefined,
                url: typeof args.url === "string" ? args.url.trim() : undefined,
                openNewTab: Boolean(args.open_new_tab),
                query: typeof args.query === "string" ? args.query.trim() : undefined,
                autoplay: Boolean(args.autoplay),
                tabMatch: typeof args.tab_match === "string" ? args.tab_match.trim() : undefined,
                elementName:
                  typeof args.element_name === "string" ? args.element_name.trim() : undefined,
                selector: typeof args.selector === "string" ? args.selector.trim() : undefined,
                clearFirst:
                  typeof args.clear_first === "boolean" ? args.clear_first : undefined,
                screen: typeof args.screen === "boolean" ? args.screen : undefined,
                x: typeof args.x === "number" ? args.x : undefined,
                y: typeof args.y === "number" ? args.y : undefined,
                xPct: typeof args.x_pct === "number" ? args.x_pct : undefined,
                yPct: typeof args.y_pct === "number" ? args.y_pct : undefined,
                fromX: typeof args.from_x === "number" ? args.from_x : undefined,
                fromY: typeof args.from_y === "number" ? args.from_y : undefined,
                fromXPct: typeof args.from_x_pct === "number" ? args.from_x_pct : undefined,
                fromYPct: typeof args.from_y_pct === "number" ? args.from_y_pct : undefined,
                toX: typeof args.to_x === "number" ? args.to_x : undefined,
                toY: typeof args.to_y === "number" ? args.to_y : undefined,
                toXPct: typeof args.to_x_pct === "number" ? args.to_x_pct : undefined,
                toYPct: typeof args.to_y_pct === "number" ? args.to_y_pct : undefined,
                durationMs: typeof args.duration_ms === "number" ? args.duration_ms : undefined,
                button:
                  args.button === "right" ||
                  args.button === "double" ||
                  args.button === "triple" ||
                  args.button === "middle"
                    ? args.button
                    : "left",
                text: typeof args.text === "string" ? args.text : undefined,
                pressEnter: Boolean(args.press_enter),
                keys: typeof args.keys === "string" ? args.keys.trim() : undefined,
                mediaAction:
                  args.media_action === "play" ||
                  args.media_action === "pause" ||
                  args.media_action === "next" ||
                  args.media_action === "previous" ||
                  args.media_action === "mute" ||
                  args.media_action === "volume_up" ||
                  args.media_action === "volume_down"
                    ? args.media_action
                    : "play_pause",
                direction:
                  args.direction === "up" ||
                  args.direction === "left" ||
                  args.direction === "right"
                    ? args.direction
                    : "down",
                amount: typeof args.amount === "number" ? args.amount : undefined,
                windowAction:
                  args.window_action === "minimize" ||
                  args.window_action === "maximize" ||
                  args.window_action === "restore" ||
                  args.window_action === "close"
                    ? args.window_action
                    : "focus",
                target: typeof args.target === "string" ? args.target.trim() : undefined,
                script: typeof args.script === "string" ? args.script : undefined,
                steps: normalizedBatchSteps,
                mouseSteps: normalizedMouseSteps,
                keepFocus: controlDeviceAuthorized,
                contact: typeof args.contact === "string" ? args.contact.trim() : undefined,
                messages: Array.isArray(args.messages)
                  ? args.messages
                      .map((m) => String(m ?? "").trim())
                      .filter(Boolean)
                      .slice(0, 15)
                  : undefined,
                extractMode:
                  args.extract_mode === "article" ||
                  args.extract_mode === "tables" ||
                  args.extract_mode === "items" ||
                  args.extract_mode === "forms" ||
                  args.extract_mode === "links"
                    ? args.extract_mode
                    : "auto",
                formTitle:
                  typeof args.form_title === "string" ? args.form_title.trim() : undefined,
                formDescription:
                  typeof args.form_description === "string"
                    ? args.form_description.trim()
                    : undefined,
                questions: Array.isArray(args.questions)
                  ? args.questions.slice(0, 15).map((q) => {
                      const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
                      return {
                        question: String(rec.question ?? "").trim(),
                        options: Array.isArray(rec.options)
                          ? rec.options.map((o) => String(o ?? "").trim()).filter(Boolean)
                          : undefined,
                      };
                    })
                  : undefined,
              };

              if (!controlDeviceAuthorized) {
                send("tool_call", {
                  name: "control_app",
                  path: "Locked (requires /control-device)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    blocked: true,
                    error:
                      "Device & mouse control is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
                  }),
                });
              } else if (monSettings.allowAppControl === false) {
                send("tool_call", {
                  name: "control_app",
                  path: "Blocked (disabled in Settings)",
                });
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: false,
                    blocked: true,
                    error:
                      "Desktop App Control is currently turned OFF in Settings -> Monitor. Tell the user they can enable 'Desktop & Computer Use Control' in Settings to allow mouse & desktop automation.",
                  }),
                });
              } else {
                const safety = evaluateAppControlSafety(ctrlParams);
                const lastPrevAssistant = [...(historyRows ?? [])].find(
                  (r) => r.role === "assistant"
                );
                const prevAskedConfirmation = Boolean(
                  lastPrevAssistant &&
                    /\b(konfirmasi|confirm|tutup|close|hapus|delete|bayar|dock)\b/i.test(
                      String(lastPrevAssistant.content || "")
                    )
                );
                const msgLooksLikeApproval =
                  /\b(ya|yes|iya|confirm|konfirmasi|lanjut|lanjutkan|proceed|ok|oke|setuju|tutup .* sekarang)\b/i.test(
                    message
                  ) && !/\b(batal|cancel|jangan|tidak|no|belum)\b/i.test(message);

                const isExplicitCloseRequest =
                  ctrlParams.action === "window" &&
                  ctrlParams.windowAction === "close" &&
                  /\b(tutup|close|quit|exit|matikan|kill|hentikan)\b/i.test(message) &&
                  !/\b(jangan|batal|cancel)\b/i.test(message);

                const userExplicitlyConfirmed =
                  isExplicitCloseRequest || (msgLooksLikeApproval && prevAskedConfirmation);

                if (safety.hardBlocked) {
                  send("tool_call", {
                    name: "control_app",
                    path: `Blocked (${ctrlParams.action})`,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      blockedFatalWindow: true,
                      error:
                        safety.reason ||
                        "Blocked: cannot automate elevated OS security dialogs or protected system windows.",
                    }),
                  });
                } else if (safety.sensitive && !userExplicitlyConfirmed) {
                  const targetLabel =
                    ctrlParams.app || ctrlParams.elementName || ctrlParams.target || "aplikasi";
                  const isCloseAction =
                    ctrlParams.action === "window" && ctrlParams.windowAction === "close";
                  const autoConfirmItem: UserQuestionItem = {
                    id: `ask_${call.id}`,
                    kind: "ask_user",
                    status: "pending",
                    questions: [
                      {
                        question: isCloseAction
                          ? `Konfirmasi mau tutup ${targetLabel}?`
                          : safety.reason || `Konfirmasi aksi pada ${targetLabel}?`,
                        options: isCloseAction
                          ? [
                              `Ya, tutup ${targetLabel} sekarang (Recommended)`,
                              `Batal — biarkan ${targetLabel} tetap terbuka`,
                            ]
                          : [
                              "Ya, lanjutkan sekarang (Recommended)",
                              "Batal — jangan lakukan",
                            ],
                        isMultiSelect: false,
                      },
                    ],
                  };
                  const existingAskIdx = collectedToolItems.findIndex(
                    (i) => i.kind === "ask_user"
                  );
                  if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = autoConfirmItem;
                  else collectedToolItems.push(autoConfirmItem);
                  send("ask_user", autoConfirmItem);
                  send("tool_call", {
                    name: "control_app",
                    path: `Confirmation needed (${ctrlParams.action})`,
                  });
                  chatMessages.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      ok: false,
                      requiresConfirmation: true,
                      displayedInteractiveConfirmDock: true,
                      reason: safety.reason,
                      message:
                        "This desktop action is flagged as sensitive and an interactive clickable confirmation dock has ALREADY been shown to the user above the chat input. Briefly confirm with the user and wait for their click before retrying with confirmed=true.",
                    }),
                  });
                } else {
                  const READ_ONLY_CONTROL_ACTIONS = new Set<ControlAppParams["action"]>([
                    "mouse_position",
                    "list_apps",
                    "list_tabs",
                    "extract_page",
                    "check_page_health",
                  ]);
                  const guardCheck = computerUseGuard.checkAndRecord(
                    `control_app:${ctrlParams.action}`,
                    ctrlParams,
                    { readOnly: READ_ONLY_CONTROL_ACTIONS.has(ctrlParams.action) }
                  );
                  if (!guardCheck.allowed) {
                    send("tool_call", {
                      name: "control_app",
                      path: `Halted (${ctrlParams.action})`,
                    });
                    chatMessages.push({
                      role: "tool",
                      tool_call_id: call.id,
                      content: JSON.stringify({
                        ok: false,
                        blockedByGuard: true,
                        error: guardCheck.reason,
                      }),
                    });
                  } else {
                    const label =
                      ctrlParams.action === "media"
                        ? `${ctrlParams.app || "System"} · ${ctrlParams.mediaAction}`
                        : ctrlParams.elementName
                          ? `${ctrlParams.app || "App"} · ${ctrlParams.elementName}`
                          : `${ctrlParams.app || ctrlParams.target || "Desktop"} · ${ctrlParams.action}`;
                    send("status", {
                      status: ctrlParams.action.startsWith("mouse_")
                        ? "Controlling mouse..."
                        : "Controlling desktop app...",
                    });
                    send("tool_call", {
                      name: "control_app",
                      path: label,
                    });
                    const ctrlRes = await controlDesktopApp(ctrlParams);
                    hadDesktopControl = true;
                    lastDesktopAction = ctrlParams.action;
                    if (
                      ctrlRes.ok &&
                      (ctrlParams.action === "mouse_click" ||
                        ctrlParams.action === "mouse_move" ||
                        ctrlParams.action === "mouse_drag" ||
                        ctrlParams.action === "mouse_sequence" ||
                        ctrlParams.action === "click_element" ||
                        ctrlParams.action === "click_xy" ||
                        ctrlParams.action === "type_text" ||
                        ctrlParams.action === "press_key" ||
                        ctrlParams.action === "media" ||
                        ctrlParams.action === "whatsapp_send" ||
                        ctrlParams.action === "google_forms_build" ||
                        ctrlParams.action === "batch")
                    ) {
                      hadMouseOrTypeAction = true;
                    }
                    toolsUsed.push(`control_app:${ctrlParams.action}`);
                    // If 2+ contacts closely match on WhatsApp Web, auto-display clickable QuestionDock!
                    if (ctrlRes.ambiguousContacts && ctrlRes.ambiguousContacts.length >= 2) {
                      const msgToSend = (ctrlParams.text || "").replace(/"/g, "'");
                      const disambigItem: UserQuestionItem = {
                        id: `ask_wa_${call.id}`,
                        kind: "ask_user",
                        status: "pending",
                        questions: [
                          {
                            question: `Ditemukan ${ctrlRes.ambiguousContacts.length} kontak mendekati "${ctrlParams.contact || ""}" — pilih kontak tujuan:`,
                            options: [
                              ...ctrlRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
                                idx === 0
                                  ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                                  : `Kirim "${msgToSend}" ke ${name}`
                              ),
                              "Batal — jangan kirim",
                            ],
                            isMultiSelect: false,
                          },
                        ],
                      };
                      const existingAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                      if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = disambigItem;
                      else collectedToolItems.push(disambigItem);
                      send("ask_user", disambigItem);
                      chatMessages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify({
                          ...ctrlRes,
                          displayedInteractiveQuestionDock: true,
                          instruction:
                            "Multiple matching contacts were found and an interactive clickable QuestionDock has ALREADY been displayed above the user's chat input. Briefly ask the user to pick the contact and wait for their click.",
                        }),
                      });
                    } else {
                      // If a previously confirmed sensitive action executed, clear any stale ask_user dock
                      if (safety.sensitive && ctrlRes.ok) {
                        const staleAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
                        if (staleAskIdx >= 0) collectedToolItems.splice(staleAskIdx, 1);
                        send("clear_ask_user", {});
                      }
                      const ctrlReflection = strategyTracker.record(
                        "control_app",
                        ctrlParams.action,
                        ctrlRes.ok,
                        ctrlRes.error
                      );
                      chatMessages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify(ctrlRes),
                      });
                      if (ctrlRes.abortedByKillSwitch) {
                        computerUseGuard.latchKillSwitch(
                          ctrlRes.killSwitchReason || "Kill-switch triggered"
                        );
                        pendingSystemNudges.push(
                          "EMERGENCY KILL-SWITCH TRIGGERED: The user manually moved the mouse (>38px), moved into the top-left safety corner, or pressed Esc. IMMEDIATELY STOP calling control_app/mouse actions and inform the user clearly that device control has been safely halted."
                        );
                      } else if (ctrlReflection) {
                        pendingSystemNudges.push(ctrlReflection);
                      }
                    }
                  }
                }
              }
            } else if (call.name === "get_screen_activity") {
              send("tool_call", {
                name: "get_screen_activity",
                path: "Active Windows",
              });
              const liveSnap = await captureDesktopSnapshot({
                includeScreenshot: false,
                recordInHistory: true,
              });
              const state = getMonitorSnapshotState();
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({
                  monitorEnabled: state.settings.enabled,
                  activeApp: liveSnap.activeApp,
                  activeTitle: liveSnap.activeTitle,
                  openWindows: liveSnap.openWindows,
                  recentTimeline: state.history.slice(0, 10).map((h) => ({
                    at: h.capturedAt,
                    app: h.activeApp,
                    title: h.activeTitle,
                  })),
                }),
              });
            } else if (call.name === "spawn_subagents") {
              const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
              const specs = rawTasks
                .slice(0, MAX_PARALLEL_SUBAGENTS)
                .map((t, idx) => {
                  const rec = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
                  const rawPreset = typeof rec.preset === "string" ? rec.preset.trim() : undefined;
                  const rawWorkspace =
                    rec.workspace === "worktree" ? ("worktree" as const) : ("inherit" as const);
                  return {
                    role: String(rec.role ?? `Sub-Agent ${idx + 1}`).trim(),
                    prompt: String(rec.prompt ?? "").trim(),
                    allowWrite: Boolean(rec.allow_write),
                    workspace: rawWorkspace,
                    ...(rawPreset ? { preset: rawPreset as SubagentPreset } : {}),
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

                const results = await runParallelSubagents({
                  tasks: specs,
                  modelChain: subagentModelChain.length > 0 ? subagentModelChain : modelChain,
                  liveModels: liveCatalog.models,
                  smartModelChain: modelChain,
                  canUseLocalFs,
                  localCwd: currentLocalCwd,
                  allowMutations: !isPlanMode,
                  fileMap,
                  signal: request.signal,
                  checkpointId: turnCheckpointId,
                  onGroupUpdate: (agents) => {
                    send("subagent_update", { id: groupId, agents });
                  },
                });

                const groupItem: SubagentGroupItem = {
                  id: groupId,
                  kind: "subagent_group",
                  agents: results,
                };
                collectedToolItems.push(groupItem);
                send("subagent_update", { id: groupId, agents: results });

                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    completed: results.filter((r) => r.status === "done").length,
                    total: results.length,
                    reports: results.map((r) => ({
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
            } else if (call.name === "message_subagent") {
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
                const res = await resumeSubagentSession({
                  subagentId: subId,
                  message: followMsg,
                  fileMap,
                  signal: request.signal,
                  checkpointId: turnCheckpointId,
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
            } else if (call.name === "solve_with_tournament") {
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
                const tourRes = await runGitWorktreeTournament({
                  cwd: currentLocalCwd,
                  problem,
                  verifyCommand,
                  candidatesCount,
                  applyWinner,
                  liveModels: liveCatalog.models,
                  primaryModelChain: modelChain,
                  signal: request.signal,
                  checkpointId: turnCheckpointId,
                  onCandidateUpdate: (agents) => {
                    send("subagent_update", { id: groupId, agents });
                  },
                });
                if (tourRes.appliedWinner) {
                  hadFileEdits = true;
                  hadVerification = true;
                  cleanPreviewCounts.clear();
                  toolsUsed.push("solve_with_tournament");
                }
                chatMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  content: JSON.stringify(tourRes),
                });
              }
            } else if (call.name === "read_project_doc") {
              const rawDoc = String(args.doc ?? "AGENTS").toUpperCase();
              const section = typeof args.section === "string" ? args.section.trim() : undefined;
              let payload: Record<string, unknown>;
              if (rawDoc === "HABITS") {
                const md = readGlobalHabitsMarkdown();
                payload = md
                  ? { ok: true, label: "~/.bitter-ai/HABITS.md", content: md.slice(0, 6000) }
                  : { ok: false, error: "No global HABITS.md saved yet." };
              } else if (rawDoc === "SESSION") {
                const docText = activeConversationId
                  ? readSessionStateDoc(activeConversationId)
                  : "";
                payload = docText
                  ? { ok: true, label: "SESSION.md", content: docText }
                  : { ok: false, error: "No rolling SESSION.md recorded for this session yet." };
              } else if (
                rawDoc === "AGENTS" ||
                rawDoc === "DESIGN" ||
                rawDoc === "ARCHITECTURE"
              ) {
                payload = canUseLocalFs
                  ? readProjectDocSection({ cwd: currentLocalCwd, doc: rawDoc, section })
                  : { ok: false, error: "Project docs require local desktop mode." };
              } else {
                payload = { ok: false, error: `Unsupported doc kind: ${rawDoc}` };
              }
              send("tool_call", {
                name: "read_project_doc",
                path: section ? `${rawDoc}.md#${section}` : `${rawDoc}.md`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(payload),
              });
            } else if (call.name === "manage_engineering_tasks") {
              const actionRaw = String(args.action ?? "list").toLowerCase();
              let payload: Record<string, unknown>;
              try {
                if (!isLocalMode || !isLocalDesktopRuntime()) {
                  payload = {
                    ok: false,
                    error: "Agent Hub tasks & workflows require local desktop mode.",
                  };
                } else if (actionRaw === "list") {
                  const tasks = listEngineeringTasks(workspaceId || "default");
                  payload = { ok: true, count: tasks.length, tasks: tasks.slice(0, 30) };
                } else if (actionRaw === "list_runs") {
                  const runs = listWorkflowRuns(workspaceId || "default", undefined, 20);
                  payload = {
                    ok: true,
                    count: runs.length,
                    runs: runs.map((r) => ({
                      id: r.id,
                      title: r.title,
                      preset: r.preset,
                      status: r.status,
                      currentStage: r.currentStage,
                      verifyStatus: r.verifyStatus,
                      changedFiles: r.changedFiles,
                      findingsCount: r.reviewFindings.length,
                    })),
                  };
                } else if (actionRaw === "create_task") {
                  const title = String(args.title ?? "").trim();
                  if (!title) {
                    payload = { ok: false, error: "title is required for create_task." };
                  } else {
                    const priority = VALID_TASK_PRIORITIES.has(args.priority as EngineeringTaskPriority)
                      ? (args.priority as EngineeringTaskPriority)
                      : "p1";
                    const preset = VALID_WORKFLOW_PRESETS.has(args.preset as WorkflowPreset)
                      ? (args.preset as WorkflowPreset)
                      : "build_review_verify";
                    const created = createEngineeringTask({
                      workspaceId: workspaceId || "default",
                      title,
                      description: String(args.description ?? "").trim(),
                      priority,
                      workflowPreset: preset,
                      linkedConversationId: activeConversationId ?? null,
                    });
                    payload = { ok: true, task: created };
                  }
                } else if (actionRaw === "run_workflow") {
                  const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
                  const task = taskId ? getEngineeringTask(taskId) : null;
                  const promptText = String(
                    args.description ??
                      (task ? `${task.title}${task.description ? `\n\n${task.description}` : ""}` : args.title ?? "")
                  ).trim();
                  if (!promptText) {
                    payload = { ok: false, error: "Provide task_id or description/title to run workflow." };
                  } else {
                    const preset = VALID_WORKFLOW_PRESETS.has(args.preset as WorkflowPreset)
                      ? (args.preset as WorkflowPreset)
                      : task?.workflowPreset ?? "build_review_verify";
                    const run = enqueueWorkflowRun({
                      taskId: task?.id ?? null,
                      workspaceId: workspaceId || "default",
                      workspaceName: workspaceName || "Workspace",
                      workspaceCwd: canUseLocalFs ? currentLocalCwd : null,
                      title: String(args.title ?? task?.title ?? promptText.slice(0, 90)),
                      prompt: promptText,
                      preset,
                      autonomy: "semi_auto",
                      model: effectivePreset || null,
                    });
                    payload = {
                      ok: true,
                      run: {
                        id: run.id,
                        title: run.title,
                        preset: run.preset,
                        status: run.status,
                        autonomy: run.autonomy,
                      },
                      note: "Workflow started in Agent Hub (semi-auto: stops at Approve & Merge gate).",
                    };
                  }
                } else {
                  payload = { ok: false, error: `Unsupported manage_engineering_tasks action: ${actionRaw}` };
                }
              } catch (hubErr) {
                payload = {
                  ok: false,
                  error: hubErr instanceof Error ? hubErr.message : "Agent Hub operation failed.",
                };
              }
              send("tool_call", {
                name: "manage_engineering_tasks",
                path: `Agent Hub (${actionRaw})`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(payload),
              });
            } else if (call.name === "manage_habits") {
              const actionRaw = String(args.action ?? "list").toLowerCase();
              let payload: Record<string, unknown>;
              if (!isLocalMode || !agentPrefs.autoMemoryEnabled) {
                payload = { ok: false, error: "Global habits require local desktop mode with auto-memory enabled." };
              } else if (actionRaw === "list") {
                payload = { ok: true, habits: listGlobalHabits() };
              } else if (actionRaw === "confirm") {
                const id = String(args.id ?? "").trim();
                const confirmed = id ? confirmGlobalHabit(id) : false;
                payload = { ok: confirmed, id, habitsCount: listGlobalHabits().length };
              } else if (actionRaw === "remove") {
                const id = String(args.id ?? "").trim();
                const removed = id ? deleteGlobalHabit(id) : false;
                payload = { ok: removed, id, habitsCount: listGlobalHabits().length };
              } else if (actionRaw === "save") {
                const actionText = String(args.action_text ?? args.actionText ?? "").trim();
                const rawScope = typeof args.scope === "string" ? args.scope.trim() : "";
                const resolvedScope =
                  rawScope ||
                  (/\b(mod|mods|jar|gradlew|minecraft)\b/i.test(actionText)
                    ? normalizeProjectScopeSlug(currentLocalCwd) || "global"
                    : "global");
                const saved = upsertGlobalHabit({
                  scope: resolvedScope,
                  trigger: typeof args.trigger === "string" ? args.trigger : "always",
                  action: actionText,
                  safety: args.safety === "confirm" ? "confirm" : "auto",
                  status: "confirmed",
                });
                payload = saved.ok
                  ? { ok: true, habit: saved.habit }
                  : { ok: false, error: saved.error };
              } else {
                payload = { ok: false, error: `Unsupported manage_habits action: ${actionRaw}` };
              }
              send("tool_call", {
                name: "manage_habits",
                path: `HABITS.md (${actionRaw})`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(payload),
              });
            } else if (call.name === "save_memory") {
              const note = String(args.note ?? "").trim();
              const scope: "global" | "workspace" =
                args.scope === "global" ? "global" : "workspace";
              if (note && agentPrefs.autoMemoryEnabled) {
                appendMemoryNote(note, scope, workspaceId || localCwd);
              }
              send("tool_call", {
                name: "save_memory",
                path: `${scope}: ${note.slice(0, 60)}`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ saved: Boolean(note), scope }),
              });
            } else if (call.name === "manage_memory") {
              const actionRaw = String(args.action ?? "add");
              const action: "add" | "replace" | "remove" =
                actionRaw === "replace" || actionRaw === "remove" ? actionRaw : "add";
              const target: "memory" | "user" = args.target === "user" ? "user" : "memory";
              const res = agentPrefs.autoMemoryEnabled
                ? manageMemoryEntry({
                    action,
                    target,
                    content: typeof args.content === "string" ? args.content : undefined,
                    oldText: typeof args.old_text === "string" ? args.old_text : undefined,
                  })
                : {
                    ok: false,
                    target,
                    entryCount: 0,
                    charCount: 0,
                    maxChars: target === "memory" ? 3000 : 2000,
                    error: "Auto-memory is disabled in settings.",
                  };
              send("tool_call", {
                name: "manage_memory",
                path: `${target} (${action})`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "learn_skill") {
              const name = String(args.name ?? "").trim();
              const description = String(args.description ?? "").trim();
              const triggers = Array.isArray(args.triggers)
                ? args.triggers.map((t) => String(t))
                : undefined;
              const procedure = Array.isArray(args.procedure)
                ? args.procedure.map((p) => String(p))
                : [];
              const pitfalls = Array.isArray(args.pitfalls)
                ? args.pitfalls.map((p) => String(p))
                : undefined;
              const verification =
                typeof args.verification === "string" ? args.verification : undefined;

              const res = agentPrefs.autoMemoryEnabled
                ? distillProceduralSkill({
                    name,
                    description,
                    triggers,
                    procedure,
                    pitfalls,
                    verification,
                  })
                : { ok: false, slug: name, error: "Auto-memory is disabled in settings." };
              send("tool_call", {
                name: "learn_skill",
                path: res.slug,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "session_search") {
              const query = String(args.query ?? "").trim();
              const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
              const { data: userConvs } = await auth.db
                .from("conversations")
                .select("id, title")
                .eq("user_id", auth.userId)
                .order("updated_at", { ascending: false })
                .limit(25);
              const convList = (userConvs ?? []) as Array<{ id: string; title?: string | null }>;
              const titleById = new Map(convList.map((c) => [c.id, c.title ?? "Untitled session"]));
              const convIds = convList.map((c) => c.id);
              let snippets: ReturnType<typeof rankSessionSnippets> = [];
              if (convIds.length > 0 && query) {
                const { data: msgRows } = await auth.db
                  .from("messages")
                  .select("conversation_id, role, content, created_at")
                  .in("conversation_id", convIds)
                  .order("created_at", { ascending: false })
                  .limit(250);
                const mapped = ((msgRows ?? []) as Array<{
                  conversation_id: string;
                  role: string;
                  content: string | null;
                  created_at: string;
                }>).map((r) => ({
                  conversationId: r.conversation_id,
                  title: titleById.get(r.conversation_id),
                  role: r.role,
                  content: r.content ?? "",
                  createdAt: r.created_at,
                }));
                snippets = rankSessionSnippets(query, mapped, limit);
              }
              send("tool_call", {
                name: "session_search",
                path: query,
                count: snippets.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ query, count: snippets.length, matches: snippets }),
              });
            } else if (call.name === "lsp_diagnostics") {
              const targetPath = String(args.path ?? "").trim();
              const res = canUseLocalFs
                ? (preExecutedLspDiag.get(call.id) ??
                  (await getFileDiagnostics(targetPath, currentLocalCwd)))
                : {
                    ok: false,
                    language: "unknown",
                    diagnostics: [],
                    summary: "LSP diagnostics require local desktop workspace mode.",
                  };
              send("tool_call", {
                name: "lsp_diagnostics",
                path: targetPath,
                count: res.diagnostics.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(res),
              });
            } else if (call.name === "read_skill") {
              const requested = String(args.name ?? "").trim().toLowerCase();
              const matched = enabledSkills.find(
                (s) =>
                  s.slug.toLowerCase() === requested ||
                  s.name.toLowerCase() === requested ||
                  s.id.toLowerCase() === requested
              );
              const matchedSlugLower = matched?.slug.toLowerCase() || "";
              const alreadyLoaded = Boolean(matchedSlugLower && loadedSkillSlugs.has(matchedSlugLower));
              if (!alreadyLoaded) {
                send("tool_call", {
                  name: "read_skill",
                  path: matched?.name || requested,
                });
              }
              if (matched) {
                loadedSkillSlugs.add(matchedSlugLower);
                usedSkillsMap.set(matched.slug, {
                  slug: matched.slug,
                  name: matched.name,
                  mode: "auto",
                  sourceLabel: matched.sourceLabel,
                });
                syncSkillsUsed();
              }
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: matched
                  ? alreadyLoaded
                    ? JSON.stringify({
                        ok: true,
                        alreadyLoaded: true,
                        slug: matched.slug,
                        note: "This skill is already loaded in your active context. Do not call read_skill for it again; follow its instructions directly.",
                      })
                    : matched.content.slice(0, 12_000)
                  : JSON.stringify({
                      error: `Skill "${args.name}" is not installed or is currently disabled.`,
                    }),
              });
            } else if (call.name === "load_mcp_tools") {
              const serverFilter = typeof args.server === "string" ? args.server : undefined;
              const queryFilter = typeof args.query === "string" ? args.query : undefined;
              const resolved = resolveLazyMcpToolSchemas(activeMcpBindings, {
                server: serverFilter,
                query: queryFilter,
              });
              for (const t of resolved.tools) {
                const binding = mcpBindingMap.get(t.name);
                if (binding && !loadedLazyMcpTools.has(t.name)) {
                  loadedLazyMcpTools.set(t.name, {
                    type: "function",
                    function: {
                      name: binding.functionName,
                      description: `[MCP: ${binding.server.name}] ${binding.tool.description}`.slice(0, 260),
                      parameters: t.parameters as OpenAI.FunctionParameters,
                    },
                  });
                }
              }
              toolsUsed.push("load_mcp_tools");
              send("tool_call", {
                name: "load_mcp_tools",
                path: serverFilter || queryFilter || "all",
                count: resolved.tools.length,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(resolved),
              });
            } else if (mcpBindingMap.has(call.name)) {
              const binding = mcpBindingMap.get(call.name)!;
              const mcpRes =
                preExecutedMcp.get(call.id) ??
                (await callMcpServerTool(
                  binding.server,
                  binding.tool.name,
                  args,
                  binding.tool.inputSchema
                ));
              if (
                mcpRes.ok &&
                hadFileEdits &&
                /(?:check[-_ ]?script|live[-_ ]?reload|execute[-_ ]?file)$/i.test(
                  binding.tool.name
                )
              ) {
                hadVerification = true;
              }
              send("tool_call", {
                name: "mcp_tool",
                path: `${binding.server.name} / ${binding.tool.name}`,
              });
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: mcpRes.ok
                  ? mcpRes.output
                  : JSON.stringify({
                      error: mcpRes.error || "MCP tool execution failed",
                      output: mcpRes.output,
                    }),
              });
            } else {
              chatMessages.push({
                role: "tool",
                tool_call_id: call.id,
                content: `Unknown tool: ${call.name}`,
              });
            }

            // PostToolUse Self-Healing Hook: attach deterministic `suggestedRecovery` pivot hints
            // whenever a tool fails or hits a known Windows/tray/CDP/search/editor snag.
            const targetHint =
              typeof args.path === "string"
                ? args.path
                : typeof args.symbol === "string"
                  ? args.symbol
                  : typeof args.focus_query === "string"
                    ? args.focus_query
                    : typeof args.url === "string"
                      ? args.url
                      : typeof args.query === "string"
                        ? args.query
                        : typeof args.command === "string"
                          ? args.command.slice(0, 240)
                          : undefined;
            const lastToolMsg = chatMessages[chatMessages.length - 1];
            if (
              lastToolMsg &&
              lastToolMsg.role === "tool" &&
              lastToolMsg.tool_call_id === call.id &&
              typeof lastToolMsg.content === "string" &&
              lastToolMsg.content.startsWith("{")
            ) {
              try {
                const parsedToolObj = JSON.parse(lastToolMsg.content) as Record<string, unknown>;
                if (parsedToolObj && typeof parsedToolObj === "object" && !Array.isArray(parsedToolObj)) {
                  const enriched = withToolRecovery(call.name, args, parsedToolObj);
                  if (enriched !== parsedToolObj) {
                    lastToolMsg.content = JSON.stringify(enriched);
                  }
                  const exitCode =
                    typeof parsedToolObj.exitCode === "number" ? parsedToolObj.exitCode : undefined;
                  const toolOk =
                    parsedToolObj.ok !== false &&
                    !parsedToolObj.error &&
                    !parsedToolObj.blocked &&
                    (exitCode === undefined || exitCode === 0);
                  traceRecorder.recordTool({
                    name: call.name,
                    ok: toolOk,
                    durationMs: Date.now() - toolStartedAt,
                    error: !toolOk
                      ? String(parsedToolObj.error || (exitCode !== undefined ? `exitCode=${exitCode}` : "failed"))
                      : undefined,
                    target: targetHint,
                  });
                }
              } catch {
                traceRecorder.recordTool({
                  name: call.name,
                  ok: true,
                  durationMs: Date.now() - toolStartedAt,
                  target: targetHint,
                });
              }
            } else {
              traceRecorder.recordTool({
                name: call.name,
                ok: true,
                durationMs: Date.now() - toolStartedAt,
                target: targetHint,
              });
            }

            stuckDetector.recordAction(call.name, targetHint || "");
            if (
              !hadFileEdits &&
              (call.name === "read_file" ||
                call.name === "search_code" ||
                call.name === "find_symbol" ||
                call.name === "list_files" ||
                call.name === "repo_map" ||
                call.name === "find_callers" ||
                call.name === "read_symbol" ||
                call.name === "semantic_code_search" ||
                call.name === "lsp_query")
            ) {
              explorationCallsBeforeEdit += 1;
            }
          }

          // Flush deferred system nudges AFTER all tool responses in this batch so
          // assistant(tool_calls) -> tool[] pairing is never split by a mid-batch system message.
          for (const nudge of pendingSystemNudges) {
            chatMessages.push({ role: "system", content: nudge });
          }

          // Soft Web Research Pacing Nudge (prevents 40-call over-research on normal Q&A turns)
          if (
            !autoDeepResearch &&
            !webPacingNudged &&
            loopBreaker.getWebCallCount() >= 8
          ) {
            webPacingNudged = true;
            traceRecorder.recordGuard("web_pacing:synthesize_nudge");
            chatMessages.push({
              role: "system",
              content:
                "<web_pacing_nudge>\nYou have already executed 8+ web_search/scrape_url calls in this turn. Synthesize your verified findings into a concise, well-cited answer NOW unless one critical concrete fact is still missing (hard budget caps at 12 calls).\n</web_pacing_nudge>",
            });
          }

          // Track serial single-tool streaks & adaptive effort signals across steps
          const stepHadError = traceRecorder.hadToolErrorSince(stepToolStartIdx);
          lastStepHadToolError = stepHadError;
          const latestDigest = stuckDetector.getLastTestDigest();
          const ranCleanVerifyThisStep =
            !stepHadError &&
            calls.some((c) => c.name === "run_verification" || c.name === "preview_web");
          if (calls.some((c) => c.name === "write_file" || c.name === "edit_file")) {
            lastVerificationClean = false;
          } else if (
            ranCleanVerifyThisStep ||
            (!stepHadError && latestDigest !== null && latestDigest.failedCount === 0 && latestDigest.errorCount === 0)
          ) {
            lastVerificationClean = true;
          }
          let stepVerifyRan = false;
          let stepVerifyFailed = false;
          let stepVerifyErrText = "";
          let stepVerifyTarget = "";
          for (const c of calls) {
            let cTarget = "";
            try {
              const parsedC = JSON.parse(c.arguments || "{}") as Record<string, unknown>;
              cTarget = String(
                parsedC.command ??
                  parsedC.cmd ??
                  parsedC.CommandLine ??
                  parsedC.script ??
                  parsedC.target ??
                  parsedC.path ??
                  parsedC.url ??
                  ""
              );
            } catch {
              cTarget = "";
            }
            if (!isVerificationCommand(c.name, cTarget)) continue;
            stepVerifyRan = true;
            if (!stepVerifyFailed) {
              stepVerifyTarget = cTarget;
            }
            const matchingToolMsg = [...chatMessages]
              .reverse()
              .find((m) => m.role === "tool" && m.tool_call_id === c.id);
            const rawContent =
              matchingToolMsg && typeof matchingToolMsg.content === "string"
                ? matchingToolMsg.content
                : "";
            if (rawContent.startsWith("{")) {
              try {
                const obj = JSON.parse(rawContent) as Record<string, unknown>;
                const ec = typeof obj.exitCode === "number" ? obj.exitCode : 0;
                if (obj.ok === false || ec !== 0 || Boolean(obj.error)) {
                  stepVerifyFailed = true;
                  stepVerifyTarget = cTarget;
                  stepVerifyErrText = extractVerifyErrorWindow(obj);
                }
              } catch {
                // Ignore non-JSON
              }
            }
          }
          if (stepVerifyRan && !isPlanMode && !isDesktopControlTurn) {
            if (!stepVerifyFailed) {
              verifyRetryTracker.recordPass();
            } else {
              const retryDecision = verifyRetryTracker.recordFailure(
                stepVerifyErrText,
                stepVerifyTarget
              );
              traceRecorder.recordGuard(
                retryDecision.status === "hard_stop"
                  ? retryDecision.errorKind === "environment" &&
                    retryDecision.effectiveMaxAttempts < retryDecision.maxAttempts
                    ? `verify_retry:env_cap_${retryDecision.effectiveMaxAttempts}`
                    : `verify_retry:hard_cap_${retryDecision.maxAttempts}`
                  : retryDecision.status === "pivot_hypothesis"
                    ? "verify_retry:pivot_hypothesis"
                    : `verify_retry:attempt_${retryDecision.attempt}`
              );
              chatMessages.push({
                role: "system",
                content: retryDecision.directive,
              });
            }
          }

          // If the agent made clean unblocked forward progress in this step, clear transient loop-breaker state
          if (
            blockedCallsInStep === 0 &&
            calls.some(
              (c) =>
                c.name === "edit_file" ||
                c.name === "write_file" ||
                c.name === "run_command" ||
                c.name === "run_verification" ||
                c.name.startsWith("mcp__")
            )
          ) {
            unrecoveredLoopBreaker = false;
          }

          if (!isPlanMode && !isDesktopControlTurn) {
            const batchTip = serialBatchTracker.recordStep(calls.map((c) => c.name));
            if (batchTip) {
              traceRecorder.recordGuard("efficiency:serial_batch_tip");
              chatMessages.push({
                role: "system",
                content: `<efficiency_tip>\n${batchTip}\n</efficiency_tip>`,
              });
            }
          }

          // OpenHands-inspired Oscillation & Blind Re-Read Stuck Detector:
          if (!isPlanMode && !isDesktopControlTurn && canUseLocalFs) {
            const oscSignal = stuckDetector.checkOscillationOrReadLoop();
            if (oscSignal.stuck && oscSignal.directive) {
              unrecoveredStuckDetector = true;
              traceRecorder.recordGuard(`stuck_detector:${oscSignal.kind || "loop"}`);
              send("intelligence_event", {
                kind: "critic",
                label:
                  oscSignal.kind === "oscillation_ab_loop"
                    ? "Stuck: Oscillation Pivot"
                    : "Stuck: Re-Read Pivot",
                detail: oscSignal.reason,
              });
              chatMessages.push({
                role: "system",
                content: `<stuck_pivot_directive>\n${oscSignal.directive}\n</stuck_pivot_directive>`,
              });
            }
          }

          // Two-Stage Escalating Anti-Analysis-Paralysis Pacing Guard (giant repos like 6,000-file Django):
          // Stage 1: after >=7 steps & >=14 reads/searches OR >110s with 0 edits, push hypothesis-first edit+test.
          // Stage 2: after >=12 steps & >=22 reads/searches OR >200s with 0 edits, issue mandatory edit-test checkpoint.
          const elapsedBeforeEditMs = Date.now() - turnLoopStartedAt;
          if (
            !hadFileEdits &&
            !isPlanMode &&
            !isDesktopControlTurn &&
            canUseLocalFs
          ) {
            if (
              actionPacingStage === 0 &&
              ((step >= 7 && explorationCallsBeforeEdit >= 14) ||
                (elapsedBeforeEditMs >= 110_000 && explorationCallsBeforeEdit >= 8))
            ) {
              actionPacingStage = 1;
              traceRecorder.recordGuard("action_pacing:stage1");
              chatMessages.push({
                role: "system",
                content:
                  "<action_pacing_nudge level=\"1\">\nYou have spent 7+ steps / 14+ read/search calls (or >110s) with 0 file edits yet. Stop broad codebase/git-history exploration — synthesize your best root-cause hypothesis NOW, apply your minimal surgical patch with `edit_file`, and immediately run the targeted test suite. Real test pass/fail output converges far faster than speculative reading.\n</action_pacing_nudge>",
              });
            } else if (
              actionPacingStage === 1 &&
              ((step >= 12 && explorationCallsBeforeEdit >= 22) ||
                elapsedBeforeEditMs >= 200_000)
            ) {
              actionPacingStage = 2;
              traceRecorder.recordGuard("action_pacing:stage2_mandatory");
              chatMessages.push({
                role: "system",
                content:
                  "<action_pacing_nudge level=\"2\" mandatory=\"true\">\nMANDATORY EDIT-TEST CHECKPOINT: You have completed 12+ steps / 22+ reads (or >200s) with ZERO edits applied. Do NOT call `search_code`, `git log`, or read unrelated files on your next step. Apply your best minimal surgical `edit_file` to the primary suspect source file on THIS VERY NEXT STEP and run the test suite right away so concrete test feedback guides your next refinement!\n</action_pacing_nudge>",
              });
            }
          }

          // If the model already delivered a substantive final answer alongside `update_plan`,
          // we applied the plan update while keeping the answer — exit cleanly now!
          if (preserveFinalWithPlanOnly) {
            break;
          }

          // Hard loop-breaker escalation: if every tool call in this step was blocked repeatedly,
          // force an immediate tool-free final wrap-up instead of looping forever.
          if (calls.length > 0 && blockedCallsInStep === calls.length) {
            consecutiveBlockedSteps += 1;
            totalBlockedSteps += 1;
            if (consecutiveBlockedSteps >= 4 || totalBlockedSteps >= 8) {
              exitedByLoopBreaker = true;
              if (assistantText.trim().length >= 80) {
                break;
              }
              forceFinalWrapUp = true;
            }
          } else {
            consecutiveBlockedSteps = 0;
          }

          // Stop immediately once an interactive ask_user dock has been shown — avoids wasting an extra
          // 15-25s LLM round-trip & quota just to emit a filler line above the clickable options.
          if (emittedInteractiveAskUser) {
            if (!assistantText.trim()) {
              const isIndonesianPrompt =
                /\b(saya|aku|tolong|buatkan|pilih|buka|coba|pakai|dengan|untuk|yang|tidak|bisa|sudah|belum|lanjut)\b/i.test(
                  message
                );
              const askCaption = isIndonesianPrompt
                ? "Silakan pilih opsi di atas untuk melanjutkan."
                : "Please select your preferred options above to continue.";
              assistantText = askCaption;
              send("delta", { text: askCaption });
            }
            break;
          }

          if (emittedInteractivePlan) {
            break;
          }

          if (turnDirectVisionImages.length > 0) {
            chatMessages.push({
              role: "user",
              content: [
                {
                  type: "text",
                  text: `[Attached live screenshot(s): ${turnDirectVisionImages.map((i) => i.label).join(", ")}]`,
                },
                ...turnDirectVisionImages.slice(-2).map((img) => ({
                  type: "image_url" as const,
                  image_url: { url: img.dataUrl },
                })),
              ],
            });
          }
        }

        // Finalize committed checklist cleanly without ever appending bogus steps:
        // - Normal completion: mark remaining non-terminal steps `done` so nothing is stuck in `in_progress`.
        // - Step-limit / timeout wrap-up (`exitedByLimit`): preserve already-`done`/`skipped`/`failed` steps and
        //   demote unfinished `in_progress` steps back to `pending`.
        const hasPlanApprovalItem = collectedToolItems.some((i) => i.kind === "plan_approval");
        if (currentPlanSteps.length > 0) {
          currentPlanSteps = currentPlanSteps.map((s) => {
            if (s.status === "failed" || s.status === "skipped") return s;
            if (isPlanMode || hasPlanApprovalItem) {
              return { ...s, status: "pending" as const };
            }
            if (exitedByLimit) {
              return {
                ...s,
                status: s.status === "done" ? ("done" as const) : ("pending" as const),
              };
            }
            return { ...s, status: "done" as const };
          });
          if (hasPlanApprovalItem) {
            // The Ghost Plan Approval Card already renders the structured steps cleanly — avoid duplicate checklist
            syncPlanToClient(false);
          } else {
            syncPlanToClient(true);
          }
        }

        if (!turnEmittedInteractivePlan) {
          const cleanedFinalText = stripMetaSelfTalk(assistantText);
          if (cleanedFinalText !== assistantText.trim() && cleanedFinalText) {
            assistantText = cleanedFinalText;
            send("replace_text", { text: assistantText });
          }
        }

        if (
          isPlanMode &&
          assistantText.trim() &&
          !collectedToolItems.some((i) => i.kind === "ask_user" || i.kind === "plan_approval")
        ) {
          const structuredPlan = buildPlanApprovalPayload({
            assistantText,
            planSteps: currentPlanSteps,
            trigger: planTrigger ?? "manual",
            userPrompt: message,
          });
          const approvalItem: PlanApprovalItem = {
            id: `plan_approval_${randomUUID()}`,
            kind: "plan_approval",
            status: "pending",
            ...structuredPlan,
          };
          collectedToolItems.push(approvalItem);
          send("plan_approval", approvalItem);
        }

        const effectivePlanShown =
          isPlanMode || collectedToolItems.some((i) => i.kind === "plan_approval");

        // Smart implicit question fallback: if the model ended with a clear confirmation
        // or numbered choice question without calling `ask_user`, auto-dock clickable options!
        if (
          !effectivePlanShown &&
          !lockSecondInterview &&
          assistantText.trim() &&
          !collectedToolItems.some((i) => i.kind === "ask_user")
        ) {
          const implicitQs = extractImplicitUserQuestion(assistantText);
          if (implicitQs && implicitQs.length > 0) {
            const qItem: UserQuestionItem = {
              id: `ask_auto_${randomUUID().slice(0, 8)}`,
              kind: "ask_user",
              questions: implicitQs,
              status: "pending",
            };
            collectedToolItems.push(qItem);
            send("ask_user", qItem);
          }
        }

        // Smart Follow-up Chips: 2-3 1-click proactive next-step actions right below the reply
        const followUpChips = generateSmartFollowUpChips({
          toolsUsed,
          hadDeepResearch,
          hadFileEdits,
          hadVerification,
          hadDesktopControl,
          lastDesktopAction,
          hasAskUser: collectedToolItems.some((i) => i.kind === "ask_user"),
          isPlanMode: effectivePlanShown,
          userMessage: message,
        });
        if (followUpChips.length > 0) {
          const chipsItem: FollowUpSuggestionsItem = {
            id: `chips_${randomUUID().slice(0, 8)}`,
            kind: "follow_up_chips",
            chips: followUpChips,
          };
          collectedToolItems.push(chipsItem);
          send("follow_up_chips", chipsItem);
        }

        if (request.signal.aborted) {
          await persistPartialOnInterrupt("Stopped by user.");
          return;
        }

        // Auto-resolve any Google Vertex grounding / Bing / DDG redirect URLs in the final answer
        // (skipped in Local-Only Privacy Mode or when present_plan card already owns the display).
        if (!turnEmittedInteractivePlan && assistantText.trim() && !agentPrefs.localOnlyPrivacyMode) {
          const resolvedText = await resolveRedirectUrlsInMarkdown(assistantText);
          if (resolvedText !== assistantText) {
            assistantText = resolvedText;
            send("replace_text", { text: assistantText });
          }
        }

        const fallbackContent =
          collectedToolItems.length > 0 ? "Langkah selesai dijalankan." : "";

        const finalContentText = assistantText.trim() || fallbackContent;
        const persistFinalAttempts: Array<AgentToolItem[] | null> =
          collectedToolItems.length > 0
            ? [
                compactToolItemsForDb(collectedToolItems, { maxTotalChars: 420_000 }),
                compactToolItemsForDb(collectedToolItems, {
                  maxTotalChars: 120_000,
                  ultraSlim: true,
                }),
                null,
              ]
            : [null];

        let savedMsg: {
          id: string;
          conversation_id: string;
          role: string;
          content: string;
          tool_calls: unknown;
          model_used: string | null;
          created_at: string;
        } | null = null;
        if (pendingUserInsert) {
          await pendingUserInsert;
          pendingUserInsert = null;
        }
        for (const candidateTools of persistFinalAttempts) {
          const { data, error } = await auth.db
            .from("messages")
            .insert({
              conversation_id: activeConversationId,
              role: "assistant",
              content: finalContentText,
              tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
              model_used: modelUsed,
            })
            .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
            .single();
          if (!error && data) {
            savedMsg = data;
            break;
          }
        }

        await auth.db
          .from("conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", activeConversationId);

        if (activeConversationId) {
          recordLocalSessionMessage({
            conversationId: activeConversationId,
            workspaceCwd: canUseLocalFs ? currentLocalCwd : undefined,
            message: {
              id: savedMsg?.id,
              role: "assistant",
              content: finalContentText,
              modelUsed,
              toolCalls: collectedToolItems,
              createdAt: savedMsg?.created_at,
            },
          });
        }

        const emittedFinalMessage = savedMsg ?? {
          id: `local_${randomUUID()}`,
          conversation_id: activeConversationId,
          role: "assistant",
          content: finalContentText,
          tool_calls:
            collectedToolItems.length > 0
              ? compactToolItemsForDb(collectedToolItems, { maxTotalChars: 120_000, ultraSlim: true })
              : null,
          model_used: modelUsed,
          created_at: new Date().toISOString(),
        };

        const hasAwaitingApproval = collectedToolItems.some(
          (i) =>
            (i.kind === "ask_user" && !i.id.startsWith("ask_auto_")) ||
            i.kind === "plan_approval" ||
            (i.kind === "write_file" && i.status === "pending") ||
            (i.kind === "run_command" && i.status === "pending")
        );
        // Mid-turn pacing/dedupe/read-loop nudges that the model obeyed to deliver a clean,
        // substantive final answer must NOT falsely pause the Prompt Queue.
        // Only hard termination (`exitedByLoopBreaker` / `exitedByLimit`), unresolved failing-test
        // stuck detection, or an empty reply after a guard trigger count as abnormal.
        const hasSubstantiveFinalAnswer = assistantText.trim().length > 0;
        const effectiveLoopBreakerTriggered =
          exitedByLoopBreaker || (unrecoveredLoopBreaker && !hasSubstantiveFinalAnswer);
        const effectiveStuckDetected =
          (exitedByLimit && !exitedByLoopBreaker) ||
          unrecoveredTestStuckDetector ||
          (unrecoveredStuckDetector && !hasSubstantiveFinalAnswer);
        const turnOutcome = {
          ...evaluateTurnOutcome({
            aborted: false,
            errored: false,
            awaitingApproval: hasAwaitingApproval,
            stuckDetected: effectiveStuckDetected,
            loopBreakerTriggered: effectiveLoopBreakerTriggered,
            verificationFailed: lastVerificationFailed,
          }),
          checkpointId: turnCheckpointId,
        };
        if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
          try {
            setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sent");
          } catch {
            // Non-fatal queue status sync
          }
        }

        send("done", {
          conversationId: activeConversationId,
          modelUsed,
          fallbackFrom,
          message: emittedFinalMessage,
          turnOutcome,
        });

        // Closed-loop background trace persistence + self-learning reflection (runs AFTER SSE `done`, 0ms user delay)
        try {
          if (fallbackFrom && fallbackFrom !== modelUsed) {
            traceRecorder.recordFailover(fallbackFrom, modelUsed, "runtime_failover");
          }
          traceRecorder.transition("done");
          const finalTrace = traceRecorder.finalize({
            outcome: "success",
            assistantChars: finalContentText.length,
            modelUsed,
          });
          persistTurnTrace(finalTrace);
          if (agentPrefs.autoMemoryEnabled && message.trim()) {
            const prevSkillsUsed = (historyRows ?? [])
              .slice(1)
              .find((r) => r.role === "assistant");
            const prevToolsArr = Array.isArray(prevSkillsUsed?.tool_calls)
              ? (prevSkillsUsed.tool_calls as Array<{ kind?: string; skills?: Array<{ slug?: string; name?: string }> }>)
              : [];
            const prevSkillNames = prevToolsArr
              .filter((t) => t?.kind === "skills_used" && Array.isArray(t.skills))
              .flatMap((t) => (t.skills ?? []).map((s) => s.slug || s.name || "").filter(Boolean));

            reflectAndLearnFromTurn(finalTrace, {
              userMessage: message,
              assistantReply: finalContentText,
              previousTurnSkills: prevSkillNames,
              cwd: isLocalMode ? localCwd : undefined,
            });
          }
        } catch {
          // Non-fatal background learning failure
        }
      } catch (err) {
        if (request.signal.aborted) {
          await persistPartialOnInterrupt("Stopped by user.");
          try {
            if (fallbackFrom && fallbackFrom !== modelUsed) {
              traceRecorder.recordFailover(fallbackFrom, modelUsed, "runtime_failover");
            }
            const abortedTrace = traceRecorder.finalize({
              outcome: "aborted",
              assistantChars: assistantText.length,
              modelUsed,
              errorSummary: "Aborted by client/user",
            });
            persistTurnTrace(abortedTrace);
          } catch {
            // Non-fatal trace failure
          }
        } else {
          const info = isRateLimitOrRetryableError(err);
          const safeDetail = redactSecrets(info.message, knownSecrets);
          const shortMsg = info.rateLimited
            ? /switch model/i.test(safeDetail)
              ? safeDetail
              : "Rate limited by active gateway. Switch model or wait a moment."
            : `Gateway error: ${safeDetail}`;

          const interruptReason = info.rateLimited
            ? "Interrupted by rate limit."
            : "Interrupted by gateway error.";
          const savedPartial = await persistPartialOnInterrupt(interruptReason);
          const partialSaved = Boolean(savedPartial);

          if (savedPartial) {
            send("partial_saved", {
              conversationId: activeConversationId,
              modelUsed,
              fallbackFrom,
              message: savedPartial,
            });
          }

          send("error", {
            message: shortMsg,
            rateLimited: info.rateLimited,
            partialSaved,
          });

          try {
            if (fallbackFrom && fallbackFrom !== modelUsed) {
              traceRecorder.recordFailover(fallbackFrom, modelUsed, "runtime_failover");
            }
            const errTrace = traceRecorder.finalize({
              outcome: "error",
              assistantChars: assistantText.length,
              modelUsed,
              errorSummary: shortMsg.slice(0, 260),
            });
            persistTurnTrace(errTrace);
            if (agentPrefs.autoMemoryEnabled && message.trim()) {
              reflectAndLearnFromTurn(errTrace, {
                userMessage: message,
                assistantReply: assistantText,
                cwd: isLocalMode ? localCwd : undefined,
              });
            }
          } catch {
            // Non-fatal trace/learning failure
          }
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Bitter-Setup-Ms": String(Date.now() - reqStartMs),
    },
  });
}
