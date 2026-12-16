import "server-only";
import fs from "fs";
import path from "path";
import { spawn, type ChildProcess } from "child_process";
import { getBitterDataDir, readMcpServers, type McpServerConfig } from "@/lib/mcp-store";

const MCP_LOG_MAX_BYTES = 512 * 1024;

function appendMcpLog(
  level: "INFO" | "WARN" | "ERROR",
  serverId: string,
  message: string
): void {
  try {
    const logDir = path.join(getBitterDataDir(), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "mcp.log");
    try {
      const st = fs.statSync(logFile);
      if (st.size > MCP_LOG_MAX_BYTES) {
        const tail = fs.readFileSync(logFile, "utf8").slice(-Math.floor(MCP_LOG_MAX_BYTES / 2));
        fs.writeFileSync(logFile, tail, "utf8");
      }
    } catch {
      // File may not exist yet
    }
    const cleanMsg = message.replace(/\r?\n/g, " ").trim().slice(0, 600);
    const line = `${new Date().toISOString()} [${level}] [${serverId}] ${cleanMsg}\n`;
    fs.appendFileSync(logFile, line, "utf8");
  } catch {
    // Non-fatal logging failure
  }
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpInspectionResult {
  serverId: string;
  ok: boolean;
  tools: McpToolDefinition[];
  serverName?: string;
  protocolVersion?: string;
  instructions?: string;
  latencyMs: number;
  error?: string;
}

interface McpInitMetadata {
  serverName?: string;
  protocolVersion?: string;
  instructions?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRpcEntry {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface PersistentStdioSession {
  serverId: string;
  fingerprint: string;
  child: ChildProcess;
  nextId: number;
  closed: boolean;
  stdoutBuf: Buffer;
  stderrText: string;
  pending: Map<number, PendingRpcEntry>;
  initMeta: McpInitMetadata;
  readyPromise: Promise<void>;
  idleTimer: NodeJS.Timeout | null;
  request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
  close: () => void;
}

const MCP_PROTOCOL_VERSION = "2024-11-05";
const MAX_SERVER_INSTRUCTIONS_CHARS = 4_000;
const STDIO_SESSION_IDLE_MS = 30 * 60_000;

interface CachedToolsEntry {
  result: McpInspectionResult;
  fetchedAt: number;
}

const gMcp = globalThis as unknown as {
  __bitterMcpToolsCache?: Map<string, CachedToolsEntry>;
  __bitterMcpInFlight?: Map<string, Promise<McpInspectionResult>>;
  __bitterMcpStdioSessions?: Map<string, PersistentStdioSession>;
  __bitterMcpShutdownHooked?: boolean;
};
if (!gMcp.__bitterMcpToolsCache) {
  gMcp.__bitterMcpToolsCache = new Map<string, CachedToolsEntry>();
}
if (!gMcp.__bitterMcpInFlight) {
  gMcp.__bitterMcpInFlight = new Map<string, Promise<McpInspectionResult>>();
}
if (!gMcp.__bitterMcpStdioSessions) {
  gMcp.__bitterMcpStdioSessions = new Map<string, PersistentStdioSession>();
}
const toolsCache = gMcp.__bitterMcpToolsCache;
const inspectInFlight = gMcp.__bitterMcpInFlight;
const stdioSessions = gMcp.__bitterMcpStdioSessions;
const TOOLS_CACHE_TTL_MS = 15 * 60_000;
const FAILED_CACHE_TTL_MS = 5 * 60_000;
const LOCAL_FAILED_CACHE_TTL_MS = 20_000;

function getMcpCacheTtlMs(server: McpServerConfig, ok: boolean | undefined): number {
  if (ok) return TOOLS_CACHE_TTL_MS;
  const rawUrl = (server.url || "").trim().toLowerCase();
  if (
    server.transport === "http" &&
    (rawUrl.startsWith("http://127.0.0.1") ||
      rawUrl.startsWith("http://localhost") ||
      rawUrl.startsWith("http://[::1]"))
  ) {
    return LOCAL_FAILED_CACHE_TTL_MS;
  }
  return FAILED_CACHE_TTL_MS;
}

function terminateProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.unref();
    } catch {
      // Ignore taskkill error
    }
  }
}

