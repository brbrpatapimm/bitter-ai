import "server-only";
import { spawn, type ChildProcess } from "child_process";
import type { McpServerConfig } from "@/lib/mcp-store";
import { stdioSessions } from "./state";
import {
  appendMcpLog,
  extractInitMetadata,
  MCP_PROTOCOL_VERSION,
  STDIO_SESSION_IDLE_MS,
  type JsonRpcResponse,
  type McpInitMetadata,
  type PendingRpcEntry,
  type PersistentStdioSession,
} from "./types";

function terminateProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0 || process.platform !== "win32") return;
  try {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).unref();
  } catch {
    // Ignore taskkill error
  }
}

function quoteWindowsArg(arg: string): string {
  if (!arg) return '""';
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function buildStdioFingerprint(server: McpServerConfig): string {
  const sortedEnv = server.env ? Object.keys(server.env).sort().map((k) => [k, server.env![k]]) : [];
  return JSON.stringify([server.command?.trim() ?? "", server.args ?? [], sortedEnv]);
}

function spawnStdioChild(server: McpServerConfig, command: string): ChildProcess {
  const args = server.args ?? [];
  const isWin = process.platform === "win32";
  const safeCwd = isWin ? process.cwd().replace(/^\\\\\?\\/, "") : process.cwd();
  const env = { ...process.env, ...(server.env ?? {}) };

  if (isWin && /\.exe$/i.test(command)) {
    return spawn(command, args, { cwd: safeCwd, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true, env });
  }
  if (isWin) {
    return spawn(quoteWindowsArg(command), args.map(quoteWindowsArg), {
      cwd: safeCwd, stdio: ["pipe", "pipe", "pipe"], shell: true, windowsHide: true, env,
    });
  }
  return spawn(command, args, { cwd: safeCwd, stdio: ["pipe", "pipe", "pipe"], shell: false, env });
}

function drainStdioBuffer(session: PersistentStdioSession, onMessage: (raw: string) => void): void {
  while (session.stdoutBuf.length > 0) {
    const headSample = session.stdoutBuf.subarray(0, Math.min(32, session.stdoutBuf.length)).toString("ascii");
    const looksLikeHeader =
      /^Content-(?:Length|Type):/i.test(headSample) ||
      (/^Content-/i.test(headSample) && session.stdoutBuf.indexOf(0x0a) === -1);
    if (looksLikeHeader) {
      let sepIdx = session.stdoutBuf.indexOf("\r\n\r\n");
      let sepLen = 4;
      if (sepIdx === -1) {
        sepIdx = session.stdoutBuf.indexOf("\n\n");
        sepLen = 2;
      }
      if (sepIdx === -1) break;
      const clMatch = /(?:^|\r?\n)Content-Length:\s*(\d+)/i.exec(session.stdoutBuf.subarray(0, sepIdx).toString("ascii"));
      if (!clMatch) {
        session.stdoutBuf = session.stdoutBuf.subarray(sepIdx + sepLen);
        continue;
      }
      const contentLen = Number.parseInt(clMatch[1], 10);
      const headerByteLen = sepIdx + sepLen;
      if (session.stdoutBuf.length < headerByteLen + contentLen) break;
      const body = session.stdoutBuf.subarray(headerByteLen, headerByteLen + contentLen).toString("utf8");
      session.stdoutBuf = session.stdoutBuf.subarray(headerByteLen + contentLen);
      onMessage(body);
      continue;
    }

    const nlIdx = session.stdoutBuf.indexOf(0x0a);
    if (nlIdx === -1) break;
    const line = session.stdoutBuf.subarray(0, nlIdx).toString("utf8").replace(/\r$/, "");
    session.stdoutBuf = session.stdoutBuf.subarray(nlIdx + 1);
    if (line.trim()) onMessage(line);
  }
}

function failAllPending(session: PersistentStdioSession, reason: string): void {
  for (const [id, entry] of session.pending.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    session.pending.delete(id);
  }
}

function sendStdioRaw(
  session: PersistentStdioSession,
  touchIdleTimer: () => void,
  method: string,
  params?: Record<string, unknown>,
  opts?: { timeoutMs?: number; isNotification?: boolean }
): Promise<unknown> {
  const timeoutMs = opts?.timeoutMs ?? 14_000;
  const isNotification = opts?.isNotification ?? false;
  if (session.closed || !session.child.stdin?.writable) {
    return Promise.reject(new Error("MCP stdio process is not running"));
  }
  touchIdleTimer();
  if (isNotification) {
    const msg = JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
    try {
      session.child.stdin.write(`${msg}\n`, (err) => { if (err) session.closed = true; });
    } catch {
      session.closed = true;
    }
    return Promise.resolve(null);
  }

  const id = session.nextId++;
  const payload = JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pending.delete(id);
      reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    session.pending.set(id, { resolve, reject, timer });
    const rejectPending = (err: Error) => {
      const entry = session.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      session.pending.delete(id);
      entry.reject(err);
    };
    try {
      session.child.stdin!.write(`${payload}\n`, (err) => {
        if (err) rejectPending(new Error(`MCP stdin write failed: ${err.message}`));
      });
    } catch (err) {
      rejectPending(err instanceof Error ? err : new Error("MCP stdin write failed"));
    }
  });
}

