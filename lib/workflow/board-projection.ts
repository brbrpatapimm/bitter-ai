import type { EngineeringTaskData, WorkflowRunData, WorkflowRunStatus } from "@/lib/types";

export type BoardColumnStatus =
  | "queued"
  | "running"
  | "awaiting_decision"
  | "failed"
  | "cancelled"
  | "done";

export interface BoardEvidenceLink {
  id: string;
  label: string;
  workspaceId: string;
  kind: "diff" | "verification" | "review";
  runId: string;
}

export interface AgentBoardCard {
  id: string;
  taskId: string | null;
  runId: string | null;
  workspaceId: string;
  title: string;
  column: BoardColumnStatus;
  role: string;
  modelActual: string;
  attempt: number;
  lastProgressAt: number;
  dependencyBlockers: string[];
  changedFiles: string[];
  reviewerStatus: "pending" | "clean" | "blocking" | "incomplete";
  verificationStatus: "pending" | "passed" | "failed" | "skipped";
  decisionId: string | null;
  patchFingerprint: string | null;
  decisionStatus: "untested" | "cancelled" | "failed" | "stale" | "blocked" | "verified";
  decisionReasons: string[];
  awaitingDecision: boolean;
  summary: string;
  evidenceLinks: BoardEvidenceLink[];
  eventSeq: number;
}

export interface BoardStatusEvent {
  cardId: string;
  seq: number;
  column: BoardColumnStatus;
  lastProgressAt: number;
  summary?: string;
  modelActual?: string | null;
  attempt?: number;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk-[a-zA-Z0-9_-]{8,})\b/g,
  /\b(ghp_[a-zA-Z0-9]{10,})\b/g,
  /\b(gho_[a-zA-Z0-9]{10,})\b/g,
  /\b(AKIA[0-9A-Z]{12,})\b/g,
  /\b(Bearer\s+[A-Za-z0-9._~+/-]{10,})\b/gi,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g,
  /\b(api[_-]?key|token|secret|password)\s*[:=]\s*["']?([^\s"']{6,})["']?/gi,
];

