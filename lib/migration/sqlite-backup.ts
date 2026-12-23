import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

export type ActualStoreId =
  | "workforce_sqlite"
  | "engineering_sqlite"
  | "memory_sqlite"
  | "legacy_profile_json";

export interface ActualStorageTableEntry {
  storeId: ActualStoreId;
  relativePath: string;
  format: "sqlite" | "json_optional";
  ownerScoped: boolean;
  workspaceScoped: boolean;
  supportedSchemaVersion: number;
  firstOpenedBy: string;
  writers: string[];
  migrationStrategy: string;
  backupMethod: string;
}

export const ACTUAL_STORAGE_TABLE: readonly ActualStorageTableEntry[] = [
  {
    storeId: "workforce_sqlite",
    relativePath: "workforce/workforce.db",
    format: "sqlite",
    ownerScoped: true,
    workspaceScoped: true,
    supportedSchemaVersion: 2,
    firstOpenedBy: "openWorkforceDb (lib/workforce/agent-profiles.ts)",
    writers: [
      "lib/workforce/agent-profiles.ts",
      "lib/workforce/resident-worker.ts",
      "lib/workflow/decision-timeline-store.ts",
      "lib/metrics/usage-ledger-store.ts",
    ],
    migrationStrategy:
      "Additive schema version via PRAGMA user_version; quarantine ownerless profiles/memories without dropping opt-out settings.",
    backupMethod: "PRAGMA wal_checkpoint(TRUNCATE), close handle, byte copy, SHA-256 + PRAGMA quick_check.",
  },
  {
    storeId: "engineering_sqlite",
    relativePath: "engineering/agent-hub.db",
    format: "sqlite",
    ownerScoped: true,
    workspaceScoped: true,
    supportedSchemaVersion: 2,
    firstOpenedBy: "openEngineeringDb (lib/engineering/db.ts)",
    writers: [
      "lib/engineering/db.ts",
      "lib/workflow/interactive-board.ts",
      "lib/workflow/evidence-store.ts",
    ],
    migrationStrategy:
      "Additive columns and PRAGMA user_version upgrade; preserve workflow runs, evidence, and quarantine ownerless entries.",
    backupMethod: "PRAGMA wal_checkpoint(TRUNCATE), close handle, byte copy, SHA-256 + PRAGMA quick_check.",
  },
  {
    storeId: "memory_sqlite",
    relativePath: "memory/index.db",
    format: "sqlite",
    ownerScoped: false,
    workspaceScoped: true,
    supportedSchemaVersion: 2,
    firstOpenedBy: "openMemoryIndexDb (lib/memory/db.ts)",
    writers: [
      "lib/memory/db.ts",
      "lib/memory/episodic.ts",
      "lib/memory/legacy-migration.ts",
    ],
    migrationStrategy:
      "Additive schema version via PRAGMA user_version; preserve lessons, deletion tombstones, and quarantine blank-scope rows.",
    backupMethod: "PRAGMA wal_checkpoint(TRUNCATE), close handle, byte copy, SHA-256 + PRAGMA quick_check.",
  },
  {
    storeId: "legacy_profile_json",
    relativePath: "profile-store.json",
    format: "json_optional",
    ownerScoped: true,
    workspaceScoped: true,
    supportedSchemaVersion: 3,
    firstOpenedBy: "migrateProfileStore (lib/migration/scope-migration.ts, only when file exists)",
    writers: ["lib/migration/scope-migration.ts"],
    migrationStrategy:
      "Only run JSON migration when profile-store.json exists and is valid JSON; never read SQLite as JSON or synthesize files.",
    backupMethod: "Verified UTF-8 JSON copy + SHA-256 manifest before atomic rename.",
  },
];

export interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => SqliteDatabaseLike;
}

export interface SqliteBackupManifest {
  backupId: string;
  storeId: ActualStoreId;
  relativePath: string;
  createdAt: number;
  sourceFile: string;
  backupFile: string;
  sha256: string;
  bytes: number;
  schemaVersion: number;
  integrityCheck: "ok";
}

export interface RestoreVerificationResult {
  ok: boolean;
  targetDataDir: string;
  restoredStores: Array<{
    storeId: ActualStoreId;
    restoredPath: string;
    sha256: string;
    integrityCheck: "ok" | "json_ok";
  }>;
  failedStores: Array<{
    storeId: ActualStoreId;
    reason: string;
  }>;
}

let cachedSqliteMod: SqliteModuleLike | null | undefined;

export function loadNodeSqliteBuiltin(): SqliteModuleLike | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
      .getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedSqliteMod = mod;
        return mod;
      }
    }
  } catch {
    // Try createRequire fallback below
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req(["node", "sqlite"].join(":")) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqliteMod = mod;
      return mod;
    }
  } catch {
    // Unavailable
  }
  cachedSqliteMod = null;
  return null;
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function isSqliteFileHeader(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    return bytesRead >= 15 && buf.subarray(0, 15).toString("ascii") === "SQLite format 3";
  } finally {
    fs.closeSync(fd);
  }
}

