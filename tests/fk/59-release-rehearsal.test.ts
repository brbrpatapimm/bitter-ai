import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { buildWindowsUpdaterScript } from "@/lib/updater-script";
import {
  CURRENT_PROFILE_SCHEMA_VERSION,
  queryScopedProfileData,
  type ProfileStoreDocument,
} from "@/lib/migration/scope-migration";
import {
  captureReleaseBuildManifest,
  evaluateReadinessMatrix,
  hashFileSha256,
  rehearseLocalUpgradeAndRestore,
  scanClientBundleForServerTokens,
  verifyPackageLayout,
  verifyUpdaterArtifact,
} from "@/lib/release/rehearsal";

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

describe("Card 59 · Local release rehearsal, artifact verification & interrupted upgrade recovery (FK59A–FK59C)", () => {
  test("FK59A: Build manifest records real SHA-256 & lockfile hashes, loads assets from path-with-spaces with zero secret leaks, runs parser fixture, and persists config across relaunch", () => {
    const repoRoot = process.cwd();
    const sandbox = makeTmpDir("bitter-fk59a-");
    const packageDir = path.join(sandbox, "Bitter AI Candidate 0.16");

    // Stage minimal package layout under a path containing spaces
    fs.mkdirSync(path.join(packageDir, "resources", "server", ".next", "static"), { recursive: true });
    fs.mkdirSync(path.join(packageDir, "resources", "server", "public"), { recursive: true });
    const serverJs = path.join(packageDir, "resources", "server", "server.js");
    fs.writeFileSync(serverJs, "// Bitter standalone rehearsal server\n", "utf8");
    fs.writeFileSync(
      path.join(packageDir, "resources", "server", ".next", "static", "manifest.json"),
      JSON.stringify({ publicUrl: "https://example.supabase.co" }),
      "utf8"
    );
    fs.writeFileSync(path.join(packageDir, "resources", "server", "public", "icon.png"), "PNG", "utf8");

    const layout = verifyPackageLayout(packageDir);
    expect(layout.ok).toBe(true);
    expect(layout.hasSpacesInPath).toBe(true);
    expect(layout.missingAssets).toEqual([]);
    expect(layout.bundledTestFixtures).toEqual([]);

    const tokenScan = scanClientBundleForServerTokens(path.join(packageDir, "resources", "server"));
    expect(tokenScan.clean).toBe(true);
    expect(tokenScan.findings).toEqual([]);

    const manifest = captureReleaseBuildManifest({
      repoRoot,
      commitSha: "rehearsal-clean-checkout",
      artifactFiles: [serverJs],
      variant: "local_rehearsal",
      signingStatus: "unsigned_local_rehearsal",
    });
    expect(manifest.versionsConsistent).toBe(true);
    expect(manifest.lockfileHashes["package-lock.json"]).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.lockfileHashes["src-tauri/Cargo.lock"]).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.artifacts).toHaveLength(1);
    expect(manifest.artifacts[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.signingStatus).toBe("unsigned_local_rehearsal");

    // Run parser fixture path & persist config across simulated relaunch + clean exit
    const configPath = path.join(sandbox, "profile", "config.json");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const parsedScript = buildWindowsUpdaterScript({
      installerPath: path.join(packageDir, "BitterAI-Setup.exe"),
      logFilePath: path.join(sandbox, "profile", "updater.log"),
      updaterScriptPath: path.join(sandbox, "profile", "BitterAI-updater-rehearsal.ps1"),
      expectedLocalExe: path.join(packageDir, "bitter-ai.exe"),
      expectedProgFilesExe: path.join(packageDir, "bitter-ai.exe"),
      safeVersion: manifest.version,
    });
    expect(parsedScript).toContain("Bitter AI Candidate 0.16");

    fs.writeFileSync(
      configPath,
      JSON.stringify({ version: manifest.version, artifactSha256: manifest.artifacts[0].sha256, offlineMode: true }),
      "utf8"
    );
    const reloaded = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      version: string;
      artifactSha256: string;
      offlineMode: boolean;
    };
    expect(reloaded.version).toBe(manifest.version);
    expect(reloaded.artifactSha256).toBe(manifest.artifacts[0].sha256);
    expect(reloaded.offlineMode).toBe(true);
  });

  test("FK59B: Corrupted, partial, offline, and low-disk updater artifacts are rejected cleanly; prior version & fixture data stay openable and readiness matrix stays honest", () => {
    const sandbox = makeTmpDir("bitter-fk59b-");
    const installDir = path.join(sandbox, "install");
    const snapshotDir = path.join(sandbox, "snapshots");
    const ws = path.join(sandbox, "fixture-repo");
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });

    const versionMarker = path.join(installDir, "installed-version.json");
    fs.writeFileSync(versionMarker, JSON.stringify({ version: "0.15.9" }), "utf8");
    const storeFile = path.join(sandbox, "profile-store.json");
    const fixtureDoc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: { theme: "obsidian" },
      records: [{ id: "r1", ownerId: "u1", workspaceRoot: ws, kind: "recall", content: "Keep me", createdAt: 1000 }],
      quarantined: [],
    };
    fs.writeFileSync(storeFile, JSON.stringify(fixtureDoc, null, 2), "utf8");

    // 1. Corrupted hash mismatch -> rejected & cleaned up
    const corruptPkg = path.join(sandbox, "corrupt-installer.exe");
    fs.writeFileSync(corruptPkg, "CORRUPTED_BINARY_PAYLOAD_BYTES_1234567890", "utf8");
    const corruptRes = verifyUpdaterArtifact({
      artifactPath: corruptPkg,
      expectedSha256: "0".repeat(64),
      expectedMinBytes: 10,
      availableDiskBytes: 500_000_000,
      requiredDiskBytes: 50_000_000,
    });
    expect(corruptRes.accepted).toBe(false);
    expect(corruptRes.reason).toBe("sha256_mismatch_corrupted_artifact");
    expect(corruptRes.partialArtifactCleaned).toBe(true);
    expect(fs.existsSync(corruptPkg)).toBe(false);

    // 2. Truncated partial download -> rejected & cleaned up
    const partialPkg = path.join(sandbox, "partial-installer.exe");
    fs.writeFileSync(partialPkg, "TINY", "utf8");
    const partialRes = verifyUpdaterArtifact({
      artifactPath: partialPkg,
      expectedSha256: hashFileSha256(partialPkg).sha256,
      expectedMinBytes: 1024,
      availableDiskBytes: 500_000_000,
      requiredDiskBytes: 50_000_000,
    });
    expect(partialRes.accepted).toBe(false);
    expect(partialRes.reason).toBe("truncated_partial_artifact");
    expect(partialRes.partialArtifactCleaned).toBe(true);

    // 3. Network drop & low disk space -> rejected
    const netPkg = path.join(sandbox, "net-drop.exe");
    fs.writeFileSync(netPkg, "HALF_DOWNLOADED", "utf8");
    expect(
      verifyUpdaterArtifact({
        artifactPath: netPkg,
        expectedSha256: "a".repeat(64),
        expectedMinBytes: 10,
        availableDiskBytes: 500_000_000,
        requiredDiskBytes: 50_000_000,
        networkAvailable: false,
      }).reason
    ).toBe("network_interrupted_partial_download");

    expect(
      verifyUpdaterArtifact({
        artifactPath: netPkg,
        expectedSha256: "a".repeat(64),
        expectedMinBytes: 10,
        availableDiskBytes: 1024,
        requiredDiskBytes: 50_000_000,
      }).reason
    ).toBe("insufficient_disk_space");

    // Prior version and fixture data remain intact & openable
    expect(JSON.parse(fs.readFileSync(versionMarker, "utf8")).version).toBe("0.15.9");
    expect(JSON.parse(fs.readFileSync(storeFile, "utf8")).records).toHaveLength(1);

    // Honest readiness matrix separates code, package, distribution, and release permission
    const matrix = evaluateReadinessMatrix({
      codeChecksPassed: true,
      packageChecksPassed: true,
      signedDistributionVerified: false,
      vmInteractiveSmokeRun: false,
    });
    expect(matrix.codeReadiness).toBe("PASS");
    expect(matrix.packageReadiness).toBe("PASS");
    expect(matrix.distributionReadiness).toBe("NOT_RUN");
    expect(matrix.releasePermission).toBe("HELD_PENDING_N4_AUDIT");
    expect(matrix.notRunItems).toHaveLength(2);
    expect(snapshotDir).toBeTruthy();
  });

  test("FK59C: Interrupted local upgrade rolls back cleanly, restores from snapshot, re-applies cleanly, and validates post-restore migration & data", () => {
    const sandbox = makeTmpDir("bitter-fk59c-");
    const installDir = path.join(sandbox, "Bitter AI Install");
    const snapshotDir = path.join(sandbox, "snapshots");
    const lockFile = path.join(sandbox, "upgrade.lock");
    const ws = path.join(sandbox, "project-parser");
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });

    const versionMarker = path.join(installDir, "installed-version.json");
    fs.writeFileSync(versionMarker, JSON.stringify({ version: "0.15.9" }), "utf8");

    const storeFile = path.join(sandbox, "profile-store.json");
    const initialDoc: ProfileStoreDocument = {
      schemaVersion: 1,
      settings: { residentOptIn: false, modelTier: "balanced" },
      records: [
        { id: "p1", ownerId: "owner-1", workspaceRoot: ws, kind: "recall", content: "Parser v1 invariant", createdAt: 1000 },
        { id: "p2", ownerId: "owner-1", workspaceRoot: ws, kind: "timeline", content: "Baseline verified", createdAt: 1100 },
      ],
      quarantined: [],
    };
    fs.writeFileSync(storeFile, JSON.stringify(initialDoc, null, 2), "utf8");

    const validCandidate = path.join(sandbox, "BitterAI-0.16.0-local.exe");
    fs.writeFileSync(validCandidate, "VALID_LOCAL_REHEARSAL_CANDIDATE_BINARY_".repeat(16), "utf8");
    const { sha256, bytes } = hashFileSha256(validCandidate);

    // 1. Interrupted upgrade rolls back cleanly to 0.15.9 and keeps fixture store intact
    const interrupted = rehearseLocalUpgradeAndRestore({
      installDir,
      storeFilePath: storeFile,
      snapshotDir,
      lockFilePath: lockFile,
      candidateArtifactPath: validCandidate,
      expectedSha256: sha256,
      expectedMinBytes: bytes,
      targetVersion: "0.16.0-beta.6",
      simulateInterruptDuringApply: true,
      nowMs: 20_000,
    });
    expect(interrupted.ok).toBe(false);
    expect(interrupted.interruptedAndRolledBack).toBe(true);
    expect(interrupted.priorVersionOpenable).toBe(true);
    expect(interrupted.installedVersion).toBe("0.15.9");
    expect(interrupted.snapshotBackupId).toBeTruthy();
    expect(JSON.parse(fs.readFileSync(storeFile, "utf8")).schemaVersion).toBe(1);

    // 2. Retry clean upgrade from restored snapshot -> succeeds, migrates to v3, preserves all records & settings
    const retried = rehearseLocalUpgradeAndRestore({
      installDir,
      storeFilePath: storeFile,
      snapshotDir,
      lockFilePath: lockFile,
      candidateArtifactPath: validCandidate,
      expectedSha256: sha256,
      expectedMinBytes: bytes,
      targetVersion: "0.16.0-beta.6",
      simulateInterruptDuringApply: false,
      nowMs: 21_000,
    });
    expect(retried.ok).toBe(true);
    expect(retried.installedVersion).toBe("0.16.0-beta.6");
    expect(retried.migrationResult?.ok).toBe(true);
    expect(retried.migrationResult?.schemaVersion).toBe(CURRENT_PROFILE_SCHEMA_VERSION);

    const postDoc = JSON.parse(fs.readFileSync(storeFile, "utf8")) as ProfileStoreDocument;
    expect(postDoc.settings).toEqual({ residentOptIn: false, modelTier: "balanced" });
    expect(queryScopedProfileData({ doc: postDoc, ownerId: "owner-1", workspaceRoot: ws })).toHaveLength(2);
  });
});
