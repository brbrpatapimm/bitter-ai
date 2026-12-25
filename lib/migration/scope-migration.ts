import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalWorkspaceEpisodicScope, normalizeCanonicalRootPath } from "@/lib/memory/workspace-identity";
import { appendPermissionAuditLog } from "@/lib/permissions/audit";
import type { PermissionGrantStore } from "@/lib/permissions/policy";

export const CURRENT_PROFILE_SCHEMA_VERSION = 3;

export interface ScopedDataRecord {
  id: string;
  ownerId: string;
  workspaceRoot: string;
  workspaceScopeKey?: string;
  kind: "recall" | "timeline" | "export" | "setting";
  content: string;
  createdAt: number;
  expiresAt?: number;
}

export interface ProfileStoreDocument {
  schemaVersion: number;
  migratedAt?: number;
  appliedSteps?: string[];
  settings: Record<string, string | number | boolean>;
  records: ScopedDataRecord[];
  quarantined: Array<{ record: ScopedDataRecord; reason: string; quarantinedAt: number }>;
}

export interface BackupManifest {
  backupId: string;
  createdAt: number;
  sourceFile: string;
  backupFile: string;
  sha256: string;
  schemaVersion: number;
  recordCount: number;
  retentionDays: number;
}

export interface MigrationResult {
  ok: boolean;
  status: "migrated" | "already_current" | "read_only_newer_schema" | "rolled_back" | "blocked_writer_lock";
  readOnly: boolean;
  schemaVersion: number;
  appliedSteps: string[];
  backup?: BackupManifest;
  recordCount: number;
  quarantinedCount: number;
  restoreInstructions?: string;
  error?: string;
}

export interface ScopedPurgeResult {
  ok: boolean;
  purgedScopeKey: string;
  removedCount: number;
  remainingCount: number;
  revokedGrantCount: number;
  stoppedJobs: boolean;
  invalidatedIndex: boolean;
  backupRetentionNotice: string;
  auditLogged: boolean;
}

function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function deriveCanonicalScopeKey(workspaceRoot: string): string {
  const canonical = normalizeCanonicalRootPath(workspaceRoot) ?? path.resolve(workspaceRoot);
  return canonicalWorkspaceEpisodicScope(canonical);
}

export function acquireMigrationWriterLock(
  lockFilePath: string,
  writerId: string
): { acquired: boolean; holder?: string } {
  fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
  try {
    const fd = fs.openSync(lockFilePath, "wx");
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ writerId, pid: process.pid, acquiredAt: Date.now() }),
        "utf8"
      );
    } finally {
      fs.closeSync(fd);
    }
    return { acquired: true };
  } catch {
    let holder = "unknown";
    try {
      const parsed = JSON.parse(fs.readFileSync(lockFilePath, "utf8").replace(/^\uFEFF/, "")) as { writerId?: string };
      if (parsed.writerId) holder = parsed.writerId;
    } catch {
      // ignore
    }
    return { acquired: false, holder };
  }
}

export function releaseMigrationWriterLock(lockFilePath: string, writerId: string): boolean {
  if (!fs.existsSync(lockFilePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(lockFilePath, "utf8").replace(/^\uFEFF/, "")) as { writerId?: string };
    if (parsed.writerId && parsed.writerId !== writerId) return false;
  } catch {
    // allow cleanup of corrupt lock
  }
  fs.rmSync(lockFilePath, { force: true });
  return true;
}

