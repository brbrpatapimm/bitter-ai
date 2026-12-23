import { maskBoardSensitiveText } from "@/lib/workflow/board-projection";

export type TimelineEventKind =
  | "stage" | "replan" | "model_fallback" | "file_change" | "test_failed"
  | "test_passed" | "approval_requested" | "progress" | "stopped" | "failed" | "completed";

export interface TimelineEvidenceRef {
  id: string; kind: "diff" | "test" | "receipt" | "approval";
  label: string; href: string; workspaceId: string; runId: string;
}

export type TimelineEventSource = "server_producer" | "api_ingestion";

export interface DecisionTimelineEvent {
  eventId: string; runId: string; taskId: string | null; parentTaskId?: string | null; workspaceId: string;
  attempt: number; generation?: number; serverSeq: number; causeId: string | null; kind: TimelineEventKind;
  stage: string; reasonCode: string; timestamp: number; modelActual: string | null;
  summary: string; commandFiltered: string | null; changedFiles: string[];
  evidenceRefs: TimelineEvidenceRef[];
  source?: TimelineEventSource;
}

export interface TimelineDisplayGroup {
  groupId: string; stage: string; kind: TimelineEventKind; count: number;
  events: DecisionTimelineEvent[]; primary: DecisionTimelineEvent;
}

export interface DecisionTimelineSummary {
  status: "running" | "awaiting_approval" | "failed" | "stopped" | "completed";
  currentWork: string; lastSuccessfulStep: string | null; firstFailureCause: string | null;
  nextAction: string; isTerminal: boolean; highestAttempt: number; lastCursor: number;
}

export interface DecisionTimelineSnapshot {
  runId: string; workspaceId: string; events: DecisionTimelineEvent[];
  groups: TimelineDisplayGroup[]; summary: DecisionTimelineSummary;
  lastCursor: number; isTerminal: boolean; droppedCount: number;
}

const TERMINAL_KINDS = new Set<TimelineEventKind>(["failed", "stopped", "completed"]);

const ALLOWED_COMMAND_PREFIX_RE =
  /^(?:npm|npx|node|git|vitest|playwright|cargo|tsc|eslint|pytest)\b/i;

const PRIVATE_HOME_PATH_RE =
  /(?:[A-Za-z]:\\Users\\[^\\\s"'`]+|\/Users\/[^/\s"'`]+|\/home\/[^/\s"'`]+)/g;
const ENV_SECRET_ASSIGN_RE =
  /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*)=([^\s"'`]+)/g;

export function maskTimelineSensitiveText(raw: string): string {
  return maskBoardSensitiveText(raw)
    .replace(PRIVATE_HOME_PATH_RE, "[private-path]")
    .replace(ENV_SECRET_ASSIGN_RE, "$1=[redacted]");
}

export function filterTimelineCommand(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const masked = maskTimelineSensitiveText(raw).replace(/\s+/g, " ").trim();
  if (!masked) return null;
  if (!ALLOWED_COMMAND_PREFIX_RE.test(masked)) {
    return "[filtered command]";
  }
  return masked.slice(0, 180);
}

export function sanitizeTimelineEvent(
  event: DecisionTimelineEvent,
  activeWorkspaceId: string
): DecisionTimelineEvent | null {
  if (!event.eventId || !event.runId || !event.workspaceId) return null;
  if (event.workspaceId !== activeWorkspaceId) return null;
  return {
    eventId: event.eventId.trim(),
    runId: event.runId.trim(),
    taskId: event.taskId ? event.taskId.trim() : null,
    parentTaskId: event.parentTaskId ? event.parentTaskId.trim() : null,
    workspaceId: activeWorkspaceId,
    attempt: Math.max(1, Math.floor(event.attempt || 1)),
    generation: Math.max(1, Math.floor(event.generation || 1)),
    serverSeq: Math.max(1, Math.floor(event.serverSeq || 1)),
    causeId: event.causeId ? event.causeId.trim() : null,
    kind: event.kind,
    stage: maskTimelineSensitiveText(event.stage || "general").slice(0, 48),
    reasonCode: (event.reasonCode || "event").replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 64),
    timestamp: Number.isFinite(event.timestamp) ? event.timestamp : 0,
    modelActual: event.modelActual ? maskTimelineSensitiveText(event.modelActual).slice(0, 96) : null,
    summary: maskTimelineSensitiveText(event.summary).slice(0, 260),
    commandFiltered: filterTimelineCommand(event.commandFiltered),
    changedFiles: Array.isArray(event.changedFiles)
      ? event.changedFiles.map((f) => maskTimelineSensitiveText(String(f)).slice(0, 200)).slice(0, 30)
      : [],
    evidenceRefs: Array.isArray(event.evidenceRefs)
      ? event.evidenceRefs
          .filter((ev) => ev && ev.workspaceId === activeWorkspaceId && ev.runId === event.runId)
          .map((ev) => ({
            id: ev.id,
            kind: ev.kind,
            label: maskTimelineSensitiveText(ev.label).slice(0, 100),
            href: ev.href,
            workspaceId: activeWorkspaceId,
            runId: event.runId,
          }))
      : [],
    source: event.source === "api_ingestion" ? "api_ingestion" : "server_producer",
  };
}

