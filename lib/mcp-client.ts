import "server-only";
import { spawn } from "child_process";
import { readMcpServers, type McpServerConfig } from "@/lib/mcp-store";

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
  latencyMs: number;
  error?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

const MCP_PROTOCOL_VERSION = "2024-11-05";

// Cache server tool lists for 60s so chat turns stay snappy
interface CachedToolsEntry {
  result: McpInspectionResult;
  fetchedAt: number;
}
const gMcp = globalThis as unknown as {
  __bitterMcpToolsCache?: Map<string, CachedToolsEntry>;
  __bitterMcpInFlight?: Map<string, Promise<McpInspectionResult>>;
};
if (!gMcp.__bitterMcpToolsCache) {
  gMcp.__bitterMcpToolsCache = new Map<string, CachedToolsEntry>();
}
if (!gMcp.__bitterMcpInFlight) {
  gMcp.__bitterMcpInFlight = new Map<string, Promise<McpInspectionResult>>();
}
const toolsCache = gMcp.__bitterMcpToolsCache;
const inspectInFlight = gMcp.__bitterMcpInFlight;
const TOOLS_CACHE_TTL_MS = 15 * 60_000;
const FAILED_CACHE_TTL_MS = 10 * 60_000;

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

export function invalidateMcpToolsCache(serverId?: string): void {
  if (serverId) toolsCache.delete(serverId);
  else toolsCache.clear();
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
  action: (call: (method: string, params?: Record<string, unknown>) => Promise<unknown>) => Promise<T>,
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

  await sendRequest("initialize", {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "bitter-ai", version: "0.1.0" },
  });

  // Best-effort initialized notification
  await sendRequest("notifications/initialized", undefined, true).catch(() => {});

  return await action((method, params) => sendRequest(method, params, false));
}