function quoteWindowsArg(arg: string): string {
  if (!arg) return '""';
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function extractInitMetadata(rawInit: unknown): McpInitMetadata {
  if (!rawInit || typeof rawInit !== "object") return {};
  const rec = rawInit as {
    protocolVersion?: unknown;
    instructions?: unknown;
    serverInfo?: { name?: unknown };
  };
  const serverName =
    typeof rec.serverInfo?.name === "string" && rec.serverInfo.name.trim()
      ? rec.serverInfo.name.trim()
      : undefined;
  const protocolVersion =
    typeof rec.protocolVersion === "string" && rec.protocolVersion.trim()
      ? rec.protocolVersion.trim()
      : undefined;
  const rawInstructions =
    typeof rec.instructions === "string" ? rec.instructions.trim() : "";
  const instructions = rawInstructions
    ? rawInstructions.length > MAX_SERVER_INSTRUCTIONS_CHARS
      ? `${rawInstructions.slice(0, MAX_SERVER_INSTRUCTIONS_CHARS)}\n...`
      : rawInstructions
    : undefined;
  return { serverName, protocolVersion, instructions };
}

function buildStdioFingerprint(server: McpServerConfig): string {
  const sortedEnv = server.env
    ? Object.keys(server.env)
        .sort()
        .map((k) => [k, server.env![k]])
    : [];
  return JSON.stringify([server.command?.trim() ?? "", server.args ?? [], sortedEnv]);
}

export function closeMcpStdioSession(serverId?: string): void {
  if (serverId) {
    const existing = stdioSessions.get(serverId);
    if (existing) {
      stdioSessions.delete(serverId);
      existing.close();
    }
    return;
  }
  for (const [id, session] of stdioSessions.entries()) {
    stdioSessions.delete(id);
    session.close();
  }
}

if (!gMcp.__bitterMcpShutdownHooked) {
  gMcp.__bitterMcpShutdownHooked = true;
  process.once("exit", () => closeMcpStdioSession());
}

export function invalidateMcpToolsCache(serverId?: string): void {
  if (serverId) {
    toolsCache.delete(serverId);
    closeMcpStdioSession(serverId);
  } else {
    toolsCache.clear();
    closeMcpStdioSession();
  }
}

export function buildMcpFunctionName(serverId: string, toolName: string): string {
  const s = serverId.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 22);
  const t = toolName.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34);
  return `mcp__${s || "srv"}__${t || "tool"}`.slice(0, 64);
}

function parseSseOrJsonRpc(text: string, expectedId?: number): JsonRpcResponse | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Direct JSON response
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcResponse | JsonRpcResponse[];
      if (Array.isArray(parsed)) {
        return (
          parsed.find((item) => expectedId === undefined || item.id === expectedId) ??
          parsed[0] ??
          null
        );
      }
      return parsed;
    } catch {
      // Fall through to SSE parsing
    }
  }

  // Streamable HTTP SSE format (`data: {...}`)
  const lines = trimmed.split(/\r?\n/);
  let lastValid: JsonRpcResponse | null = null;
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as JsonRpcResponse;
      lastValid = parsed;
      if (expectedId !== undefined && parsed.id === expectedId) {
        return parsed;
      }
    } catch {
      // Ignore malformed SSE lines
    }
  }
  return lastValid;
}

