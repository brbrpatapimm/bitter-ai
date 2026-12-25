import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import {
  formatActiveContextStateBlock,
  reduceActiveContextState,
  type ActiveContextState,
} from "@/lib/compactor/context-state";
import { extractMustKeepFacts, formatMustKeepBlock } from "@/lib/compactor/must-keep";

export const SESSION_RECOVERY_SCHEMA_VERSION = 1;
const MAX_PROCESSED_EVENT_IDS = 500;

export type OperationLifecycleState =
  | "not_started"
  | "started"
  | "effect_evidenced"
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_confirmation";

export type RecoveryOperationKind =
  | "read"
  | "write"
  | "edit"
  | "merge"
  | "push"
  | "shell"
  | "compaction"
  | "background_job";

export type SessionRecoveryStatus =
  | "idle"
  | "running"
  | "completed"
  | "partial"
  | "uncertain"
  | "aborted"
  | "failed";

export interface PendingOperationRecord {
  operationId: string;
  eventId: string;
  eventSeq: number;
  kind: RecoveryOperationKind;
  status: OperationLifecycleState;
  sideEffecting: boolean;
  autoRetryAllowed: boolean;
  targetPath?: string;
  expectedDiskHash?: string;
  checkpointId?: string;
  summary?: string;
  evidenceNote?: string;
  startedAt: string;
  updatedAt: string;
}

export interface RecoveryCheckpointRef {
  checkpointId: string;
  eventSeq: number;
  createdAt: string;
  files?: string[];
}

export interface CompactionBoundaryRef {
  eventSeq: number;
  summaryHash: string;
  summaryBlock?: string;
  updatedAt: string;
  rebuiltFromEvents?: boolean;
}

export interface SessionRecoverySnapshot {
  schemaVersion: number;
  conversationId: string;
  branchLineage: string[];
  parentConversationId?: string;
  forkPointEventSeq?: number;
  historyRevision: number;
  lastCommittedEventId: string | null;
  lastCommittedEventSeq: number;
  processedEventIds: string[];
  stoppedAtSeq: number | null;
  compactionBoundary: CompactionBoundaryRef | null;
  checkpoints: RecoveryCheckpointRef[];
  pendingOperations: PendingOperationRecord[];
  lastStatus: SessionRecoveryStatus;
  limitations: string[];
  updatedAt: string;
}

export interface IncomingSessionEvent {
  id: string;
  seq: number;
  turnSeq?: number;
  kind:
    | "operation_planned"
    | "operation_started"
    | "operation_acked"
    | "operation_failed"
    | "operation_cancelled"
    | "operation_resolved"
    | "checkpoint_saved"
    | "compaction_started"
    | "compaction_committed"
    | "turn_stopped"
    | "turn_completed";
  operationId?: string;
  operationKind?: RecoveryOperationKind;
  targetPath?: string;
  expectedDiskHash?: string;
  checkpointId?: string;
  files?: string[];
  summaryBlock?: string;
  note?: string;
}

export interface RestartReconciliationResult {
  snapshot: SessionRecoverySnapshot;
  needsUserConfirmation: PendingOperationRecord[];
  phantomJobsCleared: string[];
  rebuiltSummary: boolean;
  limitations: string[];
}

export interface ForkSessionResult {
  snapshot: SessionRecoverySnapshot;
  messages: ChatCompressionMessage[];
  activeState: ActiveContextState;
}

export interface UndoSessionResult {
  snapshot: SessionRecoverySnapshot;
  activeState: ActiveContextState;
  invalidatedCompaction: boolean;
  invalidatedOperations: number;
}

const SIDE_EFFECTING_KINDS = new Set<RecoveryOperationKind>([
  "write",
  "edit",
  "merge",
  "push",
  "shell",
]);

