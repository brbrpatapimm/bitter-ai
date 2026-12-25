import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import {
  attachUiWindowWithoutInterruptingLiveJobs,
  fullExitResidentWorker,
  getResidentWorkerConfig,
  listResidentQueueAndHistory,
  reconcileResidentJobsAfterCrash,
  setWindowClosedToTray,
  type ResidentJobRecord,
} from "@/lib/workforce/resident-worker";

export type NativeResidentPhase =
  | "visible"
  | "hidden_resident"
  | "draining"
  | "stopped"
  | "recovery";

export interface InstanceLockRecord {
  instanceId: string;
  pid: number;
  ownerId: string;
  workspaceKey: string;
  acquiredAt: number;
}

export interface InstanceLockResult {
  acquired: boolean;
  phase: NativeResidentPhase;
  previousCrashed: boolean;
  existingInstance?: InstanceLockRecord;
  action: "primary_active" | "recovery_required" | "focus_existing_visible_window";
}

export interface WindowCloseDecision {
  action: "hide_to_tray" | "keep_window_visible" | "exit_normally";
  phase: NativeResidentPhase;
  hiddenWorkerCreated: boolean;
  restorePathAvailable: boolean;
  reason: string;
}

export interface FullExitDrainResult {
  phase: "stopped";
  stoppedRunningCount: number;
  preservedQueuedCount: number;
  leaseReleased: boolean;
  lockReleased: boolean;
  terminatedPids: number[];
  remainingAlivePids: number[];
}

export interface ResumeRecoveryItem {
  jobId: string;
  effectKey: string;
  title: string;
  receiptCount: number;
  decisionRequired: "confirm_completed" | "retry_manually" | "discard";
}

export interface ResumeReconciliationResult {
  allowedToDispatch: boolean;
  phase: NativeResidentPhase;
  blockedReasons: string[];
  reconciledCompleted: string[];
  markedNeedsRecovery: string[];
  requeued: string[];
  recoveryItems: ResumeRecoveryItem[];
}

function getLockFilePath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "workforce");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "resident-instance.lock.json");
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Single-instance lock preventing duplicate resident workers when the app is launched twice.
 * Detects stale locks left behind by a crashed PID and transitions the new launch into `recovery`.
 */