async function runHttpMcpSequence<T>(
  server: McpServerConfig,
  action: (
    call: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
    initMeta: McpInitMetadata
  ) => Promise<T>,
  timeoutMs = 12_000
): Promise<T> {
  const targetUrl = server.url?.trim();
  if (!targetUrl) throw new Error("Missing MCP HTTP URL");

  let nextId = 1;
  let sessionId: string | null = null;

  const sendRequest = async (
    method: string,
    params?: Record<string, unknown>,
    isNotification = false
  ): Promise<unknown> => {
    const id = isNotification ? undefined : nextId++;
    const body = isNotification
      ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
      : { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(server.headers ?? {}),
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      };
      const res = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });

      const returnedSession = res.headers.get("mcp-session-id");
      if (returnedSession) sessionId = returnedSession;

      if (isNotification) return null;

      const text = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 220) || res.statusText}`);
      }

      const rpc = parseSseOrJsonRpc(text, id);
      if (!rpc) {
        throw new Error("Empty or non-JSON-RPC response from MCP server");
      }
      if (rpc.error) {
        throw new Error(rpc.error.message || `MCP error ${rpc.error.code ?? ""}`);
      }
      return rpc.result;
    } finally {
      clearTimeout(timer);
    }
  };

  const rawInit = await sendRequest("initialize", {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "bitter-ai", version: "0.1.0" },
  });
  const initMeta = extractInitMetadata(rawInit);

  // Best-effort initialized notification
  await sendRequest("notifications/initialized", undefined, true).catch(() => {});

  return await action((method, params) => sendRequest(method, params, false), initMeta);
}

function createPersistentStdioSession(
  server: McpServerConfig,
  initTimeoutMs = 14_000
): PersistentStdioSession {
  const command = server.command?.trim();
  if (!command) throw new Error("Missing MCP stdio command");

  const args = server.args ?? [];
  const isWin = process.platform === "win32";
  const isDirectWinExe = isWin && /\.exe$/i.test(command);
  // Strip Windows extended-length UNC prefix (`\\?\`) from process.cwd() so cmd.exe/npx never warns
  const safeCwd = isWin ? process.cwd().replace(/^\\\\\?\\/, "") : process.cwd();

  const child = isDirectWinExe
    ? spawn(command, args, {
        cwd: safeCwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          ...(server.env ?? {}),
        },
      })
    : isWin
      ? spawn(quoteWindowsArg(command), args.map(quoteWindowsArg), {
          cwd: safeCwd,
          stdio: ["pipe", "pipe", "pipe"],
          shell: true,
          windowsHide: true,
          env: {
            ...process.env,
            ...(server.env ?? {}),
          },
        })
      : spawn(command, args, {
          cwd: safeCwd,
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
          env: {
            ...process.env,
            ...(server.env ?? {}),
          },
        });

  const session: PersistentStdioSession = {
    serverId: server.id,
    fingerprint: buildStdioFingerprint(server),
    child,
    nextId: 1,
    closed: false,
    stdoutBuf: Buffer.alloc(0),
    stderrText: "",
    pending: new Map<number, PendingRpcEntry>(),
    initMeta: {},
    readyPromise: Promise.resolve(),
    idleTimer: null,
    request: async () => null,
    close: () => {},
  };

  const failAll = (reason: string) => {
    for (const [id, entry] of session.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      session.pending.delete(id);
    }
  };

  const touchIdleTimer = () => {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.closed) return;
    session.idleTimer = setTimeout(() => {
      if (session.pending.size > 0) {
        touchIdleTimer();
        return;
      }
      if (stdioSessions.get(server.id) === session) {
        stdioSessions.delete(server.id);
      }
      session.close();
    }, STDIO_SESSION_IDLE_MS);
    session.idleTimer.unref?.();
  };

  session.close = () => {
    if (session.closed) return;
    session.closed = true;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    failAll(`MCP stdio session "${server.name}" closed`);
    try {
      child.stdin?.end();
      child.kill();
      terminateProcessTree(child.pid);
    } catch {
      // Ignore cleanup errors
    }
  };

  const handleMessage = (rawStr: string) => {
    const trimmed = rawStr.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as JsonRpcResponse;
      if (typeof msg.id === "number" && session.pending.has(msg.id)) {
        const entry = session.pending.get(msg.id)!;
        clearTimeout(entry.timer);
        session.pending.delete(msg.id);
        touchIdleTimer();
        if (msg.error) {
          entry.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ""}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    } catch {
      // Ignore non-JSON log lines printed to stdout by some MCP servers
    }
  };

  const drainStdout = () => {
    while (session.stdoutBuf.length > 0) {
      // Detect Content-Length / Content-Type header framing (including multi-header blocks or chunked header reads)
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
        if (sepIdx === -1) break; // Wait for full header block
        const headerBlock = session.stdoutBuf.subarray(0, sepIdx).toString("ascii");
        const clMatch = /(?:^|\r?\n)Content-Length:\s*(\d+)/i.exec(headerBlock);
        if (!clMatch) {
          session.stdoutBuf = session.stdoutBuf.subarray(sepIdx + sepLen);
          continue;
        }
        const contentLen = Number.parseInt(clMatch[1], 10);
        const headerByteLen = sepIdx + sepLen;
        if (session.stdoutBuf.length < headerByteLen + contentLen) break;
        const body = session.stdoutBuf
          .subarray(headerByteLen, headerByteLen + contentLen)
          .toString("utf8");
        session.stdoutBuf = session.stdoutBuf.subarray(headerByteLen + contentLen);
        handleMessage(body);
        continue;
      }

      const nlIdx = session.stdoutBuf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = session.stdoutBuf.subarray(0, nlIdx).toString("utf8").replace(/\r$/, "");
      session.stdoutBuf = session.stdoutBuf.subarray(nlIdx + 1);
      if (line.trim()) handleMessage(line);
    }
  };

  child.stdin?.on("error", (err) => {
    session.closed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
    const msg = `MCP stdin error for "${command}": ${err.message}`;
    appendMcpLog("WARN", server.id, msg);
    failAll(msg);
  });

  child.stderr?.on("error", () => {});

  child.stdout?.on("data", (chunk: Buffer) => {
    session.stdoutBuf = Buffer.concat([session.stdoutBuf, chunk]);
    drainStdout();
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    if (session.stderrText.length < 2000) {
      session.stderrText += chunk.toString("utf8");
    }
  });

  child.on("error", (err) => {
    session.closed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
    const msg = `Failed to spawn MCP server "${command}": ${err.message}`;
    appendMcpLog("ERROR", server.id, msg);
    failAll(msg);
  });

  child.on("exit", (code) => {
    session.closed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
    const hint = session.stderrText.trim()
      ? ` (${session.stderrText.trim().slice(0, 200)})`
      : "";
    const msg = `MCP process exited with code ${code ?? "null"}${hint}`;
    if (code !== 0 && code !== null) {
      appendMcpLog("WARN", server.id, msg);
    }
    failAll(msg);
  });

  const sendRaw = (
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = initTimeoutMs,
    isNotification = false
  ): Promise<unknown> => {
    if (session.closed || !child.stdin?.writable) {
      return Promise.reject(new Error("MCP stdio process is not running"));
    }

    touchIdleTimer();
    if (isNotification) {
      const msg = JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
      try {
        child.stdin.write(`${msg}\n`, (err) => {
          if (err) {
            session.closed = true;
          }
        });
      } catch {
        session.closed = true;
      }
      return Promise.resolve(null);
    }

    const id = session.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params ? { params } : {}),
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(
          new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s`)
        );
      }, timeoutMs);

      session.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin!.write(`${payload}\n`, (err) => {
          if (err) {
            const entry = session.pending.get(id);
            if (entry) {
              clearTimeout(entry.timer);
              session.pending.delete(id);
              entry.reject(new Error(`MCP stdin write failed: ${err.message}`));
            }
          }
        });
      } catch (err) {
        const entry = session.pending.get(id);
        if (entry) {
          clearTimeout(entry.timer);
          session.pending.delete(id);
          entry.reject(
            err instanceof Error ? err : new Error("MCP stdin write failed")
          );
        }
      }
    });
  };

  session.request = (method, params, timeoutMs = 25_000) =>
    sendRaw(method, params, timeoutMs, false);

  session.readyPromise = (async () => {
    try {
      const rawInit = await sendRaw(
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "bitter-ai", version: "0.1.0" },
        },
        initTimeoutMs,
        false
      );
      session.initMeta = extractInitMetadata(rawInit);
      await sendRaw("notifications/initialized", undefined, initTimeoutMs, true);
      touchIdleTimer();
    } catch (err) {
      if (stdioSessions.get(server.id) === session) stdioSessions.delete(server.id);
      session.close();
      throw err;
    }
  })();

  return session;
}