export function createVerifiedProfileBackup(
  sourceFilePath: string,
  backupDir: string,
  nowMs = Date.now()
): BackupManifest {
  const raw = fs.readFileSync(sourceFilePath, "utf8");
  const parsed = JSON.parse(raw) as ProfileStoreDocument;
  const sha256 = sha256Text(raw);
  const backupId = `bkp_${nowMs}_${sha256.slice(0, 8)}`;
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `${backupId}.json`);
  fs.writeFileSync(backupFile, raw, "utf8");

  // Verify readability and checksum match immediately
  const verifyRaw = fs.readFileSync(backupFile, "utf8");
  if (sha256Text(verifyRaw) !== sha256) {
    throw new Error("Backup verification checksum mismatch");
  }
  const manifest: BackupManifest = {
    backupId,
    createdAt: nowMs,
    sourceFile: sourceFilePath,
    backupFile,
    sha256,
    schemaVersion: Number(parsed.schemaVersion ?? 1),
    recordCount: Array.isArray(parsed.records) ? parsed.records.length : 0,
    retentionDays: 7,
  };
  fs.writeFileSync(path.join(backupDir, `${backupId}.manifest.json`), JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

/**
 * Splits valid owner-bound records from ownerless/expired/cross-account records (quarantined).
 */
export function partitionAndQuarantineRecords(params: {
  records: ScopedDataRecord[];
  activeOwnerId?: string;
  nowMs?: number;
}): {
  valid: ScopedDataRecord[];
  quarantined: Array<{ record: ScopedDataRecord; reason: string; quarantinedAt: number }>;
} {
  const now = params.nowMs ?? Date.now();
  const valid: ScopedDataRecord[] = [];
  const quarantined: Array<{ record: ScopedDataRecord; reason: string; quarantinedAt: number }> = [];

  for (const rec of params.records) {
    const owner = (rec.ownerId ?? "").trim();
    if (!owner) {
      quarantined.push({ record: rec, reason: "missing_owner", quarantinedAt: now });
      continue;
    }
    if (typeof rec.expiresAt === "number" && now > rec.expiresAt) {
      quarantined.push({ record: rec, reason: "expired_retention", quarantinedAt: now });
      continue;
    }
    if (params.activeOwnerId && owner !== params.activeOwnerId.trim()) {
      quarantined.push({ record: rec, reason: "cross_account_owner", quarantinedAt: now });
      continue;
    }
    const scopeKey = rec.workspaceScopeKey || deriveCanonicalScopeKey(rec.workspaceRoot);
    valid.push({ ...rec, ownerId: owner, workspaceScopeKey: scopeKey });
  }
  return { valid, quarantined };
}

/**
 * Strictly scoped query for recall, timeline, and export — never leaks ownerless, expired,
 * cross-account, or sibling-workspace records even when folder basenames match.
 */
export function queryScopedProfileData(params: {
  doc: ProfileStoreDocument;
  ownerId: string;
  workspaceRoot: string;
  kind?: ScopedDataRecord["kind"];
  nowMs?: number;
}): ScopedDataRecord[] {
  const owner = params.ownerId.trim();
  if (!owner) return [];
  const targetScope = deriveCanonicalScopeKey(params.workspaceRoot);
  const now = params.nowMs ?? Date.now();
  return params.doc.records.filter((r) => {
    if ((r.ownerId ?? "").trim() !== owner) return false;
    if (typeof r.expiresAt === "number" && now > r.expiresAt) return false;
    const scopeKey = r.workspaceScopeKey || deriveCanonicalScopeKey(r.workspaceRoot);
    if (scopeKey !== targetScope) return false;
    if (params.kind && r.kind !== params.kind) return false;
    return true;
  });
}

function writeAtomicJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

/**
 * Transactional, idempotent sequential profile migration with single-writer lock,
 * verified backup, rollback on mid-migration failure, and read-only fallback for newer schemas.
 */
export function migrateProfileStore(params: {
  storeFilePath: string;
  backupDir: string;
  lockFilePath: string;
  writerId: string;
  nowMs?: number;
  simulateCrashAtStep?: string;
}): MigrationResult {
  const now = params.nowMs ?? Date.now();
  const lock = acquireMigrationWriterLock(params.lockFilePath, params.writerId);
  if (!lock.acquired) {
    return {
      ok: false,
      status: "blocked_writer_lock",
      readOnly: true,
      schemaVersion: 0,
      appliedSteps: [],
      recordCount: 0,
      quarantinedCount: 0,
      error: `Writer lock held by ${lock.holder ?? "another process"}`,
    };
  }

  let backup: BackupManifest | undefined;
  try {
    const raw = fs.readFileSync(params.storeFilePath, "utf8");
    const doc = JSON.parse(raw) as ProfileStoreDocument;
    const startVer = Number(doc.schemaVersion ?? 1);

    if (startVer > CURRENT_PROFILE_SCHEMA_VERSION) {
      return {
        ok: true,
        status: "read_only_newer_schema",
        readOnly: true,
        schemaVersion: startVer,
        appliedSteps: [],
        recordCount: doc.records.length,
        quarantinedCount: doc.quarantined?.length ?? 0,
        restoreInstructions: `Schema v${startVer} is newer than supported v${CURRENT_PROFILE_SCHEMA_VERSION}. Opened read-only without destructive downgrade; upgrade Bitter AI or restore a v${CURRENT_PROFILE_SCHEMA_VERSION} backup.`,
      };
    }

    if (startVer === CURRENT_PROFILE_SCHEMA_VERSION) {
      return {
        ok: true,
        status: "already_current",
        readOnly: false,
        schemaVersion: startVer,
        appliedSteps: [],
        recordCount: doc.records.length,
        quarantinedCount: doc.quarantined?.length ?? 0,
      };
    }

    backup = createVerifiedProfileBackup(params.storeFilePath, params.backupDir, now);
    const next: ProfileStoreDocument = {
      schemaVersion: startVer,
      settings: { ...(doc.settings ?? {}) },
      records: [...(doc.records ?? [])],
      quarantined: [...(doc.quarantined ?? [])],
      appliedSteps: [...(doc.appliedSteps ?? [])],
    };
    const newlyApplied: string[] = [];

    if (next.schemaVersion < 2) {
      const step = "v1_to_v2_canonical_scopes";
      if (params.simulateCrashAtStep === step) throw new Error("Simulated crash during v1->v2");
      next.records = next.records.map((r) => ({
        ...r,
        workspaceScopeKey: r.workspaceScopeKey || deriveCanonicalScopeKey(r.workspaceRoot),
      }));
      next.schemaVersion = 2;
      next.appliedSteps!.push(step);
      newlyApplied.push(step);
    }

    if (next.schemaVersion < 3) {
      const step = "v2_to_v3_owner_quarantine";
      if (params.simulateCrashAtStep === step) throw new Error("Simulated crash during v2->v3");
      const part = partitionAndQuarantineRecords({ records: next.records, nowMs: now });
      next.records = part.valid;
      next.quarantined = [...next.quarantined, ...part.quarantined];
      next.schemaVersion = 3;
      next.appliedSteps!.push(step);
      newlyApplied.push(step);
    }

    // Validate record conservation (valid + newly quarantined equals source count)
    const totalBefore = (doc.records?.length ?? 0) + (doc.quarantined?.length ?? 0);
    const totalAfter = next.records.length + next.quarantined.length;
    if (totalAfter !== totalBefore) {
      throw new Error(`Migration count mismatch: before=${totalBefore}, after=${totalAfter}`);
    }

    next.migratedAt = now;
    writeAtomicJson(params.storeFilePath, next);
    return {
      ok: true,
      status: "migrated",
      readOnly: false,
      schemaVersion: next.schemaVersion,
      appliedSteps: newlyApplied,
      backup,
      recordCount: next.records.length,
      quarantinedCount: next.quarantined.length,
    };
  } catch (err) {
    if (backup && fs.existsSync(backup.backupFile)) {
      fs.copyFileSync(backup.backupFile, params.storeFilePath);
    }
    return {
      ok: false,
      status: "rolled_back",
      readOnly: false,
      schemaVersion: backup?.schemaVersion ?? 1,
      appliedSteps: [],
      backup,
      recordCount: backup?.recordCount ?? 0,
      quarantinedCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    releaseMigrationWriterLock(params.lockFilePath, params.writerId);
  }
}

/**
 * Purges ONLY the confirmed `(ownerId, canonicalScopeKey)` slice, stopping jobs,
 * invalidating indexes, revoking grants, and logging minimal redacted audit metadata.
 */
export function purgeConfirmedWorkspaceScope(params: {
  storeFilePath: string;
  ownerId: string;
  workspaceRoot: string;
  confirmed: boolean;
  grantStore?: PermissionGrantStore;
  auditLogPath?: string;
  onStopJobs?: (scopeKey: string) => void;
  onInvalidateIndex?: (scopeKey: string) => void;
  nowMs?: number;
}): ScopedPurgeResult {
  const scopeKey = deriveCanonicalScopeKey(params.workspaceRoot);
  if (!params.confirmed) {
    return {
      ok: false,
      purgedScopeKey: scopeKey,
      removedCount: 0,
      remainingCount: 0,
      revokedGrantCount: 0,
      stoppedJobs: false,
      invalidatedIndex: false,
      backupRetentionNotice: "Purge cancelled: explicit user confirmation is required.",
      auditLogged: false,
    };
  }

  const owner = params.ownerId.trim();
  params.onStopJobs?.(scopeKey);
  params.onInvalidateIndex?.(scopeKey);
  const revokedGrantCount = params.grantStore ? params.grantStore.revokeWorkspace(scopeKey, params.nowMs) : 0;

  const doc = JSON.parse(fs.readFileSync(params.storeFilePath, "utf8").replace(/^\uFEFF/, "")) as ProfileStoreDocument;
  const kept: ScopedDataRecord[] = [];
  let removedCount = 0;
  for (const rec of doc.records) {
    const recScope = rec.workspaceScopeKey || deriveCanonicalScopeKey(rec.workspaceRoot);
    if (rec.ownerId.trim() === owner && recScope === scopeKey) {
      removedCount += 1;
    } else {
      kept.push(rec);
    }
  }
  doc.records = kept;
  writeAtomicJson(params.storeFilePath, doc);

  let auditLogged = false;
  if (params.auditLogPath) {
    const audit = appendPermissionAuditLog(params.auditLogPath, {
      runId: `purge_${params.nowMs ?? Date.now()}`,
      workspaceId: scopeKey,
      action: "write",
      scope: scopeKey,
      decision: "allow",
      outcome: "executed",
      reason: `Confirmed scoped purge removed ${removedCount} record(s) and revoked ${revokedGrantCount} grant(s).`,
    });
    auditLogged = audit.logged;
  }

  return {
    ok: true,
    purgedScopeKey: scopeKey,
    removedCount,
    remainingCount: kept.length,
    revokedGrantCount,
    stoppedJobs: true,
    invalidatedIndex: true,
    backupRetentionNotice:
      "Active workspace records removed. Pre-migration backup snapshots expire automatically after 7 days unless deleted manually.",
    auditLogged,
  };
}
