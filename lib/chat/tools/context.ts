import type { ChatRequestPayload } from "@/lib/chat/request-schema";
import type { ProjectVerificationResult } from "@/lib/project-intel";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";

type TurnVerification =
  | { status: "pending" | "passed" | "failed" }
  | { status: "skipped" | "unavailable"; reason: string };

export function projectVerificationState(result: ProjectVerificationResult): TurnVerification {
  return result.status === "skipped" || result.status === "unavailable"
    ? { status: result.status, reason: result.output }
    : { status: result.status };
}

export interface ToolTurnState {
  currentPlanSteps: import("@/lib/types").PlanStep[];
  turnEmittedInteractivePlan: boolean;
  assistantText: string;
  currentLocalCwd: string;
  hadDeepResearch: boolean;
  modelUsed: string;
  verification: TurnVerification;
  verificationEvidence?: VerificationEvidence | null;
  hadPreEditVerificationFailure?: boolean;
  hadEditAttempt?: boolean;
  failedEditAttempts?: number;
  hadCheckpointConflict?: boolean;
  lastConflictDetail?: string | null;
  unrecoveredLoopBreaker: boolean;
  unrecoveredStuckDetector: boolean;
  unrecoveredTestStuckDetector: boolean;
  hadFileEdits: boolean;
  hadSessionDocWrite?: boolean;
  consecutivePostEditTestFailures: number;
  tournamentEscalationSuggested: boolean;
  hadDesktopControl: boolean;
  lastDesktopAction: string | undefined;
  hadMouseOrTypeAction: boolean;
  taintSources?: string[];
  teamBudget?: import("@/lib/subagents/team-budget").TeamBudgetLedger;
}

export interface ToolStepState {
  emittedInteractiveAskUser: boolean;
  emittedInteractivePlan: boolean;
  blockedCallsInStep: number;
}

export interface ToolExecutionContext {
  args: Record<string, unknown>;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  call: import("@/lib/stream-guard").ParsedToolCall;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  chatMessages: import("openai/resources/chat/completions/completions").ChatCompletionMessageParam[];
  toolsUsed: string[];
  message: string;
  syncPlanToClient: (persist?: boolean, allowEmpty?: boolean) => void;
  planTrigger: "auto" | "manual" | null;
  isPlanMode: boolean;
  canUseLocalFs: boolean;
  preExecutedWebSearch: Map<string, { query: string; results: import("@/lib/web-tools").WebSearchResult[]; error?: string | undefined; }>;
  preExecutedScrapeUrl: Map<string, { url: string; title?: string | undefined; content?: string | undefined; links?: { text: string; href: string; }[] | undefined; metadata?: Record<string, string> | undefined; structuredData?: Record<string, unknown>[] | undefined; headings?: string[] | undefined; tables?: string[] | undefined; renderedVia?: "direct" | "jina-reader" | "live-browser-cdp" | "social-api" | "pdf-extract" | undefined; error?: string | undefined; }>;
  attachments: NonNullable<ChatRequestPayload["attachments"]>;
  effectivePreset: string;
  liveIds: string[];
  request: Request;
  turnDirectVisionImages: { label: string; dataUrl: string; }[];
  cleanPreviewCounts: Map<string, number>;
  preExecutedGenerateImage: Map<string, import("@/lib/web-preview").GenerateVisualAssetResult>;
  preExecutedListFiles: Map<string, { resolvedDir: string; entries: string[]; error?: string | undefined; }>;
  fileMap: Map<string, string>;
  preExecutedReadFile: Map<string, { resolvedPath: string; content?: string | undefined; error?: string | undefined; }>;
  fileTimeTracker: import("@/lib/code-intel").FileTimeTracker;
  fileReadDedupCache: import("@/lib/efficiency-engine").FileReadDedupCache;
  step: number;
  preExecutedSearchCode: Map<string, { root: string; query: string; matches: import("@/lib/code-intel").CodeSearchMatch[]; filesScanned: number; truncated: boolean; error?: string | undefined; }>;
  preExecutedFindSymbol: Map<string, { symbol: string; definitions: import("@/lib/code-intel").SymbolLocation[]; references: import("@/lib/code-intel").SymbolLocation[]; filesScanned: number; error?: string | undefined; }>;
  preExecutedRepoMap: Map<string, import("@/lib/code-graph/types").RepoMapResult>;
  preExecutedFindCallers: Map<string, import("@/lib/code-graph/types").FindCallersResult>;
  preExecutedReadSymbol: Map<string, import("@/lib/code-graph/types").ReadSymbolResult>;
  preExecutedLspQuery: Map<string, import("@/lib/lsp-engine").LspQueryResult>;
  preExecutedSemanticSearch: Map<string, import("@/lib/semantic-code-search").SemanticCodeSearchResult>;
  preExecutedDepGraph: Map<string, { root: string; totalFiles: number; totalEdges: number; focus?: { file: string; imports: string[]; importedBy: string[]; } | undefined; topHubs: { file: string; importedByCount: number; importsCount: number; }[]; circularDeps: [string, string][]; }>;
  preExecutedGitInspect: Map<string, { ok: boolean; command: string; output: string; exitCode: number; }>;
  turnCheckpointId: string;
  checkpointOwner: { conversationId: string; userMessageId: string; workspaceCwd: string; } | undefined;
  strategyTracker: import("@/lib/agent-brain").AdaptiveStrategyTracker;
  pendingSystemNudges: string[];
  writeFileCountByPath: Map<string, number>;
  auth: import("@/lib/auth").AuthContext;
  activeWorkspaceId: string;
  knownSecrets: string[];
  isLocalMode: boolean;
  workspaceName: string;
  stuckDetector: import("@/lib/swe-diagnostics").SemanticStuckDetector;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  isDesktopControlTurn: boolean;
  controlDeviceAuthorized: boolean;
  isActiveDesktopContext: boolean;
  computerUseGuard: import("@/lib/mouse-control").ComputerUseActionGuard;
  historyRows: ({ id: string; role: string; content: string; tool_calls: unknown; } | { role: string; content: string; tool_calls: null; })[];
  subagentModelChain: string[];
  modelChain: string[];
  liveCatalog: { models: import("@/lib/models").AvailableModel[]; live: boolean; };
  activeConversationId: string | undefined;
  workspaceId: string | undefined;
  agentPrefs: import("@/lib/agent-context").AgentPreferences;
  localCwd: string;
  preExecutedLspDiag: Map<string, import("@/lib/lsp-types").FileDiagnosticsResult>;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  loadedSkillSlugs: Set<string>;
  usedSkillsMap: Map<string, import("@/lib/types").SkillUsedEntry>;
  syncSkillsUsed: () => void;
  activeMcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  mcpBindingMap: Map<string, import("@/lib/mcp-client").ActiveMcpToolBinding>;
  loadedLazyMcpTools: Map<string, import("openai/resources/chat/completions/completions").ChatCompletionTool>;
  preExecutedMcp: Map<string, { ok: boolean; output: string; error?: string | undefined; }>;
  toolTurn: ToolTurnState;
  toolStep: ToolStepState;
}

