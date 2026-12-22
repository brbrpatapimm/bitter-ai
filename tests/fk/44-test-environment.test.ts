import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { executeSandboxedCommand } from "@/lib/sandbox-exec";
import {
  cleanupTestEnvironment,
  createIsolatedTestEnvironment,
  inventoryMachineRuntime,
  registerOwnedPid,
  verifyServerReadiness,
  type TestEnvironmentManifest,
} from "@/lib/testing/test-environment";

const servers: http.Server[] = [];
const envs: TestEnvironmentManifest[] = [];

function startIdentityServer(port: number, payload: Record<string, unknown>): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => {
      servers.push(srv);
      resolve(srv);
    });
  });
}

afterEach(async () => {
  for (const env of envs.splice(0, envs.length)) {
    cleanupTestEnvironment(env);
  }
  await Promise.all(
    servers.splice(0, servers.length).map(
      (s) => new Promise<void>((resolve) => s.close(() => resolve()))
    )
  );
});

describe("Card 44 — Isolated, identity-verified & cleanable test environments (FK44A–FK44C)", () => {
  it("FK44A: two concurrent runs receive distinct workspaces, ports, SQLite dirs, and matching revision readiness", async () => {
    const inv = inventoryMachineRuntime();
    expect(inv.nodeVersion).toMatch(/^v\d+/);

    const [a, b] = await Promise.all([
      createIsolatedTestEnvironment({
        revision: "sha-rev-a",
        sourceEnv: { ...process.env, SECRET_API_TOKEN: "must-strip-a" },
      }),
      createIsolatedTestEnvironment({
        revision: "sha-rev-b",
        sourceEnv: { ...process.env, SECRET_API_TOKEN: "must-strip-b" },
      }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    envs.push(a.manifest, b.manifest);

    expect(a.manifest.workspaceDir).not.toBe(b.manifest.workspaceDir);
    expect(a.manifest.dataDir).not.toBe(b.manifest.dataDir);
    expect(a.manifest.appPort).not.toBe(b.manifest.appPort);
    expect(a.manifest.env.SECRET_API_TOKEN).toBeUndefined();
    expect(b.manifest.env.SECRET_API_TOKEN).toBeUndefined();

    await startIdentityServer(a.manifest.appPort, {
      runId: a.manifest.runId,
      revision: a.manifest.revision,
      nonce: a.manifest.nonce,
    });
    await startIdentityServer(b.manifest.appPort, {
      runId: b.manifest.runId,
      revision: b.manifest.revision,
      nonce: b.manifest.nonce,
    });

    const readyA = await verifyServerReadiness({
      url: `${a.manifest.appOrigin}/health`,
      expectedRunId: a.manifest.runId,
      expectedRevision: "sha-rev-a",
      expectedNonce: a.manifest.nonce,
    });
    const readyB = await verifyServerReadiness({
      url: `${b.manifest.appOrigin}/health`,
      expectedRunId: b.manifest.runId,
      expectedRevision: "sha-rev-b",
      expectedNonce: b.manifest.nonce,
    });
    expect(readyA).toEqual({ ready: true, status: "passed", reason: null });
    expect(readyB).toEqual({ ready: true, status: "passed", reason: null });
  });

  it("FK44B: occupied preferred port reallocates safely, foreign server fails identity check, and missing sandbox never falls back to host", async () => {
    const foreign = await startIdentityServer(0, {
      runId: "foreign-run",
      revision: "wrong-sha",
      nonce: "foreign-nonce",
    });
    const foreignPort = (foreign.address() as { port: number }).port;

    const realloc = await createIsolatedTestEnvironment({
      revision: "sha-expected",
      preferredAppPort: foreignPort,
    });
    expect(realloc.ok).toBe(true);
    if (!realloc.ok) return;
    envs.push(realloc.manifest);
    expect(realloc.manifest.appPort).not.toBe(foreignPort);
    expect(realloc.reallocatedPorts.some((p) => p.from === foreignPort)).toBe(true);

    // Readiness check directly against the foreign server MUST fail with mismatch
    const mismatch = await verifyServerReadiness({
      url: `http://127.0.0.1:${foreignPort}/health`,
      expectedRunId: realloc.manifest.runId,
      expectedRevision: "sha-expected",
      expectedNonce: realloc.manifest.nonce,
      timeoutMs: 500,
    });
    expect(mismatch.ready).toBe(false);
    expect(mismatch.status).toBe("setup_failed");
    expect(mismatch.reason).toMatch(/port_identity_mismatch/i);

    // Required sandbox missing -> sandbox_unavailable, zero host fallback
    const missingSandbox = await createIsolatedTestEnvironment({
      revision: "sha-expected",
      requireSandbox: true,
      sandboxAvailableOverride: false,
    });
    expect(missingSandbox.ok).toBe(false);
    if (!missingSandbox.ok) {
      expect(missingSandbox.status).toBe("sandbox_unavailable");
    }

    const sandboxCmd = await executeSandboxedCommand("echo SHOULD_NOT_RUN", realloc.manifest.workspaceDir, {
      sandbox: "auto",
    });
    if (sandboxCmd.backendUsed === "unavailable") {
      expect(sandboxCmd.exitCode).toBe(127);
    }
  });

  it("FK44C: Stop before ready cancels cleanly, cleans owned PID and temp root, allows restart reuse, and keeps external server alive", async () => {
    const external = await startIdentityServer(0, { alive: true });
    const extPort = (external.address() as { port: number }).port;

    const envRes = await createIsolatedTestEnvironment({ revision: "sha-stop-test" });
    expect(envRes.ok).toBe(true);
    if (!envRes.ok) return;
    const { manifest } = envRes;

    const ownedChild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    registerOwnedPid(manifest, ownedChild.pid);

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 60);
    const readiness = await verifyServerReadiness({
      url: `${manifest.appOrigin}/health`,
      expectedRunId: manifest.runId,
      expectedRevision: manifest.revision,
      expectedNonce: manifest.nonce,
      timeoutMs: 5_000,
      signal: ac.signal,
    });
    expect(readiness.ready).toBe(false);
    expect(readiness.status).toBe("cancelled");

    const cleaned = cleanupTestEnvironment(manifest, {
      finalStatus: "cancelled",
      firstFailureReason: readiness.reason,
    });
    expect(cleaned.killedPids).toContain(ownedChild.pid);
    expect(cleaned.removedRoot).toBe(true);
    expect(fs.existsSync(manifest.rootDir)).toBe(false);

    // Port can be immediately reused by a fresh run
    const restarted = await createIsolatedTestEnvironment({
      revision: "sha-stop-test",
      preferredAppPort: manifest.appPort,
    });
    expect(restarted.ok).toBe(true);
    if (restarted.ok) {
      envs.push(restarted.manifest);
      expect(restarted.manifest.appPort).toBe(manifest.appPort);
    }

    // External server MUST still be alive
    const extRes = await fetch(`http://127.0.0.1:${extPort}/health`);
    expect(extRes.status).toBe(200);
  });
});
