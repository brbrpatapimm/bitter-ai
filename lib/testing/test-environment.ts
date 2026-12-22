import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { killCommandProcessTree } from "@/lib/local-fs";
import { detectSandboxCapabilities, type SandboxCapabilities } from "@/lib/sandbox-exec";

export type TestEnvRunStatus =
  | "running"
  | "passed"
  | "setup_failed"
  | "sandbox_unavailable"
  | "product_failed"
  | "cancelled";

export interface RuntimeInventory {
  nodeVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  hasPackageLock: boolean;
  sandbox: SandboxCapabilities;
  capturedAt: string;
}

export interface TestEnvironmentManifest {
  runId: string;
  revision: string;
  nonce: string;
  rootDir: string;
  workspaceDir: string;
  dataDir: string;
  appPort: number;
  fixturePort: number;
  appOrigin: string;
  fixtureOrigin: string;
  env: Record<string, string>;
  ownedPids: number[];
  status: TestEnvRunStatus;
  firstFailureReason: string | null;
  createdAt: number;
  ttlMs: number;
}

const DEFAULT_ENV_ALLOWLIST = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL",
  "NODE_ENV",
];

export function inventoryMachineRuntime(repoRoot = process.cwd()): RuntimeInventory {
  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    hasPackageLock: fs.existsSync(path.join(repoRoot, "package-lock.json")),
    sandbox: detectSandboxCapabilities(),
    capturedAt: new Date().toISOString(),
  };
}

export function buildAllowlistedTestEnv(params: {
  sourceEnv?: NodeJS.ProcessEnv;
  allowlistKeys?: ReadonlyArray<string>;
  overrides: Record<string, string>;
}): Record<string, string> {
  const source = params.sourceEnv ?? process.env;
  const allow = new Set((params.allowlistKeys ?? DEFAULT_ENV_ALLOWLIST).map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(source)) {
    if (typeof val !== "string") continue;
    if (allow.has(key.toUpperCase())) {
      out[key] = val;
    }
  }
  return { ...out, ...params.overrides };
}

function tryBindPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      const bound = typeof addr === "object" && addr ? addr.port : null;
      server.close(() => resolve(bound));
    });
  });
}

/**
 * Allocates a free loopback port, falling back to an ephemeral OS port if
 * `preferredPort` is already occupied by another process.
 */
export async function allocateAvailablePort(preferredPort?: number): Promise<{
  port: number;
  reallocatedFrom: number | null;
}> {
  if (typeof preferredPort === "number" && preferredPort > 0) {
    const bound = await tryBindPort(preferredPort);
    if (bound !== null) return { port: bound, reallocatedFrom: null };
  }
  const ephemeral = await tryBindPort(0);
  if (ephemeral === null) {
    throw new Error("Unable to allocate an ephemeral loopback port.");
  }
  return {
    port: ephemeral,
    reallocatedFrom: typeof preferredPort === "number" && preferredPort > 0 ? preferredPort : null,
  };
}

/**
 * Creates a run-scoped isolated test environment with distinct root, workspace,
 * SQLite dataDir, allocated loopback ports, nonce, and allowlisted env vars.
 * Refuses to fall back to host when `requireSandbox` is true and unavailable.
 */
export async function createIsolatedTestEnvironment(params: {
  revision: string;
  preferredAppPort?: number;
  preferredFixturePort?: number;
  requireSandbox?: boolean;
  sandboxAvailableOverride?: boolean;
  allowlistKeys?: ReadonlyArray<string>;
  sourceEnv?: NodeJS.ProcessEnv;
  ttlMs?: number;
}): Promise<
  | { ok: true; manifest: TestEnvironmentManifest; reallocatedPorts: Array<{ from: number; to: number }> }
  | { ok: false; status: "sandbox_unavailable" | "setup_failed"; reason: string }