async function getOrCreateStdioSession(
  server: McpServerConfig,
  initTimeoutMs = 7_500
): Promise<PersistentStdioSession> {
  const fingerprint = buildStdioFingerprint(server);
  const existing = stdioSessions.get(server.id);
  if (existing && !existing.closed && existing.fingerprint === fingerprint) {
    try {
      await existing.readyPromise;
      if (!existing.closed) return existing;
    } catch {
      // Fall through and create a fresh session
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

async function runStdioMcpSequence<T>(
  server: McpServerConfig,
  action: (
    call: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
    initMeta: McpInitMetadata
  ) => Promise<T>,
  timeoutMs = 14_000
): Promise<T> {
  let session = await getOrCreateStdioSession(server, Math.min(timeoutMs, 14_000));
  try {
    return await action(
      (method, params) => session.request(method, params, timeoutMs),
      session.initMeta
    );
  } catch (err) {
    // If a warm persistent process died unexpectedly mid-call, respawn cleanly once and retry
    const msg = err instanceof Error ? err.message : "";
    const looksLikeDeadSession =
      session.closed ||
      /not running|exited with code|session .* closed/i.test(msg);
    if (!looksLikeDeadSession) throw err;

    if (stdioSessions.get(server.id) === session) {
      stdioSessions.delete(server.id);
    }
    session.close();
    session = await getOrCreateStdioSession(server, Math.min(timeoutMs, 14_000));
    return await action(
      (method, params) => session.request(method, params, timeoutMs),
      session.initMeta
    );
  }
}

export async function inspectMcpServer(
  server: McpServerConfig,
  forceRefresh = false
): Promise<McpInspectionResult> {
  const cached = toolsCache.get(server.id);
  const cacheTtl = getMcpCacheTtlMs(server, cached?.result.ok);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < cacheTtl) {
    return cached.result;
  }

  if (!forceRefresh) {
    const existing = inspectInFlight.get(server.id);
    if (existing) return existing;
  }

  const task = (async (): Promise<McpInspectionResult> => {
    const t0 = Date.now();
    try {
      const runner = server.transport === "http" ? runHttpMcpSequence : runStdioMcpSequence;
      const { rawTools, initMeta } = await runner(
        server,
        async (call, meta) => {
          const res = (await call("tools/list", {})) as {
            tools?: Array<{
              name: string;
              description?: string;
              inputSchema?: Record<string, unknown>;
            }>;
          };
          return {
            rawTools: Array.isArray(res?.tools) ? res.tools : [],
            initMeta: meta,
          };
        },
        6_500
      );

      const tools: McpToolDefinition[] = rawTools.map((t) => ({
        name: t.name,
        description: t.description || `Tool ${t.name} from MCP server ${server.name}`,
        inputSchema:
          t.inputSchema && typeof t.inputSchema === "object"
            ? t.inputSchema
            : { type: "object", properties: {} },
      }));

      const result: McpInspectionResult = {
        serverId: server.id,
        ok: true,
        tools,
        serverName: initMeta.serverName,
        protocolVersion: initMeta.protocolVersion,
        instructions: initMeta.instructions,
        latencyMs: Date.now() - t0,
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
      appendMcpLog(
        "INFO",
        server.id,
        `Connected (${server.transport}) in ${result.latencyMs}ms · ${tools.length} tools`
      );
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Failed to connect to MCP server";
      const prevCached = toolsCache.get(server.id);
      const result: McpInspectionResult = {
        serverId: server.id,
        ok: false,
        tools: [],
        latencyMs: Date.now() - t0,
        error: errMsg,
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
      const ttlMs = getMcpCacheTtlMs(server, false);
      const ttlLabel = ttlMs < 60_000 ? `${Math.round(ttlMs / 1000)}s` : `${Math.round(ttlMs / 60_000)}m`;
      const isLocalLoopback = ttlMs === LOCAL_FAILED_CACHE_TTL_MS;
      const wasAlreadyOfflineWithSameErr =
        prevCached && !prevCached.result.ok && prevCached.result.error === errMsg;
      // Avoid spamming ERROR logs every 20s for optional offline localhost MCP servers; log on state transitions
      if (!isLocalLoopback || !wasAlreadyOfflineWithSameErr) {
        appendMcpLog(
          isLocalLoopback ? "WARN" : "ERROR",
          server.id,
          `Inspection failed in ${result.latencyMs}ms (retry backoff ${ttlLabel}): ${errMsg}`
        );
      }
      return result;
    }
  })();

  inspectInFlight.set(server.id, task);
  void task.finally(() => {
    if (inspectInFlight.get(server.id) === task) {
      inspectInFlight.delete(server.id);
    }
  });
  return task;
}

const MCP_ARG_ALIAS_GROUPS: string[][] = [
  ["path", "filepath", "file", "filename", "targetpath"],
  ["content", "code", "source", "script", "text"],
  ["query", "pattern", "search", "q"],
];

/**
 * Schema-driven argument normalization for MCP tools: maps snake_case/camelCase mismatches
 * (e.g. `name_filter` -> `nameFilter`) and unambiguous aliases (e.g. `path` -> `filePath`)
 * strictly against the target tool's declared `inputSchema.properties`.
 */
export function normalizeMcpToolArgs(
  args: Record<string, unknown>,
  inputSchema?: Record<string, unknown>
): Record<string, unknown> {
  if (!args || typeof args !== "object" || !inputSchema || typeof inputSchema !== "object") {
    return args;
  }
  const props = (inputSchema as { properties?: Record<string, unknown> }).properties;
  if (!props || typeof props !== "object") return args;

  const propKeys = Object.keys(props);
  if (propKeys.length === 0) return args;

  const propSet = new Set(propKeys);
  const compactToProp = new Map<string, string>();
  for (const pk of propKeys) {
    compactToProp.set(pk.toLowerCase().replace(/[^a-z0-9]/g, ""), pk);
  }

  const normalized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (propSet.has(k)) {
      normalized[k] = v;
      continue;
    }
    const compact = k.toLowerCase().replace(/[^a-z0-9]/g, "");
    const directMatch = compactToProp.get(compact);
    if (directMatch && !(directMatch in args) && !(directMatch in normalized)) {
      normalized[directMatch] = v;
      continue;
    }
    let mappedAlias: string | null = null;
    for (const group of MCP_ARG_ALIAS_GROUPS) {
      if (!group.includes(compact)) continue;
      for (const candidate of group) {
        const schemaKey = compactToProp.get(candidate);
        if (schemaKey && !(schemaKey in args) && !(schemaKey in normalized)) {
          mappedAlias = schemaKey;
          break;
        }
      }
      if (mappedAlias) break;
    }
    normalized[mappedAlias ?? k] = v;
  }
  return normalized;
}

export const MCP_TOOL_OUTPUT_MAX_CHARS = 10_000;

/**
 * Compacts oversized MCP tool payloads (e.g. 40KB decompiled game scripts or giant trees)
 * before they enter stateful ACP/LLM context: collapses blank-line floods and preserves
 * both Head (~76%) and Tail (~20%) so top imports/headers and bottom returns/hooks stay visible.
 */
export function compactMcpToolOutput(raw: string, maxChars = MCP_TOOL_OUTPUT_MAX_CHARS): string {
  if (!raw) return raw;
  const cleaned = raw.length > 4_000 ? raw.replace(/\n{3,}/g, "\n\n") : raw;
  if (cleaned.length <= maxChars) return cleaned;
  const headLen = Math.floor(maxChars * 0.76);
  const tailLen = Math.floor(maxChars * 0.2);
  const omitted = Math.max(0, cleaned.length - headLen - tailLen);
  return `${cleaned.slice(0, headLen)}\n... [omitted ${omitted} chars to save tokens — use targeted grep/search or line slice instead of dumping full scripts] ...\n${cleaned.slice(cleaned.length - tailLen)}`;
}

export async function callMcpServerTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown>,
  inputSchema?: Record<string, unknown>
): Promise<{ ok: boolean; output: string; error?: string }> {
  try {
    const effectiveArgs = normalizeMcpToolArgs(args, inputSchema);
    const runner = server.transport === "http" ? runHttpMcpSequence : runStdioMcpSequence;
    const res = (await runner(
      server,
      async (call) => {
        return await call("tools/call", {
          name: toolName,
          arguments: effectiveArgs,
        });
      },
      25_000
    )) as {
      content?: Array<{ type?: string; text?: string; [k: string]: unknown }>;
      isError?: boolean;
    };

    if (Array.isArray(res?.content)) {
      const joined = res.content
        .map((part) => {
          if (typeof part.text === "string") return part.text;
          return JSON.stringify(part);
        })
        .join("\n\n");
      const clipped = compactMcpToolOutput(joined, MCP_TOOL_OUTPUT_MAX_CHARS);
      return {
        ok: !res.isError,
        output: clipped || "(empty MCP tool output)",
        ...(res.isError ? { error: clipped } : {}),
      };
    }

    const fallbackText = JSON.stringify(res ?? {});
    return {
      ok: true,
      output: compactMcpToolOutput(fallbackText, MCP_TOOL_OUTPUT_MAX_CHARS),
    };
  } catch (err) {
    return {
      ok: false,
      output: "",
      error: err instanceof Error ? err.message : "MCP tool call failed",
    };
  }
}

export interface ActiveMcpToolBinding {
  functionName: string;
  server: McpServerConfig;
  tool: McpToolDefinition;
  serverInstructions?: string;
}

export const MAX_ACTIVE_MCP_SERVERS = 12;
export const MAX_MCP_TOOLS_PER_SERVER = 120;
export const MAX_TOTAL_MCP_TOOLS = 240;

/**
 * Fires background inspection for all enabled MCP servers without blocking the caller.
 * Safe to invoke on app boot (/api/models) so healthy MCP servers are warm before turn 1.
 */
export function warmActiveMcpServersInBackground(): void {
  const enabledServers = readMcpServers().filter((s) => s.enabled);
  if (enabledServers.length === 0) return;
  for (const server of enabledServers.slice(0, MAX_ACTIVE_MCP_SERVERS)) {
    const cached = toolsCache.get(server.id);
    const cacheTtl = getMcpCacheTtlMs(server, cached?.result.ok);
    if (cached && Date.now() - cached.fetchedAt < cacheTtl) continue;
    if (inspectInFlight.has(server.id)) continue;
    void inspectMcpServer(server, false).catch(() => {});
  }
}

/**
 * Loads tool schemas and official server `instructions` from all currently enabled MCP servers
 * in parallel.
 * - `maxWaitMs === 0`: true 0ms non-blocking mode (returns cached tools immediately and warms cold servers in background).
 * - `maxWaitMs > 0`: waits at most `maxWaitMs` for cold servers, then defers slow ones to background warm-up.
 * - `maxWaitMs < 0`: waits unbounded for full inspection (used by explicit diagnostics/tests).
 */
export async function loadActiveMcpToolBindings(options?: {
  maxWaitMs?: number;
}): Promise<ActiveMcpToolBinding[]> {
  const enabledServers = readMcpServers().filter((s) => s.enabled);
  if (enabledServers.length === 0) return [];

  const maxWaitMs = options?.maxWaitMs ?? 1_800;

  const inspections = await Promise.all(
    enabledServers.slice(0, MAX_ACTIVE_MCP_SERVERS).map(async (server) => {
      const cached = toolsCache.get(server.id);
      const cacheTtl = getMcpCacheTtlMs(server, cached?.result.ok);
      if (cached && Date.now() - cached.fetchedAt < cacheTtl) {
        return { server, result: cached.result };
      }

      const inspectPromise = inspectMcpServer(server, false);

      // True 0ms non-blocking mode: trigger background warm-up, never block this turn!
      if (maxWaitMs === 0) {
        void inspectPromise.catch(() => {});
        return {
          server,
          result: {
            serverId: server.id,
            ok: false,
            tools: [],
            latencyMs: 0,
            error: `Warming MCP server (${server.name}) in background`,
          } as McpInspectionResult,
        };
      }

      if (maxWaitMs < 0) {
        return { server, result: await inspectPromise };
      }

      let timer: ReturnType<typeof setTimeout> | null = null;
      const budgetResult = await Promise.race([
        inspectPromise,
        new Promise<McpInspectionResult>((resolve) => {
          timer = setTimeout(() => {
            resolve({
              serverId: server.id,
              ok: false,
              tools: [],
              latencyMs: maxWaitMs,
              error: `Deferred slow MCP server (${server.name}) to background warm-up`,
            });
          }, maxWaitMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return { server, result: budgetResult };
    })
  );

  const bindings: ActiveMcpToolBinding[] = [];
  const usedNames = new Set<string>();

  for (const { server, result } of inspections) {
    if (!result.ok) continue;
    for (const tool of result.tools.slice(0, MAX_MCP_TOOLS_PER_SERVER)) {
      let fnName = buildMcpFunctionName(server.id, tool.name);
      let suffix = 2;
      while (usedNames.has(fnName)) {
        fnName = `${fnName.slice(0, 60)}_${suffix++}`;
      }
      usedNames.add(fnName);
      bindings.push({
        functionName: fnName,
        server,
        tool,
        ...(result.instructions ? { serverInstructions: result.instructions } : {}),
      });
      if (bindings.length >= MAX_TOTAL_MCP_TOOLS) return bindings;
    }
  }

  return bindings;
}

export function getCachedMcpStatusMap(): Record<string, McpInspectionResult> {
  const out: Record<string, McpInspectionResult> = {};
  for (const [id, entry] of toolsCache.entries()) {
    out[id] = entry.result;
  }
  return out;
}

export function getActiveStdioMcpSessionCount(): number {
  let count = 0;
  for (const s of stdioSessions.values()) {
    if (!s.closed) count++;
  }
  return count;
}
