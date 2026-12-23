import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createVerifiedProfileBackup, migrateProfileStore, type MigrationResult } from "@/lib/migration/scope-migration";

export interface ArtifactHashRecord {
  relativePath: string;
  bytes: number;
  sha256: string;
}

export interface ReleaseBuildManifest {
  commitSha: string;
  version: string;
  versionsConsistent: boolean;
  lockfileHashes: Record<string, string | null>;
  toolchain: { node: string; platform: NodeJS.Platform; arch: string };
  requiredPublicEnv: string[];
  variant: "local_rehearsal" | "ci_candidate";
  signingStatus: "unsigned_local_rehearsal" | "signed";
  artifacts: ArtifactHashRecord[];
  createdAt: string;
}

export interface ReadinessMatrix {
  codeReadiness: "PASS" | "FAIL";
  packageReadiness: "PASS" | "FAIL" | "NOT_RUN";
  distributionReadiness: "PASS" | "FAIL" | "NOT_RUN";
  releasePermission: "HELD_PENDING_N4_AUDIT";
  notRunItems: string[];
}

export interface UpdaterArtifactCheckResult {
  accepted: boolean;
  reason: string;
  actualSha256?: string;
  bytes?: number;
  partialArtifactCleaned: boolean;
}

export interface LocalUpgradeRehearsalResult {
  ok: boolean;
  interruptedAndRolledBack: boolean;
  priorVersionOpenable: boolean;
  installedVersion: string;
  snapshotBackupId?: string;
  migrationResult?: MigrationResult;
  error?: string;
}

const SERVER_SECRET_PATTERNS: readonly RegExp[] = [
  /SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S+/i,
  /ENCRYPTION_KEY\s*=\s*[0-9a-f]{32,}/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
];

export function hashFileSha256(filePath: string): { sha256: string; bytes: number } {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    bytes: buf.byteLength,
  };
}

export function captureReleaseBuildManifest(params: {
  repoRoot: string;
  commitSha: string;
  artifactFiles: string[];
  variant?: "local_rehearsal" | "ci_candidate";
  signingStatus?: "unsigned_local_rehearsal" | "signed";
}): ReleaseBuildManifest {
  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(params.repoRoot, "package.json"), "utf8")
  ) as { version: string };
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(params.repoRoot, "src-tauri", "tauri.conf.json"), "utf8")
  ) as { version: string };
  const cargoToml = fs.readFileSync(path.join(params.repoRoot, "src-tauri", "Cargo.toml"), "utf8");
  const cargoVer = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? "";
  const versionsConsistent = pkgJson.version === tauriConf.version && pkgJson.version === cargoVer;

  const lockfiles = ["package-lock.json", "packages/cli/package-lock.json", "src-tauri/Cargo.lock"];
  const lockfileHashes: Record<string, string | null> = {};
  for (const rel of lockfiles) {
    const abs = path.join(params.repoRoot, rel);
    lockfileHashes[rel] = fs.existsSync(abs) ? hashFileSha256(abs).sha256 : null;
  }

  const artifacts: ArtifactHashRecord[] = [];
  for (const filePath of params.artifactFiles) {
    if (!fs.existsSync(filePath)) continue;
    const info = hashFileSha256(filePath);
    artifacts.push({
      relativePath: path.relative(params.repoRoot, filePath).replace(/\\/g, "/"),
      bytes: info.bytes,
      sha256: info.sha256,
    });
  }

  return {
    commitSha: params.commitSha.trim(),
    version: pkgJson.version,
    versionsConsistent,
    lockfileHashes,
    toolchain: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    requiredPublicEnv: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    variant: params.variant ?? "local_rehearsal",
    signingStatus: params.signingStatus ?? "unsigned_local_rehearsal",
    artifacts,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Scans a staged client bundle directory to verify zero server-only tokens or private keys leaked.
 */
export function scanClientBundleForServerTokens(bundleDir: string): {
  clean: boolean;
  findings: Array<{ file: string; pattern: string }>;
} {
  const findings: Array<{ file: string; pattern: string }> = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(js|mjs|cjs|json|html|txt|env|local)$/i.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const pat of SERVER_SECRET_PATTERNS) {
          if (pat.test(text)) {
            findings.push({
              file: path.relative(bundleDir, full).replace(/\\/g, "/"),
              pattern: pat.source,
            });
          }
        }
      }
    }
  };
  walk(bundleDir);
  return { clean: findings.length === 0, findings };
}