> {
  if (params.requireSandbox) {
    const available =
      params.sandboxAvailableOverride !== undefined
        ? params.sandboxAvailableOverride
        : detectSandboxCapabilities().dockerAvailable;
    if (!available) {
      return {
        ok: false,
        status: "sandbox_unavailable",
        reason: "Required isolated sandbox backend is unavailable; refusing fallback to host.",
      };
    }
  }

  const runId = `testenv_${crypto.randomBytes(6).toString("hex")}`;
  const nonce = crypto.randomBytes(8).toString("hex");
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-env-${runId}-`));
  const workspaceDir = path.join(rootDir, "workspace");
  const dataDir = path.join(rootDir, "data");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const reallocatedPorts: Array<{ from: number; to: number }> = [];
  const appAlloc = await allocateAvailablePort(params.preferredAppPort);
  if (appAlloc.reallocatedFrom !== null) {
    reallocatedPorts.push({ from: appAlloc.reallocatedFrom, to: appAlloc.port });
  }
  const fixturePreferred =
    params.preferredFixturePort && params.preferredFixturePort !== appAlloc.port
      ? params.preferredFixturePort
      : undefined;
  const fixAlloc = await allocateAvailablePort(fixturePreferred);
  if (fixAlloc.reallocatedFrom !== null) {
    reallocatedPorts.push({ from: fixAlloc.reallocatedFrom, to: fixAlloc.port });
  }

  const appOrigin = `http://127.0.0.1:${appAlloc.port}`;
  const fixtureOrigin = `http://127.0.0.1:${fixAlloc.port}`;
  const env = buildAllowlistedTestEnv({
    sourceEnv: params.sourceEnv,
    allowlistKeys: params.allowlistKeys,
    overrides: {
      BITTER_LOCAL_MODE: "1",
      BITTER_DATA_DIR: dataDir,
      BITTER_TEST_RUN_ID: runId,
      BITTER_TEST_REVISION: params.revision,
      BITTER_TEST_NONCE: nonce,
      NEXT_TELEMETRY_DISABLED: "1",
      FREELLMAPI_BASE_URL: `${fixtureOrigin}/v1`,
    },
  });

  const manifest: TestEnvironmentManifest = {
    runId,
    revision: params.revision,
    nonce,
    rootDir,
    workspaceDir,
    dataDir,
    appPort: appAlloc.port,
    fixturePort: fixAlloc.port,
    appOrigin,
    fixtureOrigin,
    env,
    ownedPids: [],
    status: "running",
    firstFailureReason: null,
    createdAt: Date.now(),
    ttlMs: Math.max(1_000, params.ttlMs ?? 60 * 60_000),
  };
  return { ok: true, manifest, reallocatedPorts };
}

export function registerOwnedPid(manifest: TestEnvironmentManifest, pid: number | undefined): void {
  if (typeof pid === "number" && pid > 0 && !manifest.ownedPids.includes(pid)) {
    manifest.ownedPids.push(pid);
  }
}

/**
 * Verifies server readiness against exact runId, revision, and nonce so a
 * foreign process occupying the port can never be mistaken for this run's server.
 */
export async function verifyServerReadiness(params: {
  url: string;
  expectedRunId: string;
  expectedRevision: string;
  expectedNonce: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{
  ready: boolean;
  status: "passed" | "setup_failed" | "cancelled";
  reason: string | null;
}> {
  const deadline = Date.now() + Math.max(100, params.timeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    if (params.signal?.aborted) {
      return { ready: false, status: "cancelled", reason: "Aborted before server became ready." };
    }
    try {
      const res = await fetch(params.url, { signal: params.signal });
      if (res.ok) {
        const body = (await res.json()) as Record<string, unknown>;
        if (
          body.runId === params.expectedRunId &&
          body.revision === params.expectedRevision &&
          body.nonce === params.expectedNonce
        ) {
          return { ready: true, status: "passed", reason: null };
        }
        return {
          ready: false,
          status: "setup_failed",
          reason: "port_identity_mismatch: server on target port belongs to a different run or revision.",
        };
      }
    } catch {
      if (params.signal?.aborted) {
        return { ready: false, status: "cancelled", reason: "Aborted before server became ready." };
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  return {
    ready: false,
    status: "setup_failed",
    reason: "readiness_timeout: server did not report matching run identity in time.",
  };
}

/**
 * Terminates ONLY PIDs registered as owned by `manifest` and removes temp root
 * unless failure artifact retention is requested.
 */
export function cleanupTestEnvironment(
  manifest: TestEnvironmentManifest,
  options?: {
    finalStatus?: Exclude<TestEnvRunStatus, "running">;
    firstFailureReason?: string | null;
    retainArtifactsOnFailure?: boolean;
  }
): { killedPids: number[]; removedRoot: boolean; retainedRoot: string | null } {
  const finalStatus = options?.finalStatus ?? (manifest.status === "running" ? "passed" : manifest.status);
  manifest.status = finalStatus;
  if (!manifest.firstFailureReason && options?.firstFailureReason) {
    manifest.firstFailureReason = options.firstFailureReason;
  }

  const killedPids: number[] = [];
  for (const pid of manifest.ownedPids.splice(0, manifest.ownedPids.length)) {
    try {
      killCommandProcessTree(pid);
      killedPids.push(pid);
    } catch {
      // ignore already-exited PID
    }
  }

  const keepArtifacts = Boolean(options?.retainArtifactsOnFailure && finalStatus !== "passed");
  if (keepArtifacts) {
    const manifestFile = path.join(manifest.rootDir, "manifest.json");
    try {
      fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, env: undefined }, null, 2), "utf8");
    } catch {
      // ignore artifact write error
    }
    return { killedPids, removedRoot: false, retainedRoot: manifest.rootDir };
  }

  try {
    fs.rmSync(manifest.rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    return { killedPids, removedRoot: true, retainedRoot: null };
  } catch {
    return { killedPids, removedRoot: false, retainedRoot: manifest.rootDir };
  }
}