function sanitizeId(raw: string): string {
  return (raw || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "default";
}

function hashText(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function hashFileSync(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

export function getSessionRecoveryPath(conversationId: string, baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "sessions");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, `${sanitizeId(conversationId)}.recovery.json`);
}

export function createEmptyRecoverySnapshot(conversationId: string): SessionRecoverySnapshot {
  return {
    schemaVersion: SESSION_RECOVERY_SCHEMA_VERSION,
    conversationId,
    branchLineage: [conversationId],
    historyRevision: 1,
    lastCommittedEventId: null,
    lastCommittedEventSeq: 0,
    processedEventIds: [],
    stoppedAtSeq: null,
    compactionBoundary: null,
    checkpoints: [],
    pendingOperations: [],
    lastStatus: "idle",
    limitations: [],
    updatedAt: new Date().toISOString(),
  };
}

export function readSessionRecoverySnapshot(
  conversationId: string,
  baseDataDir?: string
): { snapshot: SessionRecoverySnapshot; corrupted: boolean } {
  if (!conversationId) {
    return { snapshot: createEmptyRecoverySnapshot("default"), corrupted: false };
  }
  const filePath = getSessionRecoveryPath(conversationId, baseDataDir);
  if (!fs.existsSync(filePath)) {
    return { snapshot: createEmptyRecoverySnapshot(conversationId), corrupted: false };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as Partial<SessionRecoverySnapshot>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.schemaVersion !== SESSION_RECOVERY_SCHEMA_VERSION ||
      typeof parsed.conversationId !== "string" ||
      !Array.isArray(parsed.pendingOperations)
    ) {
      return { snapshot: createEmptyRecoverySnapshot(conversationId), corrupted: true };
    }
    return {
      snapshot: {
        ...createEmptyRecoverySnapshot(conversationId),
        ...parsed,
        branchLineage: Array.isArray(parsed.branchLineage) && parsed.branchLineage.length > 0
          ? parsed.branchLineage
          : [conversationId],
        processedEventIds: Array.isArray(parsed.processedEventIds) ? parsed.processedEventIds : [],
        checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
        pendingOperations: parsed.pendingOperations,
        limitations: Array.isArray(parsed.limitations) ? parsed.limitations : [],
      },
      corrupted: false,
    };
  } catch {
    return { snapshot: createEmptyRecoverySnapshot(conversationId), corrupted: true };
  }
}

export function saveSessionRecoverySnapshot(
  snapshot: SessionRecoverySnapshot,
  baseDataDir?: string
): void {
  const filePath = getSessionRecoveryPath(snapshot.conversationId, baseDataDir);
  const next: SessionRecoverySnapshot = {
    ...snapshot,
    schemaVersion: SESSION_RECOVERY_SCHEMA_VERSION,
    processedEventIds: snapshot.processedEventIds.slice(-MAX_PROCESSED_EVENT_IDS),
    updatedAt: new Date().toISOString(),
  };
  writeFileAtomicSync(filePath, JSON.stringify(next, null, 2));
}

function recordProcessedEvent(snapshot: SessionRecoverySnapshot, event: IncomingSessionEvent): void {
  snapshot.processedEventIds.push(event.id);
  if (snapshot.processedEventIds.length > MAX_PROCESSED_EVENT_IDS) {
    snapshot.processedEventIds = snapshot.processedEventIds.slice(-MAX_PROCESSED_EVENT_IDS);
  }
  snapshot.lastCommittedEventId = event.id;
  if (event.seq > snapshot.lastCommittedEventSeq) {
    snapshot.lastCommittedEventSeq = event.seq;
  }
}

