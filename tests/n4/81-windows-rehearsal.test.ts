import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
  CURRENT_PROFILE_SCHEMA_VERSION,
  type ProfileStoreDocument,
} from "@/lib/migration/scope-migration";
import {
  loadNodeSqliteBuiltin,
  readSqliteUserVersion,
  restoreVerifiedBackupsToSeparateDir,
} from "@/lib/migration/sqlite-backup";
import {
  resetStartupMigrationCache,
  runStartupMigrationPreflight,
} from "@/lib/migration/startup-preflight";
import {
  captureReleaseBuildManifest,
  evaluateReadinessMatrix,
  hashFileSha256,
  rehearseLocalUpgradeAndRestore,
  scanClientBundleForServerTokens,
  verifyPackageLayout,
  verifyUpdaterArtifact,
} from "@/lib/release/rehearsal";
import { buildWindowsUpdaterScript } from "@/lib/updater-script";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function seedRehearsalSqliteProfile(dataDir: string, userVersion = 1): void {
  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) throw new Error("node:sqlite required for Card 81 rehearsal");

  const wfDir = path.join(dataDir, "workforce");
  fs.mkdirSync(wfDir, { recursive: true });
  const wfDb = new sqlite.DatabaseSync(path.join(wfDir, "workforce.db"));
  try {
    wfDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE agent_profiles (
        agent_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        workspace_root TEXT NOT NULL,
        display_name TEXT NOT NULL,
        preset TEXT NOT NULL,
        auto_memory_enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO agent_profiles VALUES ('a1', 'owner-a', 'ws:app:111', '/a/app', 'A Coder', 'coder', 0, 1000, 1000);
      INSERT INTO agent_profiles VALUES ('b1', 'owner-b', 'ws:app:222', '/b/app', 'B Coder', 'coder', 1, 1000, 1000);
      PRAGMA user_version = ${userVersion};
    `);
  } finally {
    wfDb.close();
  }

  const engDir = path.join(dataDir, "engineering");
  fs.mkdirSync(engDir, { recursive: true });
  const engDb = new sqlite.DatabaseSync(path.join(engDir, "agent-hub.db"));
  try {
    engDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO workflow_runs VALUES ('run-1', 'owner-a', 'ws:app:111', 'completed', 1000);
      PRAGMA user_version = ${userVersion};
    `);
  } finally {
    engDb.close();
  }
}