/** Masks tokens, API keys, and private keys before rendering on board cards. */
export function maskBoardSensitiveText(raw: string | null | undefined): string {
  if (!raw) return "";
  let out = raw;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, g1) => {
      if (match.toLowerCase().startsWith("bearer ")) return "Bearer [REDACTED]";
      if (match.includes("PRIVATE KEY")) return "[REDACTED_PRIVATE_KEY]";
      if (/^(api[_-]?key|token|secret|password)$/i.test(String(g1 || ""))) {
        return `${g1}=[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return out;
}

const COLUMN_MONOTONIC_RANK: Record<BoardColumnStatus, number> = {
  queued: 1,
  running: 2,
  awaiting_decision: 3,
  failed: 4,
  cancelled: 4,
  done: 5,
};

function mapRunStatusToColumn(status: WorkflowRunStatus): BoardColumnStatus {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "awaiting_approval":
      return "awaiting_decision";
    case "failed":
      return "failed";
    case "stopped":
    case "discarded":
      return "cancelled";
    case "merged":
      return "done";
  }
}

function inferReviewerStatus(run: WorkflowRunData | null): AgentBoardCard["reviewerStatus"] {
  if (!run) return "pending";
  const revStage = run.stages.find((s) => s.stageKey === "review");
  if (revStage?.handoff?.reviewIncomplete || revStage?.status === "failed") {
    return "incomplete";
  }
  if (
    run.reviewFindings.some(
      (f) => !f.resolved && (f.severity === "critical" || f.severity === "high")
    )
  ) {
    return "blocking";
  }
  if (revStage?.status === "done") return "clean";
  return "pending";
}

function inferActiveRole(run: WorkflowRunData | null): string {
  if (!run) return "Planner";
  const runningStage = run.stages.find((s) => s.status === "running" || s.status === "waiting");
  if (runningStage?.role) return runningStage.role;
  const lastDone = [...run.stages].reverse().find((s) => s.status === "done" || s.status === "failed");
  return lastDone?.role || run.preset;
}

function extractRunDecisionMeta(run: WorkflowRunData | null): {
  decisionId: string | null;
  patchFingerprint: string | null;
  decisionStatus: AgentBoardCard["decisionStatus"];
  decisionReasons: string[];
} {
  if (!run) {
    return { decisionId: null, patchFingerprint: null, decisionStatus: "untested", decisionReasons: [] };
  }
  if (run.status === "stopped" || run.status === "discarded") {
    return {
      decisionId: null,
      patchFingerprint: null,
      decisionStatus: "cancelled",
      decisionReasons: ["Workflow run was cancelled."],
    };
  }
  const mergeStage = run.stages.find((s) => s.stageKey === "merge_gate");
  const raw = mergeStage?.handoff?.verificationDecision as Record<string, unknown> | null | undefined;
  if (raw && typeof raw === "object") {
    const status = String(raw.status ?? "untested") as AgentBoardCard["decisionStatus"];
    return {
      decisionId: typeof raw.decisionId === "string" ? raw.decisionId : null,
      patchFingerprint:
        typeof raw.patchFingerprint === "string"
          ? raw.patchFingerprint
          : mergeStage?.handoff?.patchFingerprint ?? null,
      decisionStatus: status,
      decisionReasons: Array.isArray(raw.reasons) ? raw.reasons.map((r) => maskBoardSensitiveText(String(r))) : [],
    };
  }
  const fallbackStatus: AgentBoardCard["decisionStatus"] =
    run.verifyStatus === "failed"
      ? "failed"
      : run.verifyStatus === "passed"
        ? "blocked"
        : "untested";
  return {
    decisionId: null,
    patchFingerprint: mergeStage?.handoff?.patchFingerprint ?? null,
    decisionStatus: fallbackStatus,
    decisionReasons: [],
  };
}

function inferActualModel(run: WorkflowRunData | null): string {
  if (!run) return "unknown";
  for (let i = run.stages.length - 1; i >= 0; i--) {
    const m = run.stages[i]?.modelUsed?.trim();
    if (m) return m;
  }
  return run.model?.trim() || "unknown";
}

/**
 * Projects live tasks and workflow runs onto workspace-scoped Agent Board cards.
 * Masks secrets, links origin evidence strictly within the active workspace,
 * and filters out runs from foreign workspaces.
 */
export function projectAgentBoardCards(params: {
  workspaceId: string;
  tasks: ReadonlyArray<EngineeringTaskData>;
  runs: ReadonlyArray<WorkflowRunData>;
}): AgentBoardCard[] {
  const { workspaceId, tasks, runs } = params;
  const scopedRuns = runs.filter((r) => r.workspaceId === workspaceId);
  const runById = new Map(scopedRuns.map((r) => [r.id, r]));
  const usedRunIds = new Set<string>();
  const cards: AgentBoardCard[] = [];

  for (const task of tasks) {
    if (task.workspaceId !== workspaceId) continue;
    const linkedRun = task.activeRunId ? runById.get(task.activeRunId) ?? null : null;
    if (linkedRun) usedRunIds.add(linkedRun.id);

    const column: BoardColumnStatus = linkedRun
      ? mapRunStatusToColumn(linkedRun.status)
      : task.status === "done"
        ? "done"
        : task.status === "in_review"
          ? "awaiting_decision"
          : task.status === "in_progress"
            ? "running"
            : task.status === "blocked"
              ? "failed"
              : "queued";

    const evidenceLinks: BoardEvidenceLink[] = linkedRun
      ? [
          ...(linkedRun.changedFiles.length > 0
            ? [
                {
                  id: `ev-diff-${linkedRun.id}`,
                  label: `Diff (${linkedRun.changedFiles.length} files)`,
                  workspaceId,
                  kind: "diff" as const,
                  runId: linkedRun.id,
                },
              ]
            : []),
          {
            id: `ev-verify-${linkedRun.id}`,
            label: `Verify: ${linkedRun.verifyStatus}`,
            workspaceId,
            kind: "verification" as const,
            runId: linkedRun.id,
          },
          {
            id: `ev-review-${linkedRun.id}`,
            label: `Review: ${inferReviewerStatus(linkedRun)}`,
            workspaceId,
            kind: "review" as const,
            runId: linkedRun.id,
          },
        ]
      : [];

    const decMeta = extractRunDecisionMeta(linkedRun);
    cards.push({
      id: `task:${task.id}`,
      taskId: task.id,
      runId: linkedRun?.id ?? null,
      workspaceId,
      title: maskBoardSensitiveText(task.title),
      column,
      role: inferActiveRole(linkedRun),
      modelActual: inferActualModel(linkedRun),
      attempt: (linkedRun?.autoFixRounds ?? 0) + 1,
      lastProgressAt: linkedRun?.updatedAt ?? task.updatedAt,
      dependencyBlockers: task.status === "blocked" ? ["Blocked by failed run or dependency"] : [],
      changedFiles: linkedRun?.changedFiles ?? [],
      reviewerStatus: inferReviewerStatus(linkedRun),
      verificationStatus: linkedRun?.verifyStatus ?? "pending",
      decisionId: decMeta.decisionId,
      patchFingerprint: decMeta.patchFingerprint,
      decisionStatus: decMeta.decisionStatus,
      decisionReasons: decMeta.decisionReasons,
      awaitingDecision: column === "awaiting_decision",
      summary: maskBoardSensitiveText(
        linkedRun?.error || linkedRun?.reviewSummary || task.description || ""
      ),
      evidenceLinks,
      eventSeq: linkedRun?.updatedAt ?? task.updatedAt,
    });
  }

  for (const run of scopedRuns) {
    if (usedRunIds.has(run.id)) continue;
    const column = mapRunStatusToColumn(run.status);
    const decMeta = extractRunDecisionMeta(run);
    cards.push({
      id: `run:${run.id}`,
      taskId: run.taskId,
      runId: run.id,
      workspaceId,
      title: maskBoardSensitiveText(run.title),
      column,
      role: inferActiveRole(run),
      modelActual: inferActualModel(run),
      attempt: run.autoFixRounds + 1,
      lastProgressAt: run.updatedAt,
      dependencyBlockers: [],
      changedFiles: run.changedFiles,
      reviewerStatus: inferReviewerStatus(run),
      verificationStatus: run.verifyStatus,
      decisionId: decMeta.decisionId,
      patchFingerprint: decMeta.patchFingerprint,
      decisionStatus: decMeta.decisionStatus,
      decisionReasons: decMeta.decisionReasons,
      awaitingDecision: column === "awaiting_decision",
      summary: maskBoardSensitiveText(run.error || run.reviewSummary || run.prompt),
      evidenceLinks: [
        ...(run.changedFiles.length > 0
          ? [
              {
                id: `ev-diff-${run.id}`,
                label: `Diff (${run.changedFiles.length} files)`,
                workspaceId,
                kind: "diff" as const,
                runId: run.id,
              },
            ]
          : []),
        {
          id: `ev-verify-${run.id}`,
          label: `Verify: ${run.verifyStatus}`,
          workspaceId,
          kind: "verification" as const,
          runId: run.id,
        },
      ],
      eventSeq: run.updatedAt,
    });
  }

  return cards;
}

/**
 * Applies a live board event monotonically: duplicate or out-of-order events
 * (older sequence or backwards status regression from a terminal state) are ignored.
 */
export function applyMonotonicBoardEvent(
  card: AgentBoardCard,
  event: BoardStatusEvent
): { card: AgentBoardCard; applied: boolean; reason?: string } {
  if (event.cardId !== card.id) {
    return { card, applied: false, reason: "Card ID mismatch." };
  }
  if (event.seq <= card.eventSeq) {
    return { card, applied: false, reason: "Duplicate or out-of-order sequence ignored." };
  }
  const currentRank = COLUMN_MONOTONIC_RANK[card.column];
  const nextRank = COLUMN_MONOTONIC_RANK[event.column];
  if (currentRank >= 4 && nextRank < currentRank) {
    return {
      card,
      applied: false,
      reason: `Cannot regress terminal status '${card.column}' to '${event.column}'.`,
    };
  }
  return {
    applied: true,
    card: {
      ...card,
      column: event.column,
      awaitingDecision: event.column === "awaiting_decision",
      lastProgressAt: Math.max(card.lastProgressAt, event.lastProgressAt),
      summary:
        event.summary !== undefined ? maskBoardSensitiveText(event.summary) : card.summary,
      modelActual: event.modelActual ? event.modelActual : card.modelActual,
      attempt: typeof event.attempt === "number" ? Math.max(card.attempt, event.attempt) : card.attempt,
      eventSeq: event.seq,
    },
  };
}

/** Enforces workspace boundary before opening an evidence link from the board. */
export function canAccessBoardEvidence(params: {
  evidence: BoardEvidenceLink;
  activeWorkspaceId: string;
}): boolean {
  return Boolean(
    params.activeWorkspaceId &&
      params.evidence.workspaceId &&
      params.evidence.workspaceId === params.activeWorkspaceId
  );
}
