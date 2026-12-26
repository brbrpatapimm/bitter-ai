import type { TurnOutcomeItem } from "@/lib/chat/turn-outcome/types";

export type { TurnOutcomeItem };

export type ToolCallStatus = "pending" | "applied" | "rejected" | "executed" | "denied";

export type ToolCall = {
  id: string;
  name: string;
  title?: string;
  description?: string;
  status: ToolCallStatus;
  input?: unknown;
  output?: unknown;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  logs?: string[];
  steps?: ToolCall[];
};

export type AgentExecutionMode = "auto" | "plan";
export type EffortLevel = "low" | "medium" | "high" | "max";
export type OutputStyle = "concise" | "detailed" | "explanatory" | "custom";

export type PersonalizationTraitId =
  | "direct"
  | "adaptive_stance"
  | "critical"
  | "mentor"
  | "casual"
  | "formal"
  | "code_first"
  | "no_tables"
  | "no_filler"
  | "no_emoji";

export type ResponseLength = "short" | "balanced" | "detailed";
export type ResponseLanguage = "auto" | "indotech" | "id" | "en";
export type LiveUpdateVerbosity = "off" | "brief" | "detailed";

export interface PersonalizationConfig {
  traits: PersonalizationTraitId[];
  responseLength: ResponseLength;
  language: ResponseLanguage;
  liveUpdate: LiveUpdateVerbosity;
  customInstructions: string;
}

export interface FileProposal {
  id: string;
  kind: "write_file";
  path: string;
  originalContent: string;
  proposedContent: string;
  status: ToolCallStatus;
}

export interface CommandRequest {
  id: string;
  kind: "run_command";
  command: string;
  allowed: boolean;
  reason?: string;
  output?: string;
  exitCode?: number;
  status: ToolCallStatus;
}