export function applyIncomingSessionEvent(params: {
  conversationId: string;
  event: IncomingSessionEvent;
  baseDataDir?: string;
}): {
  accepted: boolean;
  reason: "ok" | "duplicate_event_id" | "late_after_stop";
  snapshot: SessionRecoverySnapshot;
} {
  const { snapshot } = readSessionRecoverySnapshot(params.conversationId, params.baseDataDir);
  const { event } = params;

  if (snapshot.processedEventIds.includes(event.id)) {
    return { accepted: false, reason: "duplicate_event_id", snapshot };
  }

  const eventTurnSeq = event.turnSeq ?? event.seq;
  if (
    event.kind !== "operation_resolved" &&
    event.kind !== "turn_stopped" &&
    snapshot.stoppedAtSeq !== null &&
    eventTurnSeq <= snapshot.stoppedAtSeq
  ) {
    return { accepted: false, reason: "late_after_stop", snapshot };
  }

  const now = new Date().toISOString();
  const findOp = (opId?: string) =>
    opId ? snapshot.pendingOperations.find((o) => o.operationId === opId) : undefined;

  switch (event.kind) {
    case "operation_planned": {
      if (event.operationId && !findOp(event.operationId)) {
        const opKind = event.operationKind ?? "read";
        const sideEffecting = SIDE_EFFECTING_KINDS.has(opKind);
        snapshot.pendingOperations.push({
          operationId: event.operationId,
          eventId: event.id,
          eventSeq: event.seq,
          kind: opKind,
          status: "not_started",
          sideEffecting,
          autoRetryAllowed: !sideEffecting,
          targetPath: event.targetPath,
          expectedDiskHash: event.expectedDiskHash,
          checkpointId: event.checkpointId,
          summary: event.note,
          startedAt: now,
          updatedAt: now,
        });
      }
      snapshot.lastStatus = "running";
      break;
    }
    case "operation_started": {
      const opKind = event.operationKind ?? "read";
      const sideEffecting = SIDE_EFFECTING_KINDS.has(opKind);
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "started";
        existing.eventId = event.id;
        existing.eventSeq = event.seq;
        if (event.targetPath) existing.targetPath = event.targetPath;
        if (event.expectedDiskHash) existing.expectedDiskHash = event.expectedDiskHash;
        if (event.checkpointId) existing.checkpointId = event.checkpointId;
        existing.updatedAt = now;
      } else if (event.operationId) {
        snapshot.pendingOperations.push({
          operationId: event.operationId,
          eventId: event.id,
          eventSeq: event.seq,
          kind: opKind,
          status: "started",
          sideEffecting,
          autoRetryAllowed: !sideEffecting,
          targetPath: event.targetPath,
          expectedDiskHash: event.expectedDiskHash,
          checkpointId: event.checkpointId,
          summary: event.note,
          startedAt: now,
          updatedAt: now,
        });
      }
      snapshot.lastStatus = "running";
      break;
    }
    case "operation_acked": {
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "completed";
        existing.autoRetryAllowed = false;
        existing.evidenceNote = event.note ?? existing.evidenceNote;
        existing.updatedAt = now;
      }
      break;
    }
    case "operation_failed": {
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "failed";
        existing.evidenceNote = event.note;
        existing.updatedAt = now;
      }
      break;
    }
    case "operation_cancelled": {
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "cancelled";
        existing.autoRetryAllowed = false;
        existing.evidenceNote = event.note;
        existing.updatedAt = now;
      }
      break;
    }
    case "operation_resolved": {
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "completed";
        existing.autoRetryAllowed = false;
        existing.evidenceNote = event.note ?? "Resolved by user";
        existing.updatedAt = now;
      }
      const stillPending = snapshot.pendingOperations.some(
        (o) => o.status === "needs_confirmation" || o.status === "effect_evidenced" || o.status === "started"
      );
      if (!stillPending && (snapshot.lastStatus === "uncertain" || snapshot.lastStatus === "partial")) {
        snapshot.lastStatus = "completed";
      }
      break;
    }
    case "checkpoint_saved": {
      if (event.checkpointId && !snapshot.checkpoints.some((c) => c.checkpointId === event.checkpointId)) {
        snapshot.checkpoints.push({
          checkpointId: event.checkpointId,
          eventSeq: event.seq,
          createdAt: now,
          files: event.files,
        });
      }
      break;
    }
    case "compaction_started": {
      if (event.operationId && !findOp(event.operationId)) {
        snapshot.pendingOperations.push({
          operationId: event.operationId,
          eventId: event.id,
          eventSeq: event.seq,
          kind: "compaction",
          status: "started",
          sideEffecting: false,
          autoRetryAllowed: false,
          summary: event.note ?? "Semantic compaction in progress",
          startedAt: now,
          updatedAt: now,
        });
      }
      break;
    }
    case "compaction_committed": {
      const existing = findOp(event.operationId);
      if (existing) {
        existing.status = "completed";
        existing.updatedAt = now;
      }
      const block = event.summaryBlock ?? "";
      snapshot.compactionBoundary = {
        eventSeq: event.seq,
        summaryHash: hashText(block),
        summaryBlock: block,
        updatedAt: now,
      };
      break;
    }
    case "turn_stopped": {
      snapshot.stoppedAtSeq = Math.max(snapshot.stoppedAtSeq ?? 0, event.turnSeq ?? event.seq);
      snapshot.lastStatus = "aborted";
      for (const op of snapshot.pendingOperations) {
        if (op.status === "not_started") {
          op.status = "cancelled";
          op.autoRetryAllowed = false;
          op.updatedAt = now;
        }
      }
      break;
    }
    case "turn_completed": {
      const hasUncertain = snapshot.pendingOperations.some(
        (o) => o.status === "needs_confirmation" || o.status === "effect_evidenced"
      );
      snapshot.lastStatus = hasUncertain ? "uncertain" : "completed";
      break;
    }
  }

  recordProcessedEvent(snapshot, event);
  saveSessionRecoverySnapshot(snapshot, params.baseDataDir);
  return { accepted: true, reason: "ok", snapshot };
}