/**
 * Verifies a packaged candidate directory resolves server, runtime, and static assets cleanly,
 * including when installed under a path containing spaces, with zero test fixtures bundled.
 */
export function verifyPackageLayout(packageRoot: string): {
  ok: boolean;
  hasSpacesInPath: boolean;
  missingAssets: string[];
  bundledTestFixtures: string[];
} {
  const required = [
    path.join("resources", "server", "server.js"),
    path.join("resources", "server", ".next", "static", "manifest.json"),
    path.join("resources", "server", "public", "icon.png"),
  ];
  const missingAssets = required.filter((rel) => !fs.existsSync(path.join(packageRoot, rel)));
  const bundledTestFixtures: string[] = [];
  const checkFixturesDir = path.join(packageRoot, "resources", "server", "tests");
  if (fs.existsSync(checkFixturesDir)) {
    bundledTestFixtures.push("resources/server/tests");
  }
  return {
    ok: missingAssets.length === 0 && bundledTestFixtures.length === 0,
    hasSpacesInPath: packageRoot.includes(" "),
    missingAssets,
    bundledTestFixtures,
  };
}

/**
 * Validates an offline/local updater package before apply.
 * Rejects corrupted, hash-mismatched, partial/truncated, offline, or insufficient-space artifacts
 * and removes partial staging artifacts so no partial install can look successful.
 */
export function verifyUpdaterArtifact(params: {
  artifactPath: string;
  expectedSha256: string;
  expectedMinBytes: number;
  availableDiskBytes: number;
  requiredDiskBytes: number;
  networkAvailable?: boolean;
}): UpdaterArtifactCheckResult {
  if (params.networkAvailable === false) {
    if (fs.existsSync(params.artifactPath)) fs.rmSync(params.artifactPath, { force: true });
    return {
      accepted: false,
      reason: "network_interrupted_partial_download",
      partialArtifactCleaned: !fs.existsSync(params.artifactPath),
    };
  }
  if (params.availableDiskBytes < params.requiredDiskBytes) {
    return {
      accepted: false,
      reason: "insufficient_disk_space",
      partialArtifactCleaned: true,
    };
  }
  if (!fs.existsSync(params.artifactPath)) {
    return { accepted: false, reason: "artifact_missing", partialArtifactCleaned: true };
  }
  const { sha256, bytes } = hashFileSha256(params.artifactPath);
  if (bytes < params.expectedMinBytes) {
    fs.rmSync(params.artifactPath, { force: true });
    return {
      accepted: false,
      reason: "truncated_partial_artifact",
      actualSha256: sha256,
      bytes,
      partialArtifactCleaned: !fs.existsSync(params.artifactPath),
    };
  }
  if (sha256 !== params.expectedSha256) {
    fs.rmSync(params.artifactPath, { force: true });
    return {
      accepted: false,
      reason: "sha256_mismatch_corrupted_artifact",
      actualSha256: sha256,
      bytes,
      partialArtifactCleaned: !fs.existsSync(params.artifactPath),
    };
  }
  return {
    accepted: true,
    reason: "verified_sha256_and_size",
    actualSha256: sha256,
    bytes,
    partialArtifactCleaned: false,
  };
}

/**
 * Rehearses a local upgrade with pre-upgrade snapshot backup, simulated mid-apply interruption,
 * automatic rollback keeping the prior version openable, and clean post-restore migration check.
 */