async function runStdioMcpSequence<T>(
  server: McpServerConfig,
  action: (call: (method: string, params?: Record<string, unknown>) => Promise<unknown>) => Promise<T>,
  timeoutMs = 14_000
): Promise<T> {
  const command = server.command?.trim();
  if (!command) throw new Error("Missing MCP stdio command");

  const args = server.args ?? [];
  const isWin = process.platform === "win32";
  const isDirectWinExe = isWin && /\.exe$/i.test(command);

  const child = isDirectWinExe
    ? spawn(command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          ...(server.env ?? {}),
        },
      })
    : isWin
      ? spawn(
          quoteWindowsArg(command),
          args.map(quoteWindowsArg),
          {
            stdio: ["pipe", "pipe", "pipe"],
            shell: true,
            windowsHide: true,
            env: {
              ...process.env,
              ...(server.env ?? {}),
            },
          }
        )
      : spawn(command, args, {
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
          env: {
            ...process.env,
            ...(server.env ?? {}),
          },
        });

  let stdoutBuf = Buffer.alloc(0);
  let stderrText = "";
  let nextId = 1;
  let closed = false;

  const pending = new Map<
    number,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  const failAll = (reason: string) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  };

  const handleMessage = (rawStr: string) => {
    const trimmed = rawStr.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as JsonRpcResponse;
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        clearTimeout(entry.timer);
        pending.delete(msg.id);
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
    while (stdoutBuf.length > 0) {
      const textView = stdoutBuf.toString("utf8");
      // Support both LSP/Content-Length framing and newline-delimited JSON-RPC
      const clMatch = /^Content-Length:\s*(\d+)\r?\n\r?\n/i.exec(textView);
      if (clMatch) {
        const contentLen = Number.parseInt(clMatch[1], 10);
        const headerByteLen = Buffer.byteLength(clMatch[0], "utf8");
        if (stdoutBuf.length < headerByteLen + contentLen) break;
        const body = stdoutBuf.subarray(headerByteLen, headerByteLen + contentLen).toString("utf8");
        stdoutBuf = stdoutBuf.subarray(headerByteLen + contentLen);
        handleMessage(body);
        continue;
      }

      const nlIdx = stdoutBuf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = stdoutBuf.subarray(0, nlIdx).toString("utf8").replace(/\r$/, "");
      stdoutBuf = stdoutBuf.subarray(nlIdx + 1);
      if (line.trim()) handleMessage(line);
    }
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
    drainStdout();
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    if (stderrText.length < 2000) {
      stderrText += chunk.toString("utf8");
    }
  });

  child.on("error", (err) => {
    closed = true;
    failAll(`Failed to spawn MCP server "${command}": ${err.message}`);
  });

  child.on("exit", (code) => {
    closed = true;
    const hint = stderrText.trim() ? ` (${stderrText.trim().slice(0, 200)})` : "";
    failAll(`MCP process exited with code ${code ?? "null"}${hint}`);
  });

  const sendRequest = (
    method: string,
    params?: Record<string, unknown>,
    isNotification = false
  ): Promise<unknown> => {
    if (closed || !child.stdin?.writable) {
      return Promise.reject(new Error("MCP stdio process is not running"));
    }

    if (isNotification) {
      const msg = JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
      child.stdin.write(`${msg}\n`);
      return Promise.resolve(null);
    }

    const id = nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params ? { params } : {}),
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      pending.set(id, { resolve, reject, timer });
      child.stdin!.write(`${payload}\n`);
    });
  };

  try {
    await sendRequest("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bitter-ai", version: "0.1.0" },
    });
    await sendRequest("notifications/initialized", undefined, true);
    return await action((method, params) => sendRequest(method, params, false));
  } finally {
    try {
      child.stdin?.end();
      child.kill();
      terminateProcessTree(child.pid);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function inspectMcpServer(
  server: McpServerConfig,
  forceRefresh = false
): Promise<McpInspectionResult> {
  const cached = toolsCache.get(server.id);
  const cacheTtl = cached?.result.ok ? TOOLS_CACHE_TTL_MS : FAILED_CACHE_TTL_MS;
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
      const rawTools = await runner(
        server,
        async (call) => {
          const res = (await call("tools/list", {})) as {
            tools?: Array<{
              name: string;
              description?: string;
              inputSchema?: Record<string, unknown>;
            }>;
          };
          return Array.isArray(res?.tools) ? res.tools : [];
        },
        12_000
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
        latencyMs: Date.now() - t0,
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
      return result;
    } catch (err) {
      const result: McpInspectionResult = {
        serverId: server.id,
        ok: false,
        tools: [],
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : "Failed to connect to MCP server",
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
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

export async function callMcpServerTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; output: string; error?: string }> {
  try {
    const runner = server.transport === "http" ? runHttpMcpSequence : runStdioMcpSequence;
    const res = (await runner(
      server,
      async (call) => {
        return await call("tools/call", {
          name: toolName,
          arguments: args,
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
      const clipped =
        joined.length > 24_000 ? joined.slice(0, 24_000) + "\n... (truncated)" : joined;
      return {
        ok: !res.isError,
        output: clipped || "(empty MCP tool output)",
        ...(res.isError ? { error: clipped } : {}),
      };
    }

    const fallbackText = JSON.stringify(res ?? {});
    return {
      ok: true,
      output: fallbackText.length > 24_000 ? fallbackText.slice(0, 24_000) + "\n... (truncated)" : fallbackText,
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
}

export const MAX_ACTIVE_MCP_SERVERS = 12;
export const MAX_MCP_TOOLS_PER_SERVER = 120;
export const MAX_TOTAL_MCP_TOOLS = 240;

/**
 * Loads tool schemas from all currently enabled MCP servers in parallel.
 * Uses cached schemas in 0ms and bounds cold/slow server startup by `maxWaitMs`
 * so chat turns NEVER freeze 12s waiting on a hanging MCP server (slow servers
 * finish warming in the background for the next turn).
 */
export async function loadActiveMcpToolBindings(options?: {
  maxWaitMs?: number;
}): Promise<ActiveMcpToolBinding[]> {
  const enabledServers = readMcpServers().filter((s) => s.enabled);
  if (enabledServers.length === 0) return [];

  const maxWaitMs = options?.maxWaitMs ?? 1_800;

  const inspections = await Promise.all(
    enabledServers.slice(0, MAX_ACTIVE_MCP_SERVERS).map(async (server) => {
      const inspectPromise = inspectMcpServer(server, false);
      if (maxWaitMs <= 0) {
        return { server, result: await inspectPromise };
      }

      const cached = toolsCache.get(server.id);
      const cacheTtl = cached?.result.ok ? TOOLS_CACHE_TTL_MS : FAILED_CACHE_TTL_MS;
      if (cached && Date.now() - cached.fetchedAt < cacheTtl) {
        return { server, result: cached.result };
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
      bindings.push({ functionName: fnName, server, tool });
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
