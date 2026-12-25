import "server-only";

import { spawn } from "node:child_process";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { wireAgyChildEvents } from "./acp-protocol";
import { buildCliEnv, resolveAgyBinaryPath } from "./runtime";
import {
  AGY_DAEMON_IDLE_MS,
  BITTER_AGY_APP_DATA_DIR,
  type AgyAcpDaemonState,
} from "./types";

const gAgyDaemon = globalThis as unknown as {
  __bitterAgyAcpDaemon?: AgyAcpDaemonState;
};

export function getAgyDaemonState(): AgyAcpDaemonState {
  if (!gAgyDaemon.__bitterAgyAcpDaemon) {
    gAgyDaemon.__bitterAgyAcpDaemon = {
      child: null,
      readyPromise: null,
      nextId: 1,
      stdoutBuf: "",
      stderrTail: "",
      pending: new Map(),
      sessionListeners: new Map(),
      sessions: new Map(),
      idleTimer: null,
      envSignature: "",
    };
  }
  return gAgyDaemon.__bitterAgyAcpDaemon;
}

export function resetAgyAcpDaemon(): void {
  const st = getAgyDaemonState();
  if (st.idleTimer) {
    clearTimeout(st.idleTimer);
    st.idleTimer = null;
  }
  for (const [, p] of st.pending) {
    clearTimeout(p.timer);
    p.reject(new Error("Antigravity session reset"));
  }
  st.pending.clear();
  st.sessionListeners.clear();
  st.sessions.clear();
  st.readyPromise = null;
  st.stdoutBuf = "";
  st.stderrTail = "";
  st.envSignature = "";
  if (st.child) {
    const ch = st.child;
    st.child = null;
    try {
      ch.stdin?.end();
      ch.kill();
    } catch {
      // Ignore kill error
    }
  }
}

export function prewarmAgyAcpDaemon(extraEnv?: Record<string, string>): void {
  if (!resolveAgyBinaryPath()) return;
  const st = getAgyDaemonState();
  if (st.child && st.readyPromise) return;
  void ensureAgyAcpDaemon(extraEnv).catch((err) => {
    reportSwallowedError("acp-daemon", "prewarmAgyAcpDaemon", err);
  });
}

/**
 * Invalidates and closes any warm stateful Antigravity ACP session bound to a conversation
 * (used by "Undo to this point", Clear, and Compact so `agy.exe` 100% forgets rewound turns
 * and rebuilds a fresh session strictly from the remaining conversation history).
 */
export async function invalidateAcpSessionForConversation(
  conversationId: string
): Promise<boolean> {
  const key = conversationId.trim();
  if (!key) return false;
  const st = getAgyDaemonState();
  const existing = st.sessions.get(key);
  if (!existing) return false;
  st.sessions.delete(key);
  if (st.child) {
    await sendAcpRpc(st, "session/close", { sessionId: existing.sessionId }, 3_000).catch(
      () => {}
    );
  }
  return true;
}

export function touchAgyDaemonIdleTimer(): void {
  const st = getAgyDaemonState();
  if (st.idleTimer) clearTimeout(st.idleTimer);
  st.idleTimer = setTimeout(() => {
    if (st.pending.size === 0 && st.sessionListeners.size === 0) {
      resetAgyAcpDaemon();
    } else {
      touchAgyDaemonIdleTimer();
    }
  }, AGY_DAEMON_IDLE_MS);
  if (typeof st.idleTimer.unref === "function") {
    st.idleTimer.unref();
  }
}

export function sendAcpRpc(
  st: AgyAcpDaemonState,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 120_000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!st.child || !st.child.stdin?.writable) {
      reject(new Error("Antigravity ACP daemon is not running"));
      return;
    }
    const id = st.nextId++;
    const timer = setTimeout(() => {
      st.pending.delete(id);
      reject(new Error(`Antigravity ACP "${method}" timed out`));
    }, timeoutMs);
    st.pending.set(id, { resolve, reject, timer });
    try {
      st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    } catch (err) {
      clearTimeout(timer);
      st.pending.delete(id);
      reject(err instanceof Error ? err : new Error("Failed writing to ACP stdin"));
    }
  });
}

export function sendAcpNotification(
  st: AgyAcpDaemonState,
  method: string,
  params: Record<string, unknown>
): void {
  if (!st.child || !st.child.stdin?.writable) return;
  try {
    st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  } catch {
    // Best-effort notification
  }
}

export async function ensureAgyAcpDaemon(
  extraEnv?: Record<string, string>
): Promise<AgyAcpDaemonState> {
  const st = getAgyDaemonState();
  const sig = JSON.stringify(extraEnv ?? {});
  if (
    st.child &&
    st.readyPromise &&
    (st.envSignature === sig || st.sessionListeners.size > 0 || st.pending.size > 0)
  ) {
    touchAgyDaemonIdleTimer();
    await st.readyPromise;
    return st;
  }

  resetAgyAcpDaemon();
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) {
    throw new Error("Google Antigravity CLI (agy) not found on this computer.");
  }

  const child = spawn(
    agyBin,
    [
      "acp",
      "--stdio",
      "--app-data-dir",
      BITTER_AGY_APP_DATA_DIR,
      "--include-default-customizations=false",
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: buildCliEnv(extraEnv),
    }
  );

  st.child = child;
  st.envSignature = sig;
  st.stdoutBuf = "";
  st.stderrTail = "";
  touchAgyDaemonIdleTimer();
  wireAgyChildEvents(st, child);

  st.readyPromise = (async () => {
    await sendAcpRpc(st, "initialize", { protocolVersion: 1, clientCapabilities: {} }, 15_000);
    await sendAcpRpc(st, "authenticate", { methodId: "oauth-personal" }, 30_000);
  })().catch((err) => {
    resetAgyAcpDaemon();
    throw err;
  });

  await st.readyPromise;
  return st;
}