function sortTimelineEvents(events: DecisionTimelineEvent[]): DecisionTimelineEvent[] {
  return [...events].sort((a, b) => {
    if (a.serverSeq !== b.serverSeq) return a.serverSeq - b.serverSeq;
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.eventId.localeCompare(b.eventId);
  });
}

function groupRepetitiveProgress(events: DecisionTimelineEvent[]): TimelineDisplayGroup[] {
  const groups: TimelineDisplayGroup[] = [];
  for (const ev of events) {
    const prev = groups[groups.length - 1];
    if (
      prev &&
      ev.kind === "progress" &&
      prev.kind === "progress" &&
      prev.stage === ev.stage &&
      prev.primary.attempt === ev.attempt
    ) {
      prev.events.push(ev);
      prev.count += 1;
      prev.primary = ev;
      continue;
    }
    groups.push({
      groupId: `${ev.eventId}:${ev.serverSeq}`,
      stage: ev.stage,
      kind: ev.kind,
      count: 1,
      events: [ev],
      primary: ev,
    });
  }
  return groups;
}

export function summarizeTimeline(events: DecisionTimelineEvent[]): DecisionTimelineSummary {
  if (events.length === 0) {
    return {
      status: "running",
      currentWork: "Waiting for server events.",
      lastSuccessfulStep: null,
      firstFailureCause: null,
      nextAction: "Inspect run state or refresh timeline.",
      isTerminal: false,
      highestAttempt: 1,
      lastCursor: 0,
    };
  }
  const highestAttempt = Math.max(...events.map((e) => e.attempt));
  const lastCursor = Math.max(...events.map((e) => e.serverSeq));
  const lastEvent = events[events.length - 1];
  const lastSuccess = [...events]
    .reverse()
    .find((e) => e.kind === "completed" || e.kind === "test_passed" || e.kind === "file_change");
  const firstFailure = events.find(
    (e) => e.attempt === highestAttempt && (e.kind === "failed" || e.kind === "test_failed")
  );

  const status: DecisionTimelineSummary["status"] =
    lastEvent.kind === "completed"
      ? "completed"
      : lastEvent.kind === "failed"
        ? "failed"
        : lastEvent.kind === "stopped"
          ? "stopped"
          : lastEvent.kind === "approval_requested"
            ? "awaiting_approval"
            : "running";

  const nextAction =
    status === "completed"
      ? "Review linked diff and verification evidence."
      : status === "failed"
        ? "Inspect the first failure cause and retry or adjust plan."
        : status === "stopped"
          ? "Stopped by user. Resume only if safe or inspect Undo."
          : status === "awaiting_approval"
            ? "Review evidence and approve or reject the pending action."
            : "Wait for active step completion or press Stop.";

  return {
    status,
    currentWork: lastEvent.summary,
    lastSuccessfulStep: lastSuccess ? lastSuccess.summary : null,
    firstFailureCause: firstFailure ? firstFailure.summary : null,
    nextAction,
    isTerminal: TERMINAL_KINDS.has(lastEvent.kind),
    highestAttempt,
    lastCursor,
  };
}

/**
 * Projects raw events into a sanitized, deduplicated, monotonic server-ordered timeline.
 * Rejects duplicate IDs, cross-workspace events, and stale progress attempting to revive a terminal run.
 */
