import "server-only";

import { appendDecisionTimelineEvent } from "@/lib/workflow/decision-timeline-store";
import type {
  DecisionTimelineEvent,
  TimelineEventKind,
  TimelineEvidenceRef,
} from "@/lib/workflow/decision-timeline";

export interface TimelineProducerContext {
  ownerId: string;
  workspaceRoot: string;
  runId: string;
  taskId?: string | null;
  parentTaskId?: string | null;
  attempt?: number;
  generation?: number;
  baseDataDir?: string;
}

export interface TimelineEmitOutcome {
  ok: boolean;
  duplicate: boolean;
  timelineIncomplete: boolean;
  event: DecisionTimelineEvent | null;
  error?: string;
}

/**
 * Single authoritative server-side timeline emitter.
 * Writes directly to SQLite (never loopback HTTP POST), redacts sensitive data,
 * and isolates logging failures so operational writes are never retried or blocked.
 */
export function emitServerTimelineEvent(
  ctx: TimelineProducerContext,
  payload: {
    eventId?: string;
    causeId?: string | null;
    kind: TimelineEventKind;
    stage: string;
    reasonCode: string;
    modelActual?: string | null;
    summary: string;
    commandRaw?: string | null;
    changedFiles?: string[];
    evidenceRefs?: Array<Omit<TimelineEvidenceRef, "workspaceId" | "runId">>;
    timestampMs?: number;
  }
): TimelineEmitOutcome {
  if (!ctx.workspaceRoot?.trim() || !ctx.runId?.trim() || !ctx.ownerId?.trim()) {
    return { ok: false, duplicate: false, timelineIncomplete: true, event: null, error: "missing_context" };
  }
  try {
    const res = appendDecisionTimelineEvent({
      ownerId: ctx.ownerId,
      workspaceRoot: ctx.workspaceRoot,
      runId: ctx.runId,
      eventId: payload.eventId,
      taskId: ctx.taskId ?? ctx.runId,
      parentTaskId: ctx.parentTaskId ?? null,
      attempt: ctx.attempt ?? 1,
      generation: ctx.generation ?? 1,
      causeId: payload.causeId ?? null,
      kind: payload.kind,
      stage: payload.stage,
      reasonCode: payload.reasonCode,
      timestampMs: payload.timestampMs,
      modelActual: payload.modelActual ?? null,
      summary: payload.summary,
      commandRaw: payload.commandRaw ?? null,
      changedFiles: payload.changedFiles,
      evidenceRefs: payload.evidenceRefs,
      source: "server_producer",
      baseDataDir: ctx.baseDataDir,
    });
    return {
      ok: res.ok,
      duplicate: res.duplicate,
      timelineIncomplete: !res.ok && !res.rejectedTerminal,
      event: res.event,
    };
  } catch (err) {
    return {
      ok: false,
      duplicate: false,
      timelineIncomplete: true,
      event: null,
      error: err instanceof Error ? err.message : "timeline_write_failed",
    };
  }
}

export function emitTurnStartedEvent(
  ctx: TimelineProducerContext,
  opts: { modelRequested?: string | null; summary?: string; eventId?: string } = {}
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "stage",
    stage: "turn",
    reasonCode: "turn_started",
    modelActual: opts.modelRequested ?? null,
    summary: opts.summary ?? "Turn execution started.",
  });
}

export function emitModelFallbackEvent(
  ctx: TimelineProducerContext,
  opts: {
    fromModel: string;
    toModel: string;
    reasonCode: "rate_limit" | "quota" | "timeout" | "provider_fallback";
    summary?: string;
    eventId?: string;
  }
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "model_fallback",
    stage: "model_router",
    reasonCode: opts.reasonCode,
    modelActual: opts.toModel,
    summary: opts.summary ?? `Model fallback from ${opts.fromModel} to ${opts.toModel} (${opts.reasonCode}).`,
  });
}

