import { formatOutcomeStatusLabel } from "@/lib/chat/turn-outcome/decision";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";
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

function summarizeVerificationEvidence(
  v: VerificationEvidence
): { state: OverviewActivitySummary["verificationState"]; detail: string } {
  if (v.modifiedDuringRun) {
    return { state: "skipped", detail: "Verification stale (edited during checks)" };
  }
  if (v.stale) {
    return { state: "skipped", detail: "Verification stale (edited after checks)" };
  }
  if (v.helpOrMetaOutputDetected) {
    return { state: "skipped", detail: "Unverified (runner help/listing only)" };
  }
  if (v.unparseableTestOutput) {
    return { state: "skipped", detail: "Unverified (unparseable test output)" };
  }
  if (v.zeroTestsDetected) {
    return { state: "skipped", detail: "Unverified (0 tests executed)" };
  }
  if (v.allTestsSkipped) {
    return { state: "skipped", detail: "Unverified (all tests skipped)" };
  }
  if (v.status === "failed") {
    const detail =
      v.reason || (typeof v.exitCode === "number" ? `Failed (exit ${v.exitCode})` : "Verification failed");
    return { state: "failed", detail };
  }
  if (v.status === "skipped" || v.status === "unavailable") {
    return { state: "skipped", detail: v.reason || "Skipped / unavailable" };
  }
  if (v.status === "passed") {
    const passedCount = v.testCounts?.passed;
    if (v.kind === "build" || v.kind === "lint" || v.kind === "typecheck") {
      const label = v.kind === "build" ? "Build" : v.kind === "lint" ? "Lint" : "Typecheck";
      return { state: "passed", detail: `${label} passed (unit tests not run)` };
    }
    const detail =
      typeof passedCount === "number" && passedCount > 0
        ? `${passedCount} test(s) passed`
        : "Verified by evidence";
    return { state: "passed", detail };
  }
  return { state: "not_run", detail: "Unknown / not run" };
}

function summarizeVerification(
  currentTurnTools: AgentToolItem[],
  outcome: TurnOutcomeItem | null
): { state: OverviewActivitySummary["verificationState"]; detail: string } {
  if (outcome?.status === "cancelled") {
    return { state: "skipped", detail: "Cancelled by user" };
  }
  const evidence = outcome?.evidence?.verification ?? outcome?.verification ?? null;
  if (evidence && typeof evidence === "object" && typeof evidence.status === "string") {
    return summarizeVerificationEvidence(evidence);
  }
  if (outcome?.status === "completed_unverified") {
    return { state: "skipped", detail: outcome.summary || "Unverified" };
  }
  if (outcome?.status === "failed") {
    return { state: "failed", detail: outcome.summary || "Verification failed" };
  }

  let lastVerifyIdx = -1;
  let lastAppliedWriteIdx = -1;
  for (let i = 0; i < currentTurnTools.length; i++) {
    const tc = currentTurnTools[i];
    if (
      tc.kind === "run_command" &&
      /\b(test|vitest|jest|pytest|lint|typecheck|tsc|build|check)\b/i.test(tc.command)
    ) {
      lastVerifyIdx = i;
    } else if (tc.kind === "write_file" && tc.status === "applied") {
      lastAppliedWriteIdx = i;
    }
  }

  const lastCmd = lastVerifyIdx >= 0 ? currentTurnTools[lastVerifyIdx] : null;
  if (lastCmd && lastCmd.kind === "run_command") {
    if (lastCmd.status === "executed" && lastCmd.exitCode === 0) {
      if (lastAppliedWriteIdx > lastVerifyIdx) {
        return { state: "skipped", detail: "Verification stale (edited after checks)" };
      }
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

  for (const m of input.messages) {
    if (m.role === "assistant") lastAssistant = m;
    if (!Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      allTools.push(tc);
    }
  }
  for (const tc of input.streamingTools) {
    allTools.push(tc);
  }

  const currentTurnTools: AgentToolItem[] = input.isStreamingThisConv
    ? input.streamingTools
    : Array.isArray(lastAssistant?.tool_calls)
      ? lastAssistant.tool_calls
      : [];
  let currentTurnOutcome: TurnOutcomeItem | null = null;
  for (const tc of currentTurnTools) {
    if (tc.kind === "turn_outcome") currentTurnOutcome = tc;
  }

  const { appliedFiles, pendingFiles, skippedFiles } = summarizeFileCounts(allTools);
  const verification = summarizeVerification(currentTurnTools, currentTurnOutcome);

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
  } else if (currentTurnOutcome) {
    status = currentTurnOutcome.status;
    statusLabel = formatOutcomeStatusLabel(currentTurnOutcome.status);
    headline = currentTurnOutcome.summary || statusLabel;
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