export function applyTimelineGapSync(params: {
  runId: string;
  workspaceId: string;
  existing: ReadonlyArray<DecisionTimelineEvent>;
  incoming: ReadonlyArray<DecisionTimelineEvent>;
}): DecisionTimelineSnapshot {
  const seenIds = new Set<string>();
  const accepted: DecisionTimelineEvent[] = [];
  let droppedCount = 0;

  let terminalAttempt: number | null = null;
  let maxCursor = 0;

  const baseSorted = sortTimelineEvents(
    params.existing
      .map((e) => sanitizeTimelineEvent(e, params.workspaceId))
      .filter((e): e is DecisionTimelineEvent => e !== null && e.runId === params.runId)
  );
  for (const ev of baseSorted) {
    if (seenIds.has(ev.eventId)) continue;
    seenIds.add(ev.eventId);
    accepted.push(ev);
    if (ev.serverSeq > maxCursor) maxCursor = ev.serverSeq;
    if (TERMINAL_KINDS.has(ev.kind)) {
      terminalAttempt = terminalAttempt === null ? ev.attempt : Math.max(terminalAttempt, ev.attempt);
    }
  }

  // Process incoming events in canonical server sequence order
  const incomingSorted = sortTimelineEvents(
    params.incoming
      .map((e) => sanitizeTimelineEvent(e, params.workspaceId))
      .filter((e): e is DecisionTimelineEvent => e !== null && e.runId === params.runId)
  );

  for (const ev of incomingSorted) {
    if (seenIds.has(ev.eventId)) {
      droppedCount += 1;
      continue;
    }
    // Reject stale non-terminal progress trying to revive a terminal attempt
    if (
      terminalAttempt !== null &&
      ev.attempt <= terminalAttempt &&
      !TERMINAL_KINDS.has(ev.kind)
    ) {
      droppedCount += 1;
      continue;
    }
    // Reject out-of-order older seq for same attempt
    if (ev.serverSeq <= maxCursor && ev.attempt <= (accepted[accepted.length - 1]?.attempt ?? 1)) {
      droppedCount += 1;
      continue;
    }
    seenIds.add(ev.eventId);
    accepted.push(ev);
    if (ev.serverSeq > maxCursor) maxCursor = ev.serverSeq;
    if (TERMINAL_KINDS.has(ev.kind)) {
      terminalAttempt = terminalAttempt === null ? ev.attempt : Math.max(terminalAttempt, ev.attempt);
    }
  }

  const ordered = sortTimelineEvents(accepted);
  const summary = summarizeTimeline(ordered);
  return {
    runId: params.runId,
    workspaceId: params.workspaceId,
    events: ordered,
    groups: groupRepetitiveProgress(ordered),
    summary,
    lastCursor: summary.lastCursor,
    isTerminal: summary.isTerminal,
    droppedCount,
  };
}

export interface SanitizedTimelineExport {
  schemaVersion: 1;
  runId: string;
  workspaceId: string;
  lastCursor: number;
  status: DecisionTimelineSummary["status"];
  events: Array<{
    eventId: string;
    serverSeq: number;
    attempt: number;
    causeId: string | null;
    kind: TimelineEventKind;
    stage: string;
    reasonCode: string;
    timestamp: number;
    modelActual: string | null;
    summary: string;
    commandFiltered?: string | null;
    changedFiles?: string[];
    evidenceRefIds: string[];
  }>;
}

/** Allowlist-based sanitized diagnostic export (no raw prompts, no internal reasoning, no secrets). */
export function exportSanitizedTimeline(
  snapshot: DecisionTimelineSnapshot,
  options?: { includeCommands?: boolean; includeFiles?: boolean }
): SanitizedTimelineExport {
  const includeCommands = options?.includeCommands ?? true;
  const includeFiles = options?.includeFiles ?? true;
  return {
    schemaVersion: 1,
    runId: snapshot.runId,
    workspaceId: snapshot.workspaceId,
    lastCursor: snapshot.lastCursor,
    status: snapshot.summary.status,
    events: snapshot.events.map((ev) => ({
      eventId: ev.eventId,
      serverSeq: ev.serverSeq,
      attempt: ev.attempt,
      causeId: ev.causeId,
      kind: ev.kind,
      stage: ev.stage,
      reasonCode: ev.reasonCode,
      timestamp: ev.timestamp,
      modelActual: ev.modelActual,
      summary: maskBoardSensitiveText(ev.summary),
      ...(includeCommands ? { commandFiltered: ev.commandFiltered } : {}),
      ...(includeFiles ? { changedFiles: ev.changedFiles } : {}),
      evidenceRefIds: ev.evidenceRefs.map((r) => r.id),
    })),
  };
}
