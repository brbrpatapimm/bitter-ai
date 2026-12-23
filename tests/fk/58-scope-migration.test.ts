import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { PermissionGrantStore } from "@/lib/permissions/policy";
import { FK_STORAGE_INVENTORY } from "@/lib/migration/storage-inventory";
import {
  acquireMigrationWriterLock,
  CURRENT_PROFILE_SCHEMA_VERSION,
  deriveCanonicalScopeKey,
  migrateProfileStore,
  purgeConfirmedWorkspaceScope,
  queryScopedProfileData,
  releaseMigrationWriterLock,
  type ProfileStoreDocument,
} from "@/lib/migration/scope-migration";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 58 · Workspace isolation, retention inventory & transactional profile migration (FK58A–FK58C)", () => {
  test("FK58A: Old profiles A and B (same folder basename) migrate idempotently twice; purging A leaves B untouched", () => {
    const root = makeTmpDir("bitter-fk58a-");
    // Two distinct repos that share the exact same folder basename ("service")
    const wsA = path.join(root, "org-alpha", "service");
    const wsB = path.join(root, "org-beta", "service");
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    expect(deriveCanonicalScopeKey(wsA)).not.toBe(deriveCanonicalScopeKey(wsB));

    // Verify F–K storage inventory covers all required categories
    const kinds = new Set(FK_STORAGE_INVENTORY.map((s) => s.kind));
    expect(Array.from(kinds).sort()).toEqual([
      "artifact",
      "browser",
      "export",
      "graph_cache",
      "log",
      "markdown",
      "native",
      "sqlite",
    ]);

    const storeFile = path.join(root, "profile-store.json");
    const backupDir = path.join(root, "backups");
    const lockFile = path.join(root, "migration.lock");
    const auditLog = path.join(root, "logs", "audit.jsonl");

    const v1Doc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: { theme: "obsidian", residentOptIn: false },
      records: [
        { id: "a1", ownerId: "user-a", workspaceRoot: wsA, kind: "recall", content: "Alpha parser rule", createdAt: 1000 },
        { id: "a2", ownerId: "user-a", workspaceRoot: wsA, kind: "timeline", content: "Alpha deploy check", createdAt: 1100 },
        { id: "b1", ownerId: "user-b", workspaceRoot: wsB, kind: "recall", content: "Beta billing rule", createdAt: 1200 },
        { id: "b2", ownerId: "user-b", workspaceRoot: wsB, kind: "export", content: "Beta report", createdAt: 1300 },
      ],
      quarantined: [],
    };
    fs.writeFileSync(storeFile, JSON.stringify(v1Doc, null, 2), "utf8");

    // 1st migration: v1 -> v3
    const first = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "migrator-1",
      nowMs: 5000,
    });
    expect(first.ok).toBe(true);
    expect(first.status).toBe("migrated");
    expect(first.schemaVersion).toBe(CURRENT_PROFILE_SCHEMA_VERSION);
    expect(first.appliedSteps).toEqual(["v1_to_v2_canonical_scopes", "v2_to_v3_owner_quarantine"]);
    expect(first.recordCount).toBe(4);
    expect(first.backup?.recordCount).toBe(4);

    const afterFirst = fs.readFileSync(storeFile, "utf8");

    // 2nd migration: strictly idempotent
    const second = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "migrator-2",
      nowMs: 6000,
    });
    expect(second.ok).toBe(true);
    expect(second.status).toBe("already_current");
    expect(second.appliedSteps).toEqual([]);
    expect(fs.readFileSync(storeFile, "utf8")).toBe(afterFirst);

    const parsed = JSON.parse(afterFirst) as ProfileStoreDocument;
    expect(parsed.settings).toEqual({ theme: "obsidian", residentOptIn: false });

    // Confirmed purge of A stops jobs, invalidates index, revokes A grants, leaves B intact
    const grants = new PermissionGrantStore();
    const scopeA = deriveCanonicalScopeKey(wsA);
    const scopeB = deriveCanonicalScopeKey(wsB);
    grants.grant({ id: "ga", workspaceId: scopeA, ownerId: "user-a", capability: "terminal", scope: "*", duration: "session", impact: "test", source: "user", now: 5000 });
    grants.grant({ id: "gb", workspaceId: scopeB, ownerId: "user-b", capability: "terminal", scope: "*", duration: "session", impact: "test", source: "user", now: 5000 });

    const stoppedScopes: string[] = [];
    const invalidatedScopes: string[] = [];
    const purge = purgeConfirmedWorkspaceScope({
      storeFilePath: storeFile,
      ownerId: "user-a",
      workspaceRoot: wsA,
      confirmed: true,
      grantStore: grants,
      auditLogPath: auditLog,
      onStopJobs: (s) => stoppedScopes.push(s),
      onInvalidateIndex: (s) => invalidatedScopes.push(s),
      nowMs: 7000,
    });
    expect(purge.ok).toBe(true);
    expect(purge.removedCount).toBe(2);
    expect(purge.remainingCount).toBe(2);
    expect(purge.revokedGrantCount).toBe(1);
    expect(stoppedScopes).toEqual([scopeA]);
    expect(invalidatedScopes).toEqual([scopeA]);
    expect(purge.auditLogged).toBe(true);

    const afterPurge = JSON.parse(fs.readFileSync(storeFile, "utf8")) as ProfileStoreDocument;
    expect(queryScopedProfileData({ doc: afterPurge, ownerId: "user-a", workspaceRoot: wsA })).toHaveLength(0);
    expect(queryScopedProfileData({ doc: afterPurge, ownerId: "user-b", workspaceRoot: wsB })).toHaveLength(2);
    expect(
      grants.checkAndConsume({ workspaceId: scopeB, ownerId: "user-b", trustLevel: "trusted", capability: "terminal", scope: "tests", impact: "test", now: 7500 }).allowed
    ).toBe(true);
  });

  test("FK58B: Ownerless data, expired grants, non-inheriting child scopes, and cross-account profiles are quarantined/blocked", () => {
    const root = makeTmpDir("bitter-fk58b-");
    const wsA = path.join(root, "repo-a");
    const wsChild = path.join(root, "repo-a-worktree");
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsChild, { recursive: true });

    const storeFile = path.join(root, "profile-store.json");
    const v1Doc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: {},
      records: [
        { id: "orphan", ownerId: "", workspaceRoot: wsA, kind: "recall", content: "Ownerless secret", createdAt: 1000 },
        { id: "expired", ownerId: "acct-1", workspaceRoot: wsA, kind: "timeline", content: "Expired item", createdAt: 1000, expiresAt: 2000 },
        { id: "acct1-ok", ownerId: "acct-1", workspaceRoot: wsA, kind: "recall", content: "Acct1 valid", createdAt: 1000, expiresAt: 99_999 },
        { id: "acct2-other", ownerId: "acct-2", workspaceRoot: wsA, kind: "export", content: "Acct2 private export", createdAt: 1000 },
      ],
      quarantined: [],
    };
    fs.writeFileSync(storeFile, JSON.stringify(v1Doc, null, 2), "utf8");

    const migrated = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir: path.join(root, "backups"),
      lockFilePath: path.join(root, "migration.lock"),
      writerId: "w-fk58b",
      nowMs: 5000,
    });
    expect(migrated.ok).toBe(true);
    expect(migrated.quarantinedCount).toBe(2); // orphan + expired quarantined!
    expect(migrated.recordCount).toBe(2);

    const doc = JSON.parse(fs.readFileSync(storeFile, "utf8")) as ProfileStoreDocument;
    // Recall, timeline, export for acct-1 never leak orphan, expired, or acct-2 data
    expect(queryScopedProfileData({ doc, ownerId: "acct-1", workspaceRoot: wsA, kind: "recall", nowMs: 5000 }).map((r) => r.id)).toEqual(["acct1-ok"]);
    expect(queryScopedProfileData({ doc, ownerId: "acct-1", workspaceRoot: wsA, kind: "timeline", nowMs: 5000 })).toEqual([]);
    expect(queryScopedProfileData({ doc, ownerId: "acct-1", workspaceRoot: wsA, kind: "export", nowMs: 5000 })).toEqual([]);
    // Sibling worktree never inherits wsA records
    expect(queryScopedProfileData({ doc, ownerId: "acct-1", workspaceRoot: wsChild, nowMs: 5000 })).toEqual([]);

    // PermissionGrantStore blocks expired grants, cross-account grants, and child workspace inheritance
    const grants = new PermissionGrantStore();
    const scopeA = deriveCanonicalScopeKey(wsA);
    grants.grant({
      id: "g-exp",
      workspaceId: scopeA,
      ownerId: "acct-1",
      capability: "terminal",
      scope: "*",
      duration: "session",
      impact: "run",
      source: "user",
      now: 1000,
      expiresAt: 3000,
    });
    // Expired at t=5000 -> blocked
    expect(
      grants.checkAndConsume({ workspaceId: scopeA, ownerId: "acct-1", trustLevel: "trusted", capability: "terminal", scope: "tests", impact: "run", now: 5000 }).allowed
    ).toBe(false);
    // Cross-account at t=2000 -> blocked
    expect(
      grants.checkAndConsume({ workspaceId: scopeA, ownerId: "acct-2", trustLevel: "trusted", capability: "terminal", scope: "tests", impact: "run", now: 2000 }).allowed
    ).toBe(false);
    // Child / newly opened workspace at t=2000 -> never inherits parent grant!
    expect(
      grants.checkAndConsume({ workspaceId: scopeA, ownerId: "acct-1", trustLevel: "trusted", capability: "terminal", scope: "tests", impact: "run", now: 2000, isChildOrNewWorkspace: true }).allowed
    ).toBe(false);
  });

  test("FK58C: Mid-migration crash rolls back cleanly with readable backup, newer schema opens read-only, and second writer is blocked", () => {
    const root = makeTmpDir("bitter-fk58c-");
    const ws = path.join(root, "repo-c");
    fs.mkdirSync(ws, { recursive: true });
    const storeFile = path.join(root, "profile-store.json");
    const backupDir = path.join(root, "backups");
    const lockFile = path.join(root, "migration.lock");

    const v1Doc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: { compact: true },
      records: [
        { id: "c1", ownerId: "user-c", workspaceRoot: ws, kind: "recall", content: "Keep intact", createdAt: 1000 },
      ],
      quarantined: [],
    };
    const originalText = JSON.stringify(v1Doc, null, 2);
    fs.writeFileSync(storeFile, originalText, "utf8");

    // 1. Mid-migration crash rolls back cleanly and leaves a verified readable backup
    const crashed = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "w-crash",
      nowMs: 10_000,
      simulateCrashAtStep: "v2_to_v3_owner_quarantine",
    });
    expect(crashed.ok).toBe(false);
    expect(crashed.status).toBe("rolled_back");
    expect(crashed.backup).toBeDefined();
    expect(fs.existsSync(crashed.backup!.backupFile)).toBe(true);
    expect(JSON.parse(fs.readFileSync(crashed.backup!.backupFile, "utf8")).records).toHaveLength(1);
    expect(fs.readFileSync(storeFile, "utf8")).toBe(originalText);

    // 2. Second writer is blocked while lock is held
    const held = acquireMigrationWriterLock(lockFile, "app-instance-1");
    expect(held.acquired).toBe(true);
    const blocked = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "app-instance-2",
      nowMs: 11_000,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe("blocked_writer_lock");
    expect(blocked.readOnly).toBe(true);
    expect(releaseMigrationWriterLock(lockFile, "app-instance-1")).toBe(true);

    // 3. After lock release, resume migration succeeds cleanly
    const resumed = migrateProfileStore({
      storeFilePath: storeFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "app-instance-2",
      nowMs: 12_000,
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.status).toBe("migrated");
    expect(resumed.schemaVersion).toBe(CURRENT_PROFILE_SCHEMA_VERSION);

    // 4. Unsupported newer schema version enters read-only mode without destructive downgrade
    const futureFile = path.join(root, "future-store.json");
    const futureDoc: ProfileStoreDocument = {
      schemaVersion: CURRENT_PROFILE_SCHEMA_VERSION + 2,
      settings: { futureFlag: true },
      records: [],
      quarantined: [],
    };
    const futureRaw = JSON.stringify(futureDoc, null, 2);
    fs.writeFileSync(futureFile, futureRaw, "utf8");

    const ro = migrateProfileStore({
      storeFilePath: futureFile,
      backupDir,
      lockFilePath: lockFile,
      writerId: "older-binary",
      nowMs: 13_000,
    });
    expect(ro.ok).toBe(true);
    expect(ro.status).toBe("read_only_newer_schema");
    expect(ro.readOnly).toBe(true);
    expect(ro.restoreInstructions).toContain("read-only");
    expect(fs.readFileSync(futureFile, "utf8")).toBe(futureRaw);
  });
});
