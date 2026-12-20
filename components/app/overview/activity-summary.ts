import { formatOutcomeStatusLabel } from "@/lib/chat/turn-outcome/decision";
import type { AgentToolItem, MessageData, StreamingToolTrace, TurnOutcomeItem } from "@/lib/types";
import type { ActivityStatusKind, OverviewActivitySummary } from "./types";

export interface BuildActivitySummaryInput {
  messages: MessageData[];
  streamingTools: AgentToolItem[];
  streamingSteps: StreamingToolTrace[];
  streamingStatus: string | null;
  isStreamingThisConv: boolean;
  isStopping: boolean;
  activeModelUsed: string | null;
  fallbackFrom: string | null;
  latestDurationMs?: number | null;
  latestTokens?: number | null;
}

function summarizeFileCounts(tools: AgentToolItem[]): {
  appliedFiles: number;
  pendingFiles: number;
  skippedFiles: number;
} {
  const latestStatusByPath = new Map<string, string>();
  for (const tc of tools) {
    if (tc.kind !== "write_file") continue;
    latestStatusByPath.set(tc.path, tc.status);
  }
  let appliedFiles = 0;
  let pendingFiles = 0;
  let skippedFiles = 0;
  for (const st of latestStatusByPath.values()) {
    if (st === "applied") appliedFiles += 1;
    else if (st === "rejected") skippedFiles += 1;
    else pendingFiles += 1;
  }
  return { appliedFiles, pendingFiles, skippedFiles };
}

function summarizeVerification(
  tools: AgentToolItem[],
  outcome: TurnOutcomeItem | null
): { state: OverviewActivitySummary["verificationState"]; detail: string } {
  const verifyCommands = tools.filter(
    (tc) =>
      tc.kind === "run_command" &&
      /\b(test|vitest|jest|pytest|lint|typecheck|tsc|build|check)\b/i.test(tc.command)
  );
  const lastCmd = verifyCommands[verifyCommands.length - 1];
  if (lastCmd && lastCmd.kind === "run_command") {
    if (lastCmd.status === "executed" && lastCmd.exitCode === 0) {
      return { state: "passed", detail: "Checks passed (exit 0)" };
    }
    if (lastCmd.status === "executed" && typeof lastCmd.exitCode === "number" && lastCmd.exitCode !== 0) {
      return { state: "failed", detail: `Failed (exit ${lastCmd.exitCode})` };
    }
    if (lastCmd.status === "denied") {
      return { state: "skipped", detail: "Blocked / skipped" };
    }
  }
  if (outcome?.status === "verified") {
    return { state: "passed", detail: "Verified by evidence" };
  }
  if (outcome?.status === "failed") {
    return { state: "failed", detail: outcome.summary || "Verification failed" };
  }
  return { state: "not_run", detail: "Not run" };
}

function formatDuration(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "Unavailable";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

export function buildAgentActivitySummary(
  input: BuildActivitySummaryInput
): OverviewActivitySummary {
  const allTools: AgentToolItem[] = [];
  let lastAssistant: MessageData | null = null;
  let lastOutcome: TurnOutcomeItem | null = null;

  for (const m of input.messages) {
    if (m.role === "assistant") lastAssistant = m;
    if (!Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      allTools.push(tc);
      if (tc.kind === "turn_outcome") lastOutcome = tc;
    }
  }
  for (const tc of input.streamingTools) {
    allTools.push(tc);
    if (tc.kind === "turn_outcome") lastOutcome = tc;
  }

  const { appliedFiles, pendingFiles, skippedFiles } = summarizeFileCounts(allTools);
  const verification = summarizeVerification(allTools, lastOutcome);

  let status: ActivityStatusKind = "idle";
  let statusLabel = "Idle";
  let headline = "No active agent run.";

  if (input.isStreamingThisConv && input.isStopping) {
    status = "stopping";
    statusLabel = "Stopping";
    headline = "Stopping active response and tools...";
  } else if (input.isStreamingThisConv) {
    status = "running";
    statusLabel = "Running";
    headline = input.streamingStatus || "Working on your request...";
  } else if (lastOutcome) {
    status = lastOutcome.status;
    statusLabel = formatOutcomeStatusLabel(lastOutcome.status);
    headline = lastOutcome.summary || statusLabel;
  } else if (lastAssistant) {
    status = appliedFiles > 0 ? "completed_unverified" : "idle";
    statusLabel = appliedFiles > 0 ? "Unverified" : "Completed";
    headline = appliedFiles > 0 ? `${appliedFiles} file change(s) applied.` : "Last reply completed.";
  }

  const modelActual =
    (input.isStreamingThisConv ? input.activeModelUsed : lastAssistant?.model_used) ||
    input.activeModelUsed ||
    "Unavailable";

  const tokenUsageLabel =
    typeof input.latestTokens === "number" && Number.isFinite(input.latestTokens) && input.latestTokens > 0
      ? input.latestTokens.toLocaleString("en-US")
      : "Unavailable";

  return {
    status,
    statusLabel,
    headline,
    appliedFiles,
    pendingFiles,
    skippedFiles,
    stepsCompleted: input.streamingSteps.length,
    verificationState: verification.state,
    verificationDetail: verification.detail,
    modelActual,
    fallbackFrom: input.fallbackFrom || null,
    tokenUsageLabel,
    costLabel: "Unavailable",
    durationLabel: formatDuration(input.latestDurationMs),
    hasConflict: status === "blocked" || status === "partial",
  };
}