export function acquireNativeInstanceLock(params: {
  instanceId: string;
  ownerId: string;
  workspaceRoot: string;
  pid?: number;
  nowMs?: number;
  baseDataDir?: string;
  checkPidAlive?: (pid: number) => boolean;
}): InstanceLockResult {
  const lockPath = getLockFilePath(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const pid = params.pid ?? process.pid;
  const now = params.nowMs ?? Date.now();
  const aliveCheck = params.checkPidAlive ?? isPidAlive;

  const record: InstanceLockRecord = {
    instanceId: params.instanceId.trim(),
    pid,
    ownerId: params.ownerId.trim(),
    workspaceKey,
    acquiredAt: now,
  };

  let previousCrashed = false;
  if (fs.existsSync(lockPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, "utf8").replace(/^\uFEFF/, "")) as InstanceLockRecord;
      if (existing.instanceId === record.instanceId) {
        return {
          acquired: true,
          phase: "visible",
          previousCrashed: false,
          existingInstance: existing,
          action: "primary_active",
        };
      }
      if (aliveCheck(existing.pid)) {
        return {
          acquired: false,
          phase: "visible",
          previousCrashed: false,
          existingInstance: existing,
          action: "focus_existing_visible_window",
        };
      }
      previousCrashed = true;
      fs.rmSync(lockPath, { force: true });
    } catch {
      previousCrashed = true;
      fs.rmSync(lockPath, { force: true });
    }
  }

  try {
    const fd = fs.openSync(lockPath, "wx");
    try {
      fs.writeFileSync(fd, JSON.stringify(record, null, 2), "utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    const existing = fs.existsSync(lockPath)
      ? (JSON.parse(fs.readFileSync(lockPath, "utf8").replace(/^\uFEFF/, "")) as InstanceLockRecord)
      : undefined;
    return {
      acquired: false,
      phase: "visible",
      previousCrashed: false,
      existingInstance: existing,
      action: "focus_existing_visible_window",
    };
  }

  return {
    acquired: true,
    phase: previousCrashed ? "recovery" : "visible",
    previousCrashed,
    action: previousCrashed ? "recovery_required" : "primary_active",
  };
}

export function releaseNativeInstanceLock(params: {
  instanceId: string;
  baseDataDir?: string;
}): boolean {
  const lockPath = getLockFilePath(params.baseDataDir);
  if (!fs.existsSync(lockPath)) return false;
  try {
    const existing = JSON.parse(fs.readFileSync(lockPath, "utf8").replace(/^\uFEFF/, "")) as InstanceLockRecord;
    if (existing.instanceId !== params.instanceId.trim()) return false;
  } catch {
    // Allow cleanup of corrupt lock
  }
  fs.rmSync(lockPath, { force: true });
  return true;
}

/**
 * Evaluates a window close request with an explicit restore-path guard:
 * - Resident OFF -> exit_normally (no hidden worker)
 * - Resident ON but tray unavailable/unverified -> keep_window_visible (no hidden worker)
 * - Resident ON and tray verified -> hide_to_tray (hidden_resident)
 */
export function evaluateWindowCloseTransition(params: {
  ownerId: string;
  workspaceRoot: string;
  restorePathVerified: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): WindowCloseDecision {
  const cfg = getResidentWorkerConfig(params);
  if (!cfg.trayResidentEnabled) {
    return {
      action: "exit_normally",
      phase: "stopped",
      hiddenWorkerCreated: false,
      restorePathAvailable: true,
      reason: "resident_mode_off",
    };
  }
  if (!cfg.trayAvailable || !params.restorePathVerified) {
    return {
      action: "keep_window_visible",
      phase: "visible",
      hiddenWorkerCreated: false,
      restorePathAvailable: true,
      reason: "tray_restore_path_unavailable",
    };
  }
  const trayRes = setWindowClosedToTray(params);
  if (!trayRes.keptAliveInTray) {
    return {
      action: "keep_window_visible",
      phase: "visible",
      hiddenWorkerCreated: false,
      restorePathAvailable: true,
      reason: "tray_state_not_kept_alive",
    };
  }
  return {
    action: "hide_to_tray",
    phase: "hidden_resident",
    hiddenWorkerCreated: false,
    restorePathAvailable: true,
    reason: "resident_hidden_with_verified_tray",
  };
}

export function restoreFromResidentTray(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { phase: "visible"; liveLeaseActive: boolean; preservedRunningJobs: number } {
  const attached = attachUiWindowWithoutInterruptingLiveJobs(params);
  return {
    phase: "visible",
    liveLeaseActive: attached.liveLeaseActive,
    preservedRunningJobs: attached.preservedRunningJobs,
  };
}

/**
 * Full Exit: stops intake, drains running jobs, terminates owned child PIDs, releases SQLite lease & instance lock.
 */
export async function executeNativeFullExit(params: {
  instanceId: string;
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  ownedPids?: number[];
  drainTimeoutMs?: number;
  nowMs?: number;
  baseDataDir?: string;
  terminatePid?: (pid: number) => void;
  checkPidAlive?: (pid: number) => boolean;
}): Promise<FullExitDrainResult> {
  const ownedPids = [...(params.ownedPids ?? [])];
  const terminate =
    params.terminatePid ??
    ((pid: number) => {
      try {
        process.kill(pid);
      } catch {
        // already exited
      }
    });
  const aliveCheck = params.checkPidAlive ?? isPidAlive;

  const exitRes = fullExitResidentWorker({
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    workerId: params.workerId,
    nowMs: params.nowMs,
    baseDataDir: params.baseDataDir,
    onStopRunningJobs: () => {
      for (const pid of ownedPids) terminate(pid);
    },
  });

  // Also terminate any owned PIDs even if queue had 0 running jobs at the instant of Full Exit.
  for (const pid of ownedPids) terminate(pid);

  let remainingAlivePids = ownedPids.filter((pid) => aliveCheck(pid));
  if (remainingAlivePids.length > 0 && !params.checkPidAlive) {
    const deadline = Date.now() + Math.max(250, params.drainTimeoutMs ?? 2000);
    while (remainingAlivePids.length > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
      remainingAlivePids = remainingAlivePids.filter((pid) => aliveCheck(pid));
    }
  }
  const lockReleased = releaseNativeInstanceLock({
    instanceId: params.instanceId,
    baseDataDir: params.baseDataDir,
  });

  return {
    phase: "stopped",
    stoppedRunningCount: exitRes.stoppedRunningCount,
    preservedQueuedCount: exitRes.preservedQueuedCount,
    leaseReleased: exitRes.leaseReleased,
    lockReleased,
    terminatedPids: ownedPids.filter((pid) => !remainingAlivePids.includes(pid)),
    remainingAlivePids,
  };
}

/**
 * Re-validates scope, login, mode, Stop, TTL, approval, and receipts after crash or sleep
 * before allowing queued jobs to resume.
 */
export function reconcileNativeResume(params: {
  ownerId: string;
  workspaceRoot: string;
  expectedScopeKey: string;
  loggedIn: boolean;
  stopRequested: boolean;
  ttlValid: boolean;
  approvalValid: boolean;
  verifyReceiptState: (job: ResidentJobRecord) => "effect_proven" | "ambiguous" | "not_executed";
  nowMs?: number;
  baseDataDir?: string;
}): ResumeReconciliationResult {
  const actualScopeKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const cfg = getResidentWorkerConfig(params);
  const blockedReasons: string[] = [];

  if (actualScopeKey !== params.expectedScopeKey) blockedReasons.push("scope_mismatch");
  if (!params.loggedIn) blockedReasons.push("not_logged_in");
  if (params.stopRequested) blockedReasons.push("stop_requested");
  if (!params.ttlValid) blockedReasons.push("ttl_expired");
  if (!params.approvalValid) blockedReasons.push("approval_invalid");
  if (cfg.paused) blockedReasons.push("worker_paused");

  const rec = reconcileResidentJobsAfterCrash({
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    verifyReceiptState: params.verifyReceiptState,
    nowMs: params.nowMs,
    baseDataDir: params.baseDataDir,
  });

  const lists = listResidentQueueAndHistory(params);
  const recoveryItems: ResumeRecoveryItem[] = lists.queue
    .filter((j) => j.status === "needs_recovery")
    .map((j) => ({
      jobId: j.jobId,
      effectKey: j.effectKey,
      title: j.title,
      receiptCount: j.effectIntentAt ? 1 : 0,
      decisionRequired: "confirm_completed",
    }));

  const hasPendingRecovery = recoveryItems.length > 0;
  const allowedToDispatch = blockedReasons.length === 0 && !hasPendingRecovery;
  return {
    allowedToDispatch,
    phase: hasPendingRecovery ? "recovery" : "visible",
    blockedReasons,
    reconciledCompleted: rec.reconciledCompleted,
    markedNeedsRecovery: rec.markedNeedsRecovery,
    requeued: rec.requeued,
    recoveryItems,
  };
}