export type ToolExecutionResult = "continue" | "break" | "return" | void;
export type ToolHandler = (context: ToolExecutionContext) => ToolExecutionResult | Promise<ToolExecutionResult>;

export function recordToolEditFailure(
  toolTurn: ToolTurnState,
  detail: string | null,
  isConflict: boolean
): void {
  toolTurn.failedEditAttempts = (toolTurn.failedEditAttempts ?? 0) + 1;
  if (isConflict) {
    toolTurn.hadCheckpointConflict = true;
    toolTurn.lastConflictDetail = detail;
  }
}

export function invalidateTurnVerification(toolTurn: ToolTurnState): void {
  if (toolTurn.verification.status === "failed") {
    toolTurn.hadPreEditVerificationFailure = true;
  }
  toolTurn.verification = { status: "pending" };
  if (toolTurn.verificationEvidence) {
    toolTurn.verificationEvidence = {
      ...toolTurn.verificationEvidence,
      stale: true,
    };
  }
}

export function createToolTurnState(modelUsed: string, currentLocalCwd: string): ToolTurnState {
  return {
    assistantText: "",
    modelUsed,
    currentLocalCwd,
    currentPlanSteps: [],
    hadDeepResearch: false,
    hadFileEdits: false,
    hadSessionDocWrite: false,
    verification: { status: "pending" },
    verificationEvidence: null,
    hadPreEditVerificationFailure: false,
    hadEditAttempt: false,
    failedEditAttempts: 0,
    hadCheckpointConflict: false,
    lastConflictDetail: null,
    consecutivePostEditTestFailures: 0,
    unrecoveredLoopBreaker: false,
    unrecoveredStuckDetector: false,
    unrecoveredTestStuckDetector: false,
    tournamentEscalationSuggested: false,
    hadDesktopControl: false,
    hadMouseOrTypeAction: false,
    taintSources: [],
    lastDesktopAction: undefined,
    turnEmittedInteractivePlan: false,
  };
}