function isSummaryCorrupted(boundary: CompactionBoundaryRef | null): boolean {
  if (!boundary) return false;
  if (!boundary.summaryBlock || !boundary.summaryBlock.trim()) return true;
  if (hashText(boundary.summaryBlock) !== boundary.summaryHash) return true;
  const openSummary = (boundary.summaryBlock.match(/<context_summary\b/gi) ?? []).length;
  const closeSummary = (boundary.summaryBlock.match(/<\/context_summary>/gi) ?? []).length;
  return openSummary !== closeSummary;
}

/**
 * Reconciles a persisted session snapshot after a process crash/restart against
 * actual disk state, checkpoints, live background job IDs, and trusted messages.
 * Idempotent across repeated restarts; NEVER auto-re-executes side-effecting ops
 * (`write`, `edit`, `merge`, `push`, `shell`) whose outcome is uncertain.
 */
export function reconcileSessionAfterRestart(params: {
  conversationId: string;
  trustedMessages?: ChatCompressionMessage[];
  liveBackgroundJobIds?: ReadonlySet<string>;
  baseDataDir?: string;
}): RestartReconciliationResult {
  const { snapshot, corrupted } = readSessionRecoverySnapshot(
    params.conversationId,
    params.baseDataDir
  );
  const now = new Date().toISOString();
  const limitations = new Set<string>(snapshot.limitations);
  const phantomJobsCleared: string[] = [];
  let rebuiltSummary = false;

  if (corrupted) {
    limitations.add(
      "Recovery snapshot file was unreadable or schema-corrupted; rebuilt from trusted session history."
    );
  }

  for (const op of snapshot.pendingOperations) {
    if (op.kind === "background_job" && (op.status === "started" || op.status === "not_started")) {
      const stillAlive = params.liveBackgroundJobIds?.has(op.operationId) ?? false;
      if (!stillAlive) {
        op.status = "cancelled";
        op.autoRetryAllowed = false;
        op.evidenceNote = "Process restarted; background job is no longer running (phantom cleared).";
        op.updatedAt = now;
        phantomJobsCleared.push(op.operationId);
      }
      continue;
    }

    if (op.kind === "compaction" && op.status === "started") {
      op.status = "failed";
      op.autoRetryAllowed = false;
      op.evidenceNote = "Interrupted mid-compaction; will rebuild active state deterministically.";
      op.updatedAt = now;
      rebuiltSummary = true;
      continue;
    }

    if (op.status === "started") {
      if (op.sideEffecting) {
        op.autoRetryAllowed = false;
        const diskHash = op.targetPath ? hashFileSync(op.targetPath) : null;
        if (diskHash && op.expectedDiskHash && diskHash === op.expectedDiskHash) {
          op.status = "effect_evidenced";
          op.evidenceNote = `Disk bytes match expected hash (${diskHash}) before ack; confirm before continuing.`;
        } else {
          op.status = "needs_confirmation";
          op.evidenceNote =
            "Interrupted during side-effecting operation with unknown outcome; manual confirmation required (auto-retry disabled).";
        }
        op.updatedAt = now;
      } else {
        op.status = "not_started";
        op.autoRetryAllowed = true;
        op.updatedAt = now;
      }
    }
  }

  // Rebuild corrupted or interrupted compaction summary from trusted persisted messages
  if (rebuiltSummary || isSummaryCorrupted(snapshot.compactionBoundary)) {
    const trusted = params.trustedMessages ?? [];
    const state = reduceActiveContextState(trusted);
    const mustKeep = formatMustKeepBlock(extractMustKeepFacts(trusted));
    const activeBlock = formatActiveContextStateBlock(state);
    const rebuiltText = [
      mustKeep,
      activeBlock,
      '<context_summary tier="rebuilt-deterministic">\nRebuilt from trusted persisted events after interrupted or corrupted compaction.\n</context_summary>',
    ]
      .filter(Boolean)
      .join("\n\n");
    snapshot.compactionBoundary = {
      eventSeq: snapshot.lastCommittedEventSeq,
      summaryHash: hashText(rebuiltText),
      summaryBlock: rebuiltText,
      updatedAt: now,
      rebuiltFromEvents: true,
    };
    rebuiltSummary = true;
    limitations.add(
      "Compacted summary was corrupted or interrupted and was deterministically rebuilt from trusted persisted events; pre-compaction raw logs may be incomplete."
    );
  }

  const needsUserConfirmation = snapshot.pendingOperations.filter(
    (o) => o.status === "needs_confirmation" || o.status === "effect_evidenced"
  );
  const hasUnfinalizedCompleted =
    snapshot.lastStatus === "running" &&
    snapshot.pendingOperations.some((o) => o.status === "completed");

  if (needsUserConfirmation.length > 0) {
    snapshot.lastStatus = "uncertain";
  } else if (hasUnfinalizedCompleted || snapshot.lastStatus === "running") {
    snapshot.lastStatus = "partial";
  }

  snapshot.limitations = Array.from(limitations);
  saveSessionRecoverySnapshot(snapshot, params.baseDataDir);

  return {
    snapshot,
    needsUserConfirmation,
    phantomJobsCleared,
    rebuiltSummary,
    limitations: snapshot.limitations,
  };
}