export function readSqliteUserVersion(db: SqliteDatabaseLike): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
  const parsed = Number(row?.user_version ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function createVerifiedSqliteBackup(params: {
  storeId: ActualStoreId;
  relativePath: string;
  dbPath: string;
  backupDir: string;
  nowMs?: number;
}): SqliteBackupManifest {
  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) {
    throw new Error("node:sqlite unavailable for WAL-safe backup");
  }
  if (!fs.existsSync(params.dbPath)) {
    throw new Error(`SQLite store missing: ${params.dbPath}`);
  }
  if (!isSqliteFileHeader(params.dbPath)) {
    throw new Error(`File is not a valid SQLite database: ${params.relativePath}`);
  }

  // Flush WAL frames into the main DB file and release the handle before byte copy
  let schemaVersion = 0;
  const sourceDb = new sqlite.DatabaseSync(params.dbPath);
  try {
    sourceDb.exec("PRAGMA busy_timeout = 3000;");
    sourceDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    schemaVersion = readSqliteUserVersion(sourceDb);
  } finally {
    sourceDb.close();
  }

  const now = params.nowMs ?? Date.now();
  const sourceBytes = fs.readFileSync(params.dbPath);
  const sha256 = sha256Buffer(sourceBytes);
  const backupId = `bkp_${params.storeId}_${now}_${sha256.slice(0, 8)}`;

  fs.mkdirSync(params.backupDir, { recursive: true });
  const backupFile = path.join(params.backupDir, `${backupId}.db`);
  fs.writeFileSync(backupFile, sourceBytes);

  // Immediately verify byte readability, checksum, and SQLite quick_check on backup file
  const copiedBytes = fs.readFileSync(backupFile);
  if (sha256Buffer(copiedBytes) !== sha256) {
    throw new Error(`Backup checksum mismatch for ${params.storeId}`);
  }

  const verifyDb = new sqlite.DatabaseSync(backupFile);
  try {
    const checkRow = verifyDb.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const resultVal = checkRow ? String(Object.values(checkRow)[0] ?? "") : "";
    if (resultVal.toLowerCase() !== "ok") {
      throw new Error(`Backup SQLite quick_check failed for ${params.storeId}: ${resultVal || "unknown"}`);
    }
  } finally {
    verifyDb.close();
  }

  const manifest: SqliteBackupManifest = {
    backupId,
    storeId: params.storeId,
    relativePath: params.relativePath,
    createdAt: now,
    sourceFile: params.dbPath,
    backupFile,
    sha256,
    bytes: copiedBytes.byteLength,
    schemaVersion,
    integrityCheck: "ok",
  };
  fs.writeFileSync(
    path.join(params.backupDir, `${backupId}.manifest.json`),
    JSON.stringify(manifest, null, 2),
    "utf8"
  );
  return manifest;
}

/**
 * Restores verified SQLite (or JSON) backups into a separate target directory copy
 * and re-validates SHA-256 + SQLite integrity_check without mutating the source profile.
 */
export function restoreVerifiedBackupsToSeparateDir(params: {
  manifests: SqliteBackupManifest[];
  targetDataDir: string;
}): RestoreVerificationResult {
  const sqlite = loadNodeSqliteBuiltin();
  const resolvedTarget = path.resolve(params.targetDataDir);
  const restoredStores: RestoreVerificationResult["restoredStores"] = [];
  const failedStores: RestoreVerificationResult["failedStores"] = [];

  for (const manifest of params.manifests) {
    try {
      if (!fs.existsSync(manifest.backupFile)) {
        failedStores.push({ storeId: manifest.storeId, reason: "backup_file_missing" });
        continue;
      }
      const backupBytes = fs.readFileSync(manifest.backupFile);
      const actualSha = sha256Buffer(backupBytes);
      if (actualSha !== manifest.sha256) {
        failedStores.push({ storeId: manifest.storeId, reason: "backup_sha256_mismatch" });
        continue;
      }

      const destPath = path.resolve(resolvedTarget, manifest.relativePath);
      if (destPath === path.resolve(manifest.sourceFile)) {
        failedStores.push({ storeId: manifest.storeId, reason: "refused_in_place_restore_onto_source" });
        continue;
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, backupBytes);

      const verifyBytes = fs.readFileSync(destPath);
      if (sha256Buffer(verifyBytes) !== manifest.sha256) {
        failedStores.push({ storeId: manifest.storeId, reason: "restored_sha256_mismatch" });
        continue;
      }

      if (manifest.storeId === "legacy_profile_json") {
        JSON.parse(verifyBytes.toString("utf8"));
        restoredStores.push({
          storeId: manifest.storeId,
          restoredPath: destPath,
          sha256: actualSha,
          integrityCheck: "json_ok",
        });
        continue;
      }

      if (!sqlite) {
        failedStores.push({ storeId: manifest.storeId, reason: "sqlite_unavailable" });
        continue;
      }
      const db = new sqlite.DatabaseSync(destPath);
      try {
        const row = db.prepare("PRAGMA integrity_check").get() as Record<string, unknown> | undefined;
        const val = row ? String(Object.values(row)[0] ?? "") : "";
        if (val.toLowerCase() !== "ok") {
          failedStores.push({ storeId: manifest.storeId, reason: `integrity_check_failed:${val}` });
          continue;
        }
      } finally {
        db.close();
      }

      restoredStores.push({
        storeId: manifest.storeId,
        restoredPath: destPath,
        sha256: actualSha,
        integrityCheck: "ok",
      });
    } catch (err) {
      failedStores.push({
        storeId: manifest.storeId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: failedStores.length === 0 && restoredStores.length === params.manifests.length,
    targetDataDir: resolvedTarget,
    restoredStores,
    failedStores,
  };
}
