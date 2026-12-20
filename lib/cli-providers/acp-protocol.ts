import "server-only";

import type { ChildProcess } from "node:child_process";
import type { AcpRawToolCall, AgyAcpDaemonState } from "./types";

interface AcpRpcMessage {
  id?: number | string;
  method?: string;
  params?: {
    sessionId?: string;
    toolCall?: AcpRawToolCall;
    options?: Array<{ optionId?: string; kind?: string; name?: string }>;
    update?: {
      sessionUpdate?: string;
      content?: { type?: string; text?: string };
    };
  };
  result?: unknown;
  error?: { code?: number; message?: string };
}

function handleAcpPermissionRequest(
  st: AgyAcpDaemonState,
  child: ChildProcess,
  msg: AcpRpcMessage
): void {
  const reqSessionId = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : "";
  const rawToolCall = msg.params?.toolCall;
  if (reqSessionId) {
    st.sessionListeners.get(reqSessionId)?.onNativePermissionRejected?.(rawToolCall);
  } else {
    for (const listener of st.sessionListeners.values()) {
      listener.onNativePermissionRejected?.(rawToolCall);
    }
  }
  const opts = Array.isArray(msg.params?.options) ? msg.params.options : [];
  const rejectOpt =
    opts.find((o) => o?.kind === "reject_once" && typeof o.optionId === "string") ??
    opts.find((o) => o?.kind === "reject_always" && typeof o.optionId === "string") ??
    opts.find(
      (o) =>
        typeof o?.optionId === "string" &&
        /reject|deny|decline/i.test(`${o.kind || ""} ${o.optionId} ${o.name || ""}`)
    );
  const resultPayload = rejectOpt?.optionId
    ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
    : { outcome: { outcome: "cancelled" } };
  child.stdin?.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: resultPayload })}\n`
  );
}

function handleAcpServerRequest(
  st: AgyAcpDaemonState,
  child: ChildProcess,
  msg: AcpRpcMessage
): void {
  try {
    if (msg.method === "session/request_permission") {
      handleAcpPermissionRequest(st, child, msg);
    } else {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32601,
            message:
              "Native CLI tools are disabled in Bitter AI headless bridge. Emit Bitter AI XML <tool_call> blocks instead.",
          },
        })}\n`
      );
    }
  } catch {
    // Ignore write error
  }
}

function handleAcpSessionUpdate(st: AgyAcpDaemonState, msg: AcpRpcMessage): void {
  const sessionId = msg.params?.sessionId;
  const upd = msg.params?.update;
  if (!sessionId || !upd) return;
  const listener = st.sessionListeners.get(sessionId);
  if (!listener) return;

  const updateKind = upd.sessionUpdate;
  if (
    updateKind === "agent_message_chunk" &&
    upd.content?.type === "text" &&
    typeof upd.content.text === "string" &&
    upd.content.text.length > 0
  ) {
    listener.onChunk(upd.content.text);
  } else if (
    (updateKind === "agent_thought_chunk" ||
      updateKind === "thought_chunk" ||
      updateKind === "reasoning_chunk") &&
    typeof upd.content?.text === "string" &&
    upd.content.text.length > 0
  ) {
    listener.onThought?.(upd.content.text);
  } else {
    listener.onActivity?.();
  }
}

function handleAcpLine(st: AgyAcpDaemonState, child: ChildProcess, line: string): void {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return;
  let msg: AcpRpcMessage;
  try {
    msg = JSON.parse(trimmed) as AcpRpcMessage;
  } catch {
    return;
  }

  if (
    (typeof msg.id === "number" || typeof msg.id === "string") &&
    typeof msg.method === "string"
  ) {
    handleAcpServerRequest(st, child, msg);
    return;
  }

  if (typeof msg.id === "number" && st.pending.has(msg.id)) {
    const entry = st.pending.get(msg.id)!;
    clearTimeout(entry.timer);
    st.pending.delete(msg.id);
    if (msg.error) {
      entry.reject(
        new Error(msg.error.message || `Antigravity ACP error (${msg.error.code ?? "unknown"})`)
      );
    } else {
      entry.resolve(msg.result);
    }
    return;
  }

  if (msg.method === "session/update") {
    handleAcpSessionUpdate(st, msg);
  }
}

export function wireAgyChildEvents(st: AgyAcpDaemonState, child: ChildProcess): void {
  child.stdout?.on("data", (chunk: Buffer | string) => {
    st.stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let nlIdx = st.stdoutBuf.indexOf("\n");
    while (nlIdx >= 0) {
      const line = st.stdoutBuf.slice(0, nlIdx);
      st.stdoutBuf = st.stdoutBuf.slice(nlIdx + 1);
      nlIdx = st.stdoutBuf.indexOf("\n");
      handleAcpLine(st, child, line);
    }
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    st.stderrTail = (st.stderrTail + str).slice(-2048);
  });

  const handleFatal = (reason: string) => {
    if (st.child !== child) return;
    st.child = null;
    st.readyPromise = null;
    st.sessions.clear();
    for (const [, p] of st.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    st.pending.clear();
    st.sessionListeners.clear();
  };

  child.on("error", (err) => handleFatal(err.message || "Antigravity ACP process error"));
  child.on("close", (code) => {
    const hint = st.stderrTail.replace(/\s+/g, " ").trim().slice(0, 180);
    handleFatal(hint || `Antigravity ACP exited with code ${code ?? "null"}`);
  });
}