export function emitReplanEvent(
  ctx: TimelineProducerContext,
  opts: { reasonCode: string; summary: string; evidenceRefs?: Array<Omit<TimelineEvidenceRef, "workspaceId" | "runId">>; eventId?: string }
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "replan",
    stage: "replan",
    reasonCode: opts.reasonCode,
    summary: opts.summary,
    evidenceRefs: opts.evidenceRefs,
  });
}

export function emitToolEffectEvent(
  ctx: TimelineProducerContext,
  opts: {
    summary: string;
    changedFiles: string[];
    receiptId?: string | null;
    eventId?: string;
  }
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "file_change",
    stage: "executor",
    reasonCode: "tool_effect",
    summary: opts.summary,
    changedFiles: opts.changedFiles,
    evidenceRefs: opts.receiptId
      ? [{ id: opts.receiptId, kind: "diff", label: `Inspect diff (${opts.changedFiles.length} files)`, href: `#diff-${opts.receiptId}` }]
      : undefined,
  });
}

export function emitVerificationEvent(
  ctx: TimelineProducerContext,
  opts: {
    passed: boolean;
    commandRaw?: string | null;
    summary: string;
    evidenceId?: string;
    eventId?: string;
  }
): TimelineEmitOutcome {
  const evId = opts.evidenceId ?? `verify-${ctx.runId}-${ctx.attempt ?? 1}`;
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: opts.passed ? "test_passed" : "test_failed",
    stage: "verify",
    reasonCode: opts.passed ? "verification_passed" : "verification_failed",
    summary: opts.summary,
    commandRaw: opts.commandRaw ?? null,
    evidenceRefs: [{ id: evId, kind: "test", label: opts.passed ? "View verification pass" : "View verification failure", href: `#verify-${evId}` }],
  });
}

export function emitWaitingApprovalEvent(
  ctx: TimelineProducerContext,
  opts: { summary: string; approvalId?: string; eventId?: string }
): TimelineEmitOutcome {
  const id = opts.approvalId ?? `approval-${ctx.runId}`;
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "approval_requested",
    stage: "approval",
    reasonCode: "waiting_approval",
    summary: opts.summary,
    evidenceRefs: [{ id, kind: "approval", label: "Review pending approval", href: `#approval-${id}` }],
  });
}

export function emitHandoffEvent(
  ctx: TimelineProducerContext,
  opts: { fromAgentId: string; toAgentId: string; revision: number; generation: number; eventId?: string }
): TimelineEmitOutcome {
  return emitServerTimelineEvent(
    { ...ctx, generation: opts.generation },
    {
      eventId: opts.eventId,
      kind: "stage",
      stage: "handoff",
      reasonCode: "handoff",
      summary: `Ownership transferred from ${opts.fromAgentId} to ${opts.toAgentId} (rev ${opts.revision}, gen ${opts.generation}).`,
      evidenceRefs: [
        {
          id: `handoff-${ctx.taskId ?? ctx.runId}-r${opts.revision}`,
          kind: "receipt",
          label: `Inspect handoff rev ${opts.revision}`,
          href: `#board-${ctx.taskId ?? ctx.runId}-r${opts.revision}`,
        },
      ],
    }
  );
}

export function emitStoppedEvent(
  ctx: TimelineProducerContext,
  opts: { summary?: string; reasonCode?: string; eventId?: string } = {}
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: "stopped",
    stage: "control",
    reasonCode: opts.reasonCode ?? "user_stop",
    summary: opts.summary ?? "Stopped by user.",
  });
}

export function emitTerminalEvent(
  ctx: TimelineProducerContext,
  opts: { status: "completed" | "failed"; reasonCode: string; summary: string; modelActual?: string | null; eventId?: string }
): TimelineEmitOutcome {
  return emitServerTimelineEvent(ctx, {
    eventId: opts.eventId,
    kind: opts.status,
    stage: "terminal",
    reasonCode: opts.reasonCode,
    modelActual: opts.modelActual ?? null,
    summary: opts.summary,
  });
}