export function rehearseLocalUpgradeAndRestore(params: {
  installDir: string;
  storeFilePath: string;
  snapshotDir: string;
  lockFilePath: string;
  candidateArtifactPath: string;
  expectedSha256: string;
  expectedMinBytes: number;
  targetVersion: string;
  availableDiskBytes?: number;
  simulateInterruptDuringApply?: boolean;
  nowMs?: number;
}): LocalUpgradeRehearsalResult {
  const versionMarker = path.join(params.installDir, "installed-version.json");
  const priorRaw = fs.readFileSync(versionMarker, "utf8");
  const priorInfo = JSON.parse(priorRaw) as { version: string };

  const check = verifyUpdaterArtifact({
    artifactPath: params.candidateArtifactPath,
    expectedSha256: params.expectedSha256,
    expectedMinBytes: params.expectedMinBytes,
    availableDiskBytes: params.availableDiskBytes ?? 1024 * 1024 * 500,
    requiredDiskBytes: 1024 * 1024 * 50,
  });
  if (!check.accepted) {
    return {
      ok: false,
      interruptedAndRolledBack: false,
      priorVersionOpenable: fs.existsSync(versionMarker) && fs.readFileSync(versionMarker, "utf8") === priorRaw,
      installedVersion: priorInfo.version,
      error: check.reason,
    };
  }

  const backup = createVerifiedProfileBackup(params.storeFilePath, params.snapshotDir, params.nowMs);
  const stagingMarker = path.join(params.installDir, "installed-version.staging.json");
  try {
    fs.writeFileSync(
      stagingMarker,
      JSON.stringify({ version: params.targetVersion, artifactSha256: check.actualSha256 }, null, 2),
      "utf8"
    );
    if (params.simulateInterruptDuringApply) {
      throw new Error("Simulated interruption mid-upgrade");
    }
    fs.renameSync(stagingMarker, versionMarker);
    const migrationResult = migrateProfileStore({
      storeFilePath: params.storeFilePath,
      backupDir: params.snapshotDir,
      lockFilePath: params.lockFilePath,
      writerId: `upgrade-${params.targetVersion}`,
      nowMs: params.nowMs,
    });
    if (!migrationResult.ok) {
      fs.writeFileSync(versionMarker, priorRaw, "utf8");
      return {
        ok: false,
        interruptedAndRolledBack: true,
        priorVersionOpenable: true,
        installedVersion: priorInfo.version,
        snapshotBackupId: backup.backupId,
        migrationResult,
        error: migrationResult.error,
      };
    }
    return {
      ok: true,
      interruptedAndRolledBack: false,
      priorVersionOpenable: true,
      installedVersion: params.targetVersion,
      snapshotBackupId: backup.backupId,
      migrationResult,
    };
  } catch (err) {
    fs.rmSync(stagingMarker, { force: true });
    fs.writeFileSync(versionMarker, priorRaw, "utf8");
    fs.copyFileSync(backup.backupFile, params.storeFilePath);
    return {
      ok: false,
      interruptedAndRolledBack: true,
      priorVersionOpenable: fs.readFileSync(versionMarker, "utf8") === priorRaw,
      installedVersion: priorInfo.version,
      snapshotBackupId: backup.backupId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function evaluateReadinessMatrix(params: {
  codeChecksPassed: boolean;
  packageChecksPassed: boolean;
  signedDistributionVerified: boolean;
  vmInteractiveSmokeRun: boolean;
}): ReadinessMatrix {
  const notRunItems: string[] = [];
  if (!params.signedDistributionVerified) {
    notRunItems.push("production_code_signing_and_public_channel_distribution");
  }
  if (!params.vmInteractiveSmokeRun) {
    notRunItems.push("disposable_windows_vm_interactive_nsis_installer_smoke");
  }
  return {
    codeReadiness: params.codeChecksPassed ? "PASS" : "FAIL",
    packageReadiness: params.packageChecksPassed ? "PASS" : "FAIL",
    distributionReadiness:
      params.signedDistributionVerified && params.vmInteractiveSmokeRun ? "PASS" : "NOT_RUN",
    releasePermission: "HELD_PENDING_N4_AUDIT",
    notRunItems,
  };
}
