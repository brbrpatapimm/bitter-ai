import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import { resetAgyAcpDaemon, resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import { discoverAgyModels } from "./agy-models";
import {
  buildAugmentedEnv,
  readAgyAuthenticatedEmail,
  readLocalGeminiAccountEmail,
} from "./cli-env";
import {
  BITTER_AGY_APP_DATA_DIR,
  clearAgyModelsCache,
  getAgyLoginRuntime,
} from "./runtime";
import { listProvidersHubStatus } from "./status";
import { getProviderEnvMap, readHubStore, writeHubStore } from "./store";
import type { AgyLoginRuntimeState, ProvidersHubStatusPayload } from "./types";

interface AcpRpcMessage {
  id?: number;
  result?: { _meta?: { antigravity?: { tier?: { name?: string } } } };
  error?: { message?: string };
}

function killChildSafely(child: ChildProcess | null | undefined): void {
  if (!child) return;
  try {
    child.kill();
  } catch {
    // Ignore kill error
  }
}

export async function logoutAgySession(baseDataDir?: string): Promise<void> {
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return;
  const env = buildAugmentedEnv(getProviderEnvMap("gemini", baseDataDir));

  await new Promise<void>((resolve) => {
    let settled = false;
    let buffer = "";
    const child = spawn(
      agyBin,
      ["acp", "--stdio", "--app-data-dir", BITTER_AGY_APP_DATA_DIR],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env }
    );

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChildSafely(child);
      resolve();
    };

    const timer = setTimeout(finish, 25_000);
    child.on("error", finish);
    child.on("close", finish);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nlIdx = buffer.indexOf("\n");
      while (nlIdx >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        nlIdx = buffer.indexOf("\n");
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { id?: number };
          if (msg.id === 1) {
            child.stdin?.write(
              `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "logout", params: {} })}\n`
            );
          } else if (msg.id === 2) {
            finish();
            return;
          }
        } catch {
          // Ignore non-JSON log lines
        }
      }
    });

    try {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`
      );
    } catch {
      finish();
    }
  });
}

function persistAgyLoginSuccess(
  childPid: number | undefined,
  tierName: string | undefined,
  baseDataDir?: string
): void {
  const email = readAgyAuthenticatedEmail(childPid) || readLocalGeminiAccountEmail();
  const accountLabel =
    email || (tierName ? `Google Antigravity · ${tierName}` : "Google Antigravity");

  const store = readHubStore(baseDataDir);
  delete store.disconnectedLocalSessions.gemini;
  delete store.disabledProviders.gemini;
  store.oauthTokens.gemini = {
    accessToken: "agy-cli-session",
    accountLabel,
    updatedAt: new Date().toISOString(),
  };
  writeHubStore(store, baseDataDir);
  resetAgyAcpDaemon();
  clearAgyModelsCache();
  void discoverAgyModels(true);
}

function handleAgyLoginRpcLine(params: {
  line: string;
  forceRelogin: boolean;
  runtime: AgyLoginRuntimeState;
  child: ChildProcess;
  baseDataDir?: string;
  sendRpc: (id: number, method: string, rpcParams: Record<string, unknown>) => void;
  finishFlow: (status: "connected" | "error", error?: string) => void;
}): boolean {
  const { line, forceRelogin, child, baseDataDir, sendRpc, finishFlow } = params;
  let msg: AcpRpcMessage;
  try {
    msg = JSON.parse(line) as AcpRpcMessage;
  } catch {
    return false;
  }

  if (msg.id === 1) {
    if (msg.error) {
      finishFlow("error", msg.error.message || "Antigravity ACP initialization failed.");
      return true;
    }
    if (forceRelogin) {
      sendRpc(2, "logout", {});
    } else {
      sendRpc(3, "authenticate", { methodId: "oauth-personal" });
    }
    return false;
  }

  if (msg.id === 2) {
    sendRpc(3, "authenticate", { methodId: "oauth-personal" });
    return false;
  }

  if (msg.id === 3) {
    if (msg.error) {
      finishFlow(
        "error",
        msg.error.message || "Google Antigravity sign-in was cancelled or failed."
      );
      return true;
    }
    persistAgyLoginSuccess(
      child.pid,
      msg.result?._meta?.antigravity?.tier?.name?.trim(),
      baseDataDir
    );
    finishFlow("connected");
    return true;
  }

  return false;
}

export function startAgyLoginFlow(options?: {
  forceRelogin?: boolean;
  baseDataDir?: string;
}): {
  ok: boolean;
  status: "connecting" | "connected" | "error";
  error?: string;
} {
  const baseDataDir = options?.baseDataDir;
  const forceRelogin = Boolean(options?.forceRelogin);
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) {
    return {
      ok: false,
      status: "error",
      error: "Google Antigravity CLI (agy) not found on this computer.",
    };
  }

  const runtime = getAgyLoginRuntime();
  killChildSafely(runtime.child);
  runtime.child = null;

  const env = buildAugmentedEnv(getProviderEnvMap("gemini", baseDataDir));
  try {
    const child = spawn(
      agyBin,
      ["acp", "--stdio", "--app-data-dir", BITTER_AGY_APP_DATA_DIR],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env }
    );

    runtime.active = true;
    runtime.status = "connecting";
    runtime.error = undefined;
    runtime.startedAt = Date.now();
    runtime.child = child;

    let stdoutBuf = "";
    let stderrTail = "";
    let completed = false;

    const finishFlow = (status: "connected" | "error", error?: string) => {
      if (completed) return;
      completed = true;
      clearTimeout(timeoutTimer);
      runtime.active = false;
      runtime.status = status;
      runtime.error = error;
      if (runtime.child === child) runtime.child = null;
      killChildSafely(child);
    };

    const timeoutTimer = setTimeout(() => {
      if (runtime.child !== child || completed) return;
      finishFlow("error", "Sign-in timed out. Please click Connect and try again.");
    }, 3 * 60_000);

    const sendRpc = (id: number, method: string, rpcParams: Record<string, unknown>) => {
      try {
        child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: rpcParams })}\n`);
      } catch {
        // Handled by error/close events
      }
    };

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrTail = (stderrTail + str).slice(-2048);
    });

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (runtime.child !== child || completed) return;
      stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nlIdx = stdoutBuf.indexOf("\n");
      while (nlIdx >= 0) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        nlIdx = stdoutBuf.indexOf("\n");
        if (!line) continue;
        const done = handleAgyLoginRpcLine({
          line,
          forceRelogin,
          runtime,
          child,
          baseDataDir,
          sendRpc,
          finishFlow,
        });
        if (done) return;
      }
    });

    child.on("error", (err) => {
      if (runtime.child !== child || completed) return;
      finishFlow("error", err.message || "Failed to launch Google Antigravity sign-in.");
    });

    child.on("close", (code) => {
      clearTimeout(timeoutTimer);
      if (runtime.child !== child || completed) return;
      const cleanErr = stderrTail.replace(/\s+/g, " ").trim().slice(0, 180);
      finishFlow(
        "error",
        cleanErr || `Google Antigravity sign-in stopped unexpectedly (code ${code ?? "unknown"}).`
      );
    });

    sendRpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    return { ok: true, status: "connecting" };
  } catch (err) {
    runtime.active = false;
    runtime.status = "error";
    runtime.child = null;
    runtime.error =
      err instanceof Error ? err.message : "Failed to start Google Antigravity login";
    return { ok: false, status: "error", error: runtime.error };
  }
}

export function cancelAgyLoginFlow(): { ok: boolean; status: "idle" } {
  const runtime = getAgyLoginRuntime();
  killChildSafely(runtime.child);
  runtime.child = null;
  runtime.active = false;
  runtime.status = "idle";
  runtime.error = undefined;
  return { ok: true, status: "idle" };
}

export function getAgyLoginFlowState(baseDataDir?: string): {
  active: boolean;
  status: "idle" | "connecting" | "connected" | "error";
  error?: string;
  hub?: ProvidersHubStatusPayload;
} {
  const runtime = getAgyLoginRuntime();
  if (runtime.status === "connected") {
    return {
      active: false,
      status: "connected",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }
  return {
    active: runtime.active,
    status: runtime.status,
    error: runtime.error,
  };
}