export interface PlanStep {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface PlanChecklistItem {
  id: string;
  kind: "plan";
  steps: PlanStep[];
}

export interface PlanApprovalItem {
  id: string;
  kind: "plan_approval";
  status: "pending" | "approved";
  trigger?: "manual" | "auto";
  title?: string;
  summary?: string;
  steps?: string[];
  lang?: "id" | "en";
}

export type SubagentFailureKind =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "connection"
  | "aborted"
  | "client_init"
  | "cooldown"
  | "budget"
  | "empty_report"
  | "config_conflict"
  | "unknown";

export interface SubagentAttemptRecord {
  model: string;
  outcome: "success" | "failed";
  failureKind?: SubagentFailureKind;
  durationMs: number;
  phase?: "client_init" | "request" | "synthesis";
  reason?: string;
}

export interface SubagentRunResult {
  id: string;
  groupId?: string;
  role: string;
  prompt: string;
  status: "running" | "done" | "failed";
  routingMode?: "inherit_parent" | "auto" | "custom";
  requestedModel?: string;
  modelUsed?: string;
  lastAttemptedModel?: string;
  failureKind?: SubagentFailureKind;
  attempts?: SubagentAttemptRecord[];
  queueWaitMs?: number;
  usageSource?: "measured" | "estimated" | "na";
  tokensTotal?: number;
  stepsCount: number;
  summary: string;
  durationMs?: number;
  error?: string;
}

export interface SubagentGroupItem {
  id: string;
  kind: "subagent_group";
  agents: SubagentRunResult[];
  autoSpawned?: boolean;
}

export interface ImagePreviewItem {
  id: string;
  kind: "image_preview";
  title: string;
  subtitle?: string;
  dataUrl: string;
  width?: number;
  height?: number;
  capturedAt?: string;
}

export interface VisualDiffItem {
  id: string;
  kind: "visual_diff";
  title: string;
  beforeLabel: string;
  afterLabel: string;
  beforeDataUrl: string;
  afterDataUrl: string;
  capturedAt?: string;
}

export interface UiReferenceOption {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  html: string;
}

export interface UiReferenceShowcaseItem {
  id: string;
  kind: "ui_references";
  title: string;
  summary?: string;
  options: UiReferenceOption[];
}

export interface LiveUpdateItem {
  id: string;
  kind: "live_update";
  text: string;
  phase?: "lead" | "progress";
  createdAt?: string;
}

export interface SkillUsedEntry {
  slug: string;
  name: string;
  mode: "auto" | "manual";
  sourceLabel?: string;
}

export interface SkillsUsedItem {
  id: string;
  kind: "skills_used";
  skills: SkillUsedEntry[];
}

export interface UserQuestionSpec {
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

export interface UserQuestionItem {
  id: string;
  kind: "ask_user";
  questions: UserQuestionSpec[];
  status: "pending" | "answered" | "dismissed";
}

export interface ResearchSourceEntry {
  index: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  sourceType?: "web" | "local";
  round?: number;
}

export interface ResearchSourcesItem {
  id: string;
  kind: "research_sources";
  topic: string;
  queriesRun: string[];
  sources: ResearchSourceEntry[];
  durationMs?: number;
  depth?: number;
  localDocsCount?: number;
  mode?: "speed" | "balanced" | "quality";
  focusSources?: string[];
  followUpQuestions?: string[];
}

export interface FollowUpChip {
  label: string;
  prompt: string;
}

export interface FollowUpSuggestionsItem {
  id: string;
  kind: "follow_up_chips";
  chips: FollowUpChip[];
}

export interface ScheduledAutomationItem {
  id: string;
  name: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  workspaceCwd?: string;
  createdAt: string;
  lastRunAt?: string | null;
  lastStatus?: "idle" | "running" | "ok" | "error" | "awaiting_approval" | "stopped";
  lastOutput?: string | null;
  runCount: number;
  timezone?: string;
  missedRunPolicy?: "skip" | "catch_up_one";
  paused?: boolean;
  nextRunAt?: string | null;
  requiresApproval?: boolean;
  runtimeScope?: "while_app_open";
  activeJobId?: string | null;
}

export type AgentToolItem =
  | FileProposal
  | CommandRequest
  | PlanChecklistItem
  | PlanApprovalItem
  | SubagentGroupItem
  | ImagePreviewItem
  | VisualDiffItem
  | SkillsUsedItem
  | UserQuestionItem
  | ResearchSourcesItem
  | FollowUpSuggestionsItem
  | UiReferenceShowcaseItem
  | LiveUpdateItem
  | TurnOutcomeItem;

export interface BackgroundAgentSession {
  key: string;
  conversationId: string | null;
  workspaceId: string;
  workspaceName: string;
  title: string;
  prompt: string;
  status: "queued" | "running" | "completed" | "error" | "stopped";
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  modelUsed?: string | null;
  latestStep?: string | null;
  stepsCount?: number;
  preview: string;
  fullOutput?: string | null;
  error?: string | null;
  unread?: boolean;
  /** Persistent server-side job fields (Git Worktree isolation + Review Diff & Merge) */
  serverJobId?: string | null;
  useWorktree?: boolean;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  worktreeState?: "none" | "active" | "merged" | "discarded";
  changedFiles?: string[];
  diffPreview?: string | null;
  /** Execution identity & liveness fields for lease-backed recovery */
  generation?: number;
  attempt?: number;
  revision?: number;
  lifecycleState?:
    | "queued"
    | "active"
    | "interrupted"
    | "awaiting_confirmation"
    | "failed"
    | "completed";
  userCancelled?: boolean;
  lastHeartbeatAt?: number | null;
}

export interface StreamingToolTrace {
  id: string;
  name: string;
  label: string;
  detail?: string;
}

export interface ProfileData {
  id: string;
  name: string | null;
  avatar_url: string | null;
  default_model: string;
  theme: "system" | "light" | "dark";
}

export interface WorkspaceData {
  id: string;
  name: string;
  created_at: string;
  local_path?: string | null;
  pinned?: boolean;
}

export interface WorkspaceFileData {
  id: string;
  workspace_id: string;
  path: string;
  content: string;
  storage_path: string | null;
  updated_at: string;
}

export interface ConversationData {
  id: string;
  workspace_id: string;
  title: string;
  model_preset: string;
  created_at: string;
  updated_at: string;
  last_message_preview?: string | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  dataUrl?: string;
  textContent?: string;
}

export interface QueuedChatMessage {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  createdAt: number;
}

export interface MessageData {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  tool_calls: AgentToolItem[] | null;
  model_used: string | null;
  created_at: string;
  attachments?: ChatAttachment[];
}

export interface CliTokenData {
  id: string;
  name: string;
  token_prefix: string;
  last_used_at: string | null;
  created_at: string;
}

export type WorkflowPreset =
  | "build_review_verify"
  | "plan_build_review"
  | "parallel_slices"
  | "deep_audit";

export type WorkflowAutonomy = "semi_auto" | "full_auto" | "manual";

export type EngineeringTaskStatus =
  | "backlog"
  | "in_progress"
  | "in_review"
  | "done"
  | "blocked";

export type EngineeringTaskPriority = "p0" | "p1" | "p2";

export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "merged"
  | "discarded"
  | "failed"
  | "stopped";

export type WorkflowStageStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "skipped"
  | "waiting";

export interface WorkflowReviewFinding {
  severity: "critical" | "high" | "medium" | "low";
  file: string;
  line?: number;
  issue: string;
  fix: string;
  resolved?: boolean;
  category?: string;
  impact?: string;
  evidence?: string;
  repro?: string;
  doneCriteria?: string;
  verifiedLocation?: boolean;
}

export interface WorkflowStageHandoff {
  scopeFiles: string[];
  summary: string;
  findings: WorkflowReviewFinding[];
  /** Full readable stage output preserved so detailed reports are never lost on parser fallback. */
  rawReport?: string | null;
  reviewIncomplete?: boolean;
  sameModelWarning?: boolean;
  patchFingerprint?: string | null;
  rejectedClaimsCount?: number;
  loopStopReason?: string | null;
  verification?: {
    command: string;
    exitCode: number;
    passed: boolean;
    outputTail: string;
  } | null;
  diffStats?: {
    filesChanged: number;
    insertions: number;
    deletions: number;
  } | null;
  generation?: number;
  changeClasses?: string[];
  verificationEvidence?: Array<Record<string, unknown>>;
  verificationDecision?: Record<string, unknown> | null;
  turnOutcome?: Record<string, unknown> | null;
  evidenceReview?: {
    approved: boolean;
    reasons: string[];
    unknownMandatoryClaimIds: string[];
    contradictedClaimIds: string[];
    echoedAuthorClaimIds: string[];
    recheckOnlyFiles: string[];
    staleOracle: boolean;
    stalePatch: boolean;
    oracleHash?: string | null;
    reviewedOracleHash?: string | null;
    claimsCount?: number;
  } | null;
}

export interface WorkflowStageRun {
  id: string;
  runId: string;
  stageIndex: number;
  stageKey: string;
  role: string;
  status: WorkflowStageStatus;
  modelUsed?: string | null;
  stepsCount: number;
  durationMs?: number | null;
  handoff?: WorkflowStageHandoff | null;
  error?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
}

export interface WorkflowRunData {
  id: string;
  taskId: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceCwd: string | null;
  title: string;
  prompt: string;
  preset: WorkflowPreset;
  autonomy: WorkflowAutonomy;
  model?: string | null;
  status: WorkflowRunStatus;
  currentStage: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  targetBranch: string | null;
  changedFiles: string[];
  diffPreview: string | null;
  reviewSummary: string | null;
  reviewFindings: WorkflowReviewFinding[];
  autoFixRounds: number;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand: string | null;
  verifyOutput: string | null;
  error: string | null;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  stages: WorkflowStageRun[];
}

export interface EngineeringTaskData {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: EngineeringTaskStatus;
  priority: EngineeringTaskPriority;
  workflowPreset: WorkflowPreset;
  activeRunId: string | null;
  linkedConversationId: string | null;
  tags: string[];
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface EngineeringHealthMetrics {
  generatedAt: number;
  windowDays: number;
  repo: {
    isGitRepo: boolean;
    branch: string | null;
    dirtyFileCount: number;
    activeWorktrees: number;
    staleWorktrees: number;
  };
  board: {
    backlog: number;
    inProgress: number;
    inReview: number;
    done: number;
    blocked: number;
    pendingApprovals: number;
    activeRuns: number;
    mergedRuns: number;
    bugsCaughtByReviewer: number;
  };
  agent: {
    totalTurns: number;
    turnSuccessRate: number;
    firstPassVerifyRate: number;
    avgTurnMs: number;
    loopBreakerRate: number;
    topModifiedFiles: Array<{ path: string; touches: number }>;
  };
}