function createPersistentStdioSession(server: McpServerConfig, initTimeoutMs = 14_000): PersistentStdioSession {
  const command = server.command?.trim();
  if (!command) throw new Error("Missing MCP stdio command");
  const child = spawnStdioChild(server, command);

  const session: PersistentStdioSession = {
    serverId: server.id, fingerprint: buildStdioFingerprint(server), child, nextId: 1, closed: false,
    stdoutBuf: Buffer.alloc(0), stderrText: "", pending: new Map<number, PendingRpcEntry>(),
    initMeta: {}, readyPromise: Promise.resolve(), idleTimer: null,
    request: async () => null, close: () => {},
  };

  const touchIdleTimer = () => {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.closed) return;
    session.idleTimer = setTimeout(() => {
      if (session.pending.size > 0) { touchIdleTimer(); return; }
      if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
      session.close();
    }, STDIO_SESSION_IDLE_MS);
    session.idleTimer.unref?.();
  };

  session.close = () => {
    if (session.closed) return;
    session.closed = true;
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = null; }
    failAllPending(session, `MCP stdio session "${server.name}" closed`);
    try { child.stdin?.end(); child.kill(); terminateProcessTree(child.pid); } catch { /* ignore */ }
  };

  const markDead = (level: "WARN" | "ERROR" | null, msg: string) => {
    session.closed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
    if (level) appendMcpLog(level, server.id, msg);
    failAllPending(session, msg);
  };

  const handleMessage = (rawStr: string) => {
    const trimmed = rawStr.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as JsonRpcResponse;
      if (typeof msg.id !== "number" || !session.pending.has(msg.id)) return;
      const entry = session.pending.get(msg.id)!;
      clearTimeout(entry.timer);
      session.pending.delete(msg.id);
      touchIdleTimer();
      if (msg.error) entry.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ""}`));
      else entry.resolve(msg.result);
    } catch {
      // Ignore non-JSON log lines
    }
  };

  child.stdin?.on("error", (err) => markDead("WARN", `MCP stdin error for "${command}": ${err.message}`));
  child.stderr?.on("error", () => {});
  child.stdout?.on("data", (chunk: Buffer) => {
    session.stdoutBuf = Buffer.concat([session.stdoutBuf, chunk]);
    drainStdioBuffer(session, handleMessage);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    if (session.stderrText.length < 2000) session.stderrText += chunk.toString("utf8");
  });
  child.on("error", (err) => markDead("ERROR", `Failed to spawn MCP server "${command}": ${err.message}`));
  child.on("exit", (code) => {
    const hint = session.stderrText.trim() ? ` (${session.stderrText.trim().slice(0, 200)})` : "";
    markDead(code !== 0 && code !== null ? "WARN" : null, `MCP process exited with code ${code ?? "null"}${hint}`);
  });

  session.request = (method, params, timeoutMs = 25_000) =>
    sendStdioRaw(session, touchIdleTimer, method, params, { timeoutMs, isNotification: false });

  session.readyPromise = (async () => {
    try {
      const rawInit = await sendStdioRaw(
        session, touchIdleTimer, "initialize",
        { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "bitter-ai", version: "0.1.0" } },
        { timeoutMs: initTimeoutMs, isNotification: false }
      );
      session.initMeta = extractInitMetadata(rawInit);
      await sendStdioRaw(session, touchIdleTimer, "notifications/initialized", undefined, { timeoutMs: initTimeoutMs, isNotification: true });
      touchIdleTimer();
    } catch (err) {
      if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
      session.close();
      throw err;
    }
  })();

  return session;
}

async function getOrCreateStdioSession(server: McpServerConfig, initTimeoutMs = 7_500): Promise<PersistentStdioSession> {
  const fingerprint = buildStdioFingerprint(server);
  const existing = stdioSessions.get(server.id);
  if (existing && !existing.closed && existing.fingerprint === fingerprint) {
    try {
      await existing.readyPromise;
      if (!existing.closed) return existing;
    } catch {
      // Fall through to fresh session
    }
  } else if (existing) {
    stdioSessions.delete(server.id);
    existing.close();
  }

  const created = createPersistentStdioSession(server, initTimeoutMs);
  stdioSessions.set(server.id, created);
  await created.readyPromise;
  return created;
}

export async function runStdioMcpSequence<T>(
  server: McpServerConfig,
  action: (
    call: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
    initMeta: McpInitMetadata
  ) => Promise<T>,
  timeoutMs = 14_000
): Promise<T> {
  let session = await getOrCreateStdioSession(server, Math.min(timeoutMs, 14_000));
  try {
    return await action((method, params) => session.request(method, params, timeoutMs), session.initMeta);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const looksDead = session.closed || /not running|exited with code|session .* closed/i.test(msg);
    if (!looksDead) throw err;

    if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
    session.close();
    session = await getOrCreateStdioSession(server, Math.min(timeoutMs, 14_000));
    return await action((method, params) => session.request(method, params, timeoutMs), session.initMeta);
  }
}