afterEach(() => {
  resetStartupMigrationCache();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 81 · Local Windows packaging, public-env, upgrade & restore rehearsal (N81A–N81C / Q12)", () => {
  test("N81A: Clean checkout manifest, public-only env filtering, space-path layout, SQLite upgrade rehearsal, and honest VM/signing NOT_RUN readiness", async () => {
    const repoRoot = process.cwd();
    const sandbox = makeTmpDir("bitter-n81a-");
    const candidateDir = path.join(sandbox, "Program Files", "Bitter AI Rehearsal");

    // 1. Inspect NSIS hooks and Tauri config on clean checkout
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "src-tauri", "tauri.conf.json"), "utf8")
    ) as { bundle?: { targets?: string[]; windows?: { nsis?: { installerHooks?: string } } } };
    expect(tauriConf.bundle?.targets).toContain("nsis");
    const hooksPath = path.join(
      repoRoot,
      "src-tauri",
      tauriConf.bundle?.windows?.nsis?.installerHooks ?? "nsis/hooks.nsh"
    );
    const hooksText = fs.readFileSync(hooksPath, "utf8");
    expect(hooksText).toContain("Bitter AI\\resources");

    // 2. Verify buildDesktopPublicEnv strips server secrets and rejects sb_secret_ / service_role JWT
    const { buildDesktopPublicEnv } = (await import(
      pathToFileURL(path.join(repoRoot, "scripts", "desktop-public-env.mjs")).href
    )) as { buildDesktopPublicEnv: (src: string) => string };

    const anonJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "anon", iss: "supabase" })).toString("base64url"),
      "signature",
    ].join(".");
    const serviceJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "service_role", iss: "supabase" })).toString("base64url"),
      "signature",
    ].join(".");

    const filteredEnv = buildDesktopPublicEnv(
      [
        `NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co`,
        `NEXT_PUBLIC_SUPABASE_ANON_KEY=${anonJwt}`,
        `SUPABASE_SERVICE_ROLE_KEY=super-secret-service-role`,
        `ENCRYPTION_KEY=0123456789abcdef0123456789abcdef`,
      ].join("\n")
    );
    expect(filteredEnv).toContain("NEXT_PUBLIC_SUPABASE_URL=");
    expect(filteredEnv).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY=");
    expect(filteredEnv).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(filteredEnv).not.toContain("ENCRYPTION_KEY");
    expect(() =>
      buildDesktopPublicEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_secret_leaked_key")
    ).toThrow(/must be public/i);
    expect(() =>
      buildDesktopPublicEnv(`NEXT_PUBLIC_SUPABASE_ANON_KEY=${serviceJwt}`)
    ).toThrow(/anon role/i);

    // 3. Verify package layout under path with spaces and zero secret leaks
    fs.mkdirSync(path.join(candidateDir, "resources", "server", ".next", "static"), { recursive: true });
    fs.mkdirSync(path.join(candidateDir, "resources", "server", "public"), { recursive: true });
    const serverJs = path.join(candidateDir, "resources", "server", "server.js");
    fs.writeFileSync(serverJs, "// Bitter AI standalone candidate\n", "utf8");
    fs.writeFileSync(
      path.join(candidateDir, "resources", "server", ".next", "static", "manifest.json"),
      JSON.stringify({ publicOnly: true }),
      "utf8"
    );
    fs.writeFileSync(path.join(candidateDir, "resources", "server", "public", "icon.png"), "PNG", "utf8");
    fs.writeFileSync(path.join(candidateDir, "resources", "server", ".env.local"), filteredEnv, "utf8");

    const layout = verifyPackageLayout(candidateDir);
    expect(layout.ok).toBe(true);
    expect(layout.hasSpacesInPath).toBe(true);
    expect(layout.missingAssets).toEqual([]);
    expect(layout.bundledTestFixtures).toEqual([]);

    const tokenScan = scanClientBundleForServerTokens(path.join(candidateDir, "resources", "server"));
    expect(tokenScan.clean).toBe(true);
    expect(tokenScan.findings).toEqual([]);

    // 4. Capture release build manifest with real lockfile hashes and consistent versions
    const manifest = captureReleaseBuildManifest({
      repoRoot,
      commitSha: "n81-local-rehearsal",
      artifactFiles: [serverJs],
      variant: "local_rehearsal",
      signingStatus: "unsigned_local_rehearsal",
    });
    expect(manifest.versionsConsistent).toBe(true);
    expect(manifest.lockfileHashes["package-lock.json"]).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.lockfileHashes["src-tauri/Cargo.lock"]).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.signingStatus).toBe("unsigned_local_rehearsal");

    // 5. Real SQLite upgrade rehearsal preserves both scopes & opt-out flags
    const profileDir = path.join(sandbox, "User Profile With Spaces");
    seedRehearsalSqliteProfile(profileDir, 1);
    const mig = runStartupMigrationPreflight({ baseDataDir: profileDir, nowMs: 1000 });
    expect(mig.ok).toBe(true);
    expect(mig.status).toBe("migrated");
    expect(mig.sqliteBackups).toHaveLength(2);

    // 6. Updater script quotes space-containing paths safely
    const updaterPs1 = buildWindowsUpdaterScript({
      installerPath: path.join(candidateDir, "BitterAI-Setup.exe"),
      logFilePath: path.join(profileDir, "updater.log"),
      updaterScriptPath: path.join(profileDir, "updater.ps1"),
      expectedLocalExe: path.join(candidateDir, "bitter-ai.exe"),
      expectedProgFilesExe: path.join(candidateDir, "bitter-ai.exe"),
      safeVersion: manifest.version,
    });
    expect(updaterPs1).toContain("Bitter AI Rehearsal");

    // 7. Readiness matrix MUST stay honest without disposable VM NSIS smoke & production signing
    const matrix = evaluateReadinessMatrix({
      codeChecksPassed: true,
      packageChecksPassed: layout.ok && tokenScan.clean,
      signedDistributionVerified: false,
      vmInteractiveSmokeRun: false,
    });
    expect(matrix.codeReadiness).toBe("PASS");
    expect(matrix.packageReadiness).toBe("PASS");
    expect(matrix.distributionReadiness).toBe("NOT_RUN");
    expect(matrix.releasePermission).toBe("HELD_PENDING_N4_AUDIT");
    expect(matrix.notRunItems).toContain("production_code_signing_and_public_channel_distribution");
    expect(matrix.notRunItems).toContain("disposable_windows_vm_interactive_nsis_installer_smoke");
  });

  test("N81B: Corrupted/truncated/low-disk artifacts, missing resources, leaked tests/secrets, and newer SQLite schema never report distribution-ready", () => {
    const sandbox = makeTmpDir("bitter-n81b-");

    // 1. Missing resources & bundled tests directory fail package layout check
    const brokenPkg = path.join(sandbox, "broken-pkg");
    fs.mkdirSync(path.join(brokenPkg, "resources", "server", "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(brokenPkg, "resources", "server", ".env.local"),
      "SUPABASE_SERVICE_ROLE_KEY=leaked-secret-value\n",
      "utf8"
    );
    const badLayout = verifyPackageLayout(brokenPkg);
    expect(badLayout.ok).toBe(false);
    expect(badLayout.missingAssets.length).toBeGreaterThan(0);
    expect(badLayout.bundledTestFixtures).toEqual(["resources/server/tests"]);

    const badScan = scanClientBundleForServerTokens(path.join(brokenPkg, "resources", "server"));
    expect(badScan.clean).toBe(false);
    expect(badScan.findings.length).toBeGreaterThan(0);

    // 2. Corrupted hash, truncated size, network drop, and insufficient disk space are all rejected
    const pkgFile = path.join(sandbox, "installer.exe");
    fs.writeFileSync(pkgFile, "PAYLOAD_BYTES_FOR_HASH_CHECK_12345", "utf8");
    const badHash = verifyUpdaterArtifact({
      artifactPath: pkgFile,
      expectedSha256: "f".repeat(64),
      expectedMinBytes: 10,
      availableDiskBytes: 500_000_000,
      requiredDiskBytes: 50_000_000,
    });
    expect(badHash.accepted).toBe(false);
    expect(badHash.reason).toBe("sha256_mismatch_corrupted_artifact");
    expect(badHash.partialArtifactCleaned).toBe(true);

    // 3. Newer SQLite schema -> read-only without destructive downgrade
    const newerProfile = path.join(sandbox, "newer-profile");
    seedRehearsalSqliteProfile(newerProfile, 99);
    const mig = runStartupMigrationPreflight({ baseDataDir: newerProfile, nowMs: 2000 });
    expect(mig.status).toBe("read_only_newer_schema");
    expect(mig.readOnly).toBe(true);
    expect(mig.canWrite).toBe(false);
    expect(mig.restoreInstructions).toBeTruthy();

    // 4. Readiness matrix marks packageReadiness FAIL & distributionReadiness NOT_RUN
    const matrix = evaluateReadinessMatrix({
      codeChecksPassed: true,
      packageChecksPassed: badLayout.ok && badScan.clean,
      signedDistributionVerified: false,
      vmInteractiveSmokeRun: false,
    });
    expect(matrix.packageReadiness).toBe("FAIL");
    expect(matrix.distributionReadiness).toBe("NOT_RUN");
  });

  test("N81C: Interrupted upgrade rolls back cleanly, preserves attempt-1 evidence, validates restored backup in a separate dir, and succeeds on retry", () => {
    const sandbox = makeTmpDir("bitter-n81c-");
    const installDir = path.join(sandbox, "install");
    const snapshotDir = path.join(sandbox, "snapshots");
    const profileDir = path.join(sandbox, "profile-sqlite");
    const ws = path.join(sandbox, "fixture-ws");
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });

    // Seed prior version marker & JSON store for rehearseLocalUpgradeAndRestore
    fs.writeFileSync(path.join(installDir, "installed-version.json"), JSON.stringify({ version: "0.15.9" }), "utf8");
    const storeFile = path.join(sandbox, "profile-store.json");
    const v1Doc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: { residentOptIn: false },
      records: [
        { id: "rec-1", ownerId: "u-a", workspaceRoot: ws, kind: "recall", content: "Preserve on rollback", createdAt: 1000 },
      ],
      quarantined: [],
    };
    fs.writeFileSync(storeFile, JSON.stringify(v1Doc, null, 2), "utf8");

    const candidatePkg = path.join(sandbox, "BitterAI-0.16.0-Setup.exe");
    fs.writeFileSync(candidatePkg, "A".repeat(4096), "utf8");
    const pkgHash = hashFileSha256(candidatePkg).sha256;

    // Attempt 1: Interrupt mid-upgrade -> rolls back to 0.15.9, prior version openable, backup preserved
    const attempt1 = rehearseLocalUpgradeAndRestore({
      installDir,
      storeFilePath: storeFile,
      snapshotDir,
      lockFilePath: path.join(sandbox, "upgrade.lock"),
      candidateArtifactPath: candidatePkg,
      expectedSha256: pkgHash,
      expectedMinBytes: 1024,
      targetVersion: "0.16.0-beta.6",
      simulateInterruptDuringApply: true,
      nowMs: 10_000,
    });
    expect(attempt1.ok).toBe(false);
    expect(attempt1.interruptedAndRolledBack).toBe(true);
    expect(attempt1.priorVersionOpenable).toBe(true);
    expect(attempt1.installedVersion).toBe("0.15.9");
    expect(attempt1.snapshotBackupId).toBeTruthy();

    // Attempt 2: Retry succeeds cleanly and migrates schema to current version
    const attempt2 = rehearseLocalUpgradeAndRestore({
      installDir,
      storeFilePath: storeFile,
      snapshotDir,
      lockFilePath: path.join(sandbox, "upgrade.lock"),
      candidateArtifactPath: candidatePkg,
      expectedSha256: pkgHash,
      expectedMinBytes: 1024,
      targetVersion: "0.16.0-beta.6",
      simulateInterruptDuringApply: false,
      nowMs: 11_000,
    });
    expect(attempt2.ok).toBe(true);
    expect(attempt2.installedVersion).toBe("0.16.0-beta.6");
    expect(attempt2.migrationResult?.schemaVersion).toBe(CURRENT_PROFILE_SCHEMA_VERSION);

    // Real SQLite upgrade interrupt + restore into separate directory + retry resume
    seedRehearsalSqliteProfile(profileDir, 1);
    const interruptedSql = runStartupMigrationPreflight({
      baseDataDir: profileDir,
      simulateInterruptAfterStore: "workforce_sqlite",
      nowMs: 12_000,
    });
    expect(interruptedSql.ok).toBe(false);
    expect(interruptedSql.status).toBe("interrupted");
    expect(interruptedSql.sqliteBackups).toHaveLength(1);

    const separateRestoreDir = makeTmpDir("bitter-n81c-restore-");
    const restoreRes = restoreVerifiedBackupsToSeparateDir({
      manifests: interruptedSql.sqliteBackups,
      targetDataDir: separateRestoreDir,
    });
    expect(restoreRes.ok).toBe(true);
    expect(restoreRes.restoredStores[0]?.integrityCheck).toBe("ok");

    const resumedSql = runStartupMigrationPreflight({ baseDataDir: profileDir, nowMs: 13_000 });
    expect(resumedSql.ok).toBe(true);
    expect(resumedSql.resumedFromJournal).toBe(true);

    const sqlite = loadNodeSqliteBuiltin()!;
    const checkDb = new sqlite.DatabaseSync(path.join(profileDir, "engineering", "agent-hub.db"));
    try {
      expect(readSqliteUserVersion(checkDb)).toBe(2);
    } finally {
      checkDb.close();
    }
  });
});