/**
 * Forks a session strictly at `branchEventSeq` so ZERO future facts, checkpoints,
 * or messages after the branch point leak into the forked conversation.
 */
export function forkSessionSnapshot(params: {
  sourceConversationId: string;
  forkConversationId: string;
  branchEventSeq: number;
  sourceMessages: Array<ChatCompressionMessage & { eventSeq?: number }>;
  baseDataDir?: string;
}): ForkSessionResult {
  const { snapshot: source } = readSessionRecoverySnapshot(
    params.sourceConversationId,
    params.baseDataDir
  );
  const branchMessages = params.sourceMessages.filter(
    (m, idx) => (m.eventSeq ?? idx + 1) <= params.branchEventSeq
  );
  const activeState = reduceActiveContextState(branchMessages);
  const now = new Date().toISOString();

  const forkSnapshot: SessionRecoverySnapshot = {
    schemaVersion: SESSION_RECOVERY_SCHEMA_VERSION,
    conversationId: params.forkConversationId,
    branchLineage: [...source.branchLineage, params.forkConversationId],
    parentConversationId: params.sourceConversationId,
    forkPointEventSeq: params.branchEventSeq,
    historyRevision: 1,
    lastCommittedEventId: source.lastCommittedEventSeq <= params.branchEventSeq ? source.lastCommittedEventId : null,
    lastCommittedEventSeq: Math.min(source.lastCommittedEventSeq, params.branchEventSeq),
    processedEventIds: [],
    stoppedAtSeq: null,
    compactionBoundary:
      source.compactionBoundary && source.compactionBoundary.eventSeq <= params.branchEventSeq
        ? { ...source.compactionBoundary }
        : null,
    checkpoints: source.checkpoints.filter((c) => c.eventSeq <= params.branchEventSeq),
    pendingOperations: source.pendingOperations
      .filter((o) => o.eventSeq <= params.branchEventSeq)
      .map((o) => ({ ...o })),
    lastStatus: "idle",
    limitations: [],
    updatedAt: now,
  };

  saveSessionRecoverySnapshot(forkSnapshot, params.baseDataDir);
  return { snapshot: forkSnapshot, messages: branchMessages, activeState };
}

/**
 * Rolls back derived recovery state on Undo to `targetEventSeq`:
 * invalidates any newer compaction boundary or pending operations and restores
 * canonical active rules and open tasks strictly as of the rollback point.
 */
export function rollbackSessionToUndoPoint(params: {
  conversationId: string;
  targetEventSeq: number;
  historyUpToPoint: ChatCompressionMessage[];
  baseDataDir?: string;
}): UndoSessionResult {
  const { snapshot } = readSessionRecoverySnapshot(params.conversationId, params.baseDataDir);
  const invalidatedCompaction = Boolean(
    snapshot.compactionBoundary && snapshot.compactionBoundary.eventSeq > params.targetEventSeq
  );
  const beforeOps = snapshot.pendingOperations.length;
  snapshot.pendingOperations = snapshot.pendingOperations.filter(
    (o) => o.eventSeq <= params.targetEventSeq
  );
  const invalidatedOperations = beforeOps - snapshot.pendingOperations.length;
  snapshot.checkpoints = snapshot.checkpoints.filter((c) => c.eventSeq <= params.targetEventSeq);
  if (invalidatedCompaction) {
    snapshot.compactionBoundary = null;
  }
  snapshot.historyRevision += 1;
  snapshot.lastCommittedEventSeq = Math.min(snapshot.lastCommittedEventSeq, params.targetEventSeq);
  snapshot.lastStatus = "idle";

  const activeState = reduceActiveContextState(params.historyUpToPoint);
  saveSessionRecoverySnapshot(snapshot, params.baseDataDir);

  return {
    snapshot,
    activeState,
    invalidatedCompaction,
    invalidatedOperations,
  };
}

/**
 * Builds a concise `<recovery_status>` system notice when a session has unconfirmed
 * side-effecting operations, partial interrupted progress, or rebuilt-summary limitations.
 */
export function formatRecoveryStatusNotice(snapshot: SessionRecoverySnapshot): string {
  const uncertain = snapshot.pendingOperations.filter(
    (o) => o.status === "needs_confirmation" || o.status === "effect_evidenced"
  );
  if (
    uncertain.length === 0 &&
    snapshot.lastStatus !== "partial" &&
    snapshot.lastStatus !== "uncertain" &&
    snapshot.limitations.length === 0
  ) {
    return "";
  }
  const lines: string[] = [
    `<recovery_status status="${snapshot.lastStatus}" last_committed_seq="${snapshot.lastCommittedEventSeq}">`,
  ];
  for (const op of uncertain) {
    lines.push(
      `- [${op.status}] ${op.kind} (${op.operationId}${op.targetPath ? ` @ ${op.targetPath}` : ""}): ${op.evidenceNote ?? "Requires user confirmation before retrying."}`
    );
  }
  for (const lim of snapshot.limitations) {
    lines.push(`- [limitation] ${lim}`);
  }
  lines.push(
    "Do NOT automatically re-execute uncertain write, edit, merge, push, or shell operations until verified or confirmed by the user."
  );
  lines.push("</recovery_status>");
  return lines.join("\n");
}
