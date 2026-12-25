import "server-only";
import { readMcpServers, type McpServerConfig } from "@/lib/mcp-store";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { runHttpMcpSequence } from "./http-transport";
import { inspectInFlight, toolsCache } from "./state";
import { runStdioMcpSequence } from "./stdio-transport";
import {
  appendMcpLog,
  buildMcpFunctionName,
  compactMcpToolOutput,
  getMcpCacheTtlMs,
  LOCAL_FAILED_CACHE_TTL_MS,
  MAX_ACTIVE_MCP_SERVERS,
  MAX_MCP_TOOLS_PER_SERVER,
  MAX_TOTAL_MCP_TOOLS,
  MCP_TOOL_OUTPUT_MAX_CHARS,
  normalizeMcpToolArgs,
  type ActiveMcpToolBinding,
  type McpInspectionResult,
  type McpToolDefinition,
} from "./types";

export async function inspectMcpServer(server: McpServerConfig, forceRefresh = false): Promise<McpInspectionResult> {
  const cached = toolsCache.get(server.id);
  const cacheTtl = getMcpCacheTtlMs(server, cached?.result.ok);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < cacheTtl) return cached.result;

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
            tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
          };
          return { rawTools: Array.isArray(res?.tools) ? res.tools : [], initMeta: meta };
        },
        6_500
      );

      const tools: McpToolDefinition[] = rawTools.map((t) => ({
        name: t.name,
        description: t.description || `Tool ${t.name} from MCP server ${server.name}`,
        inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
      }));

      const result: McpInspectionResult = {
        serverId: server.id, ok: true, tools,
        serverName: initMeta.serverName, protocolVersion: initMeta.protocolVersion, instructions: initMeta.instructions,
        latencyMs: Date.now() - t0,
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
      appendMcpLog("INFO", server.id, `Connected (${server.transport}) in ${result.latencyMs}ms · ${tools.length} tools`);
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Failed to connect to MCP server";
      const prevCached = toolsCache.get(server.id);
      const result: McpInspectionResult = {
        serverId: server.id, ok: false, tools: [], latencyMs: Date.now() - t0, error: errMsg,
      };
      toolsCache.set(server.id, { result, fetchedAt: Date.now() });
      const ttlMs = getMcpCacheTtlMs(server, false);
      const ttlLabel = ttlMs < 60_000 ? `${Math.round(ttlMs / 1000)}s` : `${Math.round(ttlMs / 60_000)}m`;
      const isLocalLoopback = ttlMs === LOCAL_FAILED_CACHE_TTL_MS;
      const wasOfflineSameErr = prevCached && !prevCached.result.ok && prevCached.result.error === errMsg;
      if (!isLocalLoopback || !wasOfflineSameErr) {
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
    if (inspectInFlight.get(server.id) === task) inspectInFlight.delete(server.id);
  });
  return task;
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
      async (call) => call("tools/call", { name: toolName, arguments: effectiveArgs }),
      25_000
    )) as { content?: Array<{ type?: string; text?: string; [k: string]: unknown }>; isError?: boolean };

    if (Array.isArray(res?.content)) {
      const joined = res.content.map((p) => (typeof p.text === "string" ? p.text : JSON.stringify(p))).join("\n\n");
      const clipped = compactMcpToolOutput(joined, MCP_TOOL_OUTPUT_MAX_CHARS);
      return { ok: !res.isError, output: clipped || "(empty MCP tool output)", ...(res.isError ? { error: clipped } : {}) };
    }

    return { ok: true, output: compactMcpToolOutput(JSON.stringify(res ?? {}), MCP_TOOL_OUTPUT_MAX_CHARS) };
  } catch (err) {
    return { ok: false, output: "", error: err instanceof Error ? err.message : "MCP tool call failed" };
  }
}

export function warmActiveMcpServersInBackground(): void {
  const enabledServers = readMcpServers().filter((s) => s.enabled);
  for (const server of enabledServers.slice(0, MAX_ACTIVE_MCP_SERVERS)) {
    const cached = toolsCache.get(server.id);
    if (cached && Date.now() - cached.fetchedAt < getMcpCacheTtlMs(server, cached.result.ok)) continue;
    if (inspectInFlight.has(server.id)) continue;
    void inspectMcpServer(server, false).catch((err) => {
      reportSwallowedError("mcp", `warm_server:${server.id}`, err);
    });
  }
}

async function inspectServerWithBudget(server: McpServerConfig, maxWaitMs: number): Promise<McpInspectionResult> {
  const cached = toolsCache.get(server.id);
  if (cached && Date.now() - cached.fetchedAt < getMcpCacheTtlMs(server, cached.result.ok)) return cached.result;

  const inspectPromise = inspectMcpServer(server, false);
  if (maxWaitMs === 0) {
    void inspectPromise.catch((err) => {
      reportSwallowedError("mcp", `inspect_background:${server.id}`, err);
    });
    return { serverId: server.id, ok: false, tools: [], latencyMs: 0, error: `Warming MCP server (${server.name}) in background` };
  }
  if (maxWaitMs < 0) return await inspectPromise;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const budgetResult = await Promise.race([
    inspectPromise,
    new Promise<McpInspectionResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          serverId: server.id, ok: false, tools: [], latencyMs: maxWaitMs,
          error: `Deferred slow MCP server (${server.name}) to background warm-up`,
        });
      }, maxWaitMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return budgetResult;
}

export async function loadActiveMcpToolBindings(options?: { maxWaitMs?: number }): Promise<ActiveMcpToolBinding[]> {
  const enabledServers = readMcpServers().filter((s) => s.enabled);
  if (enabledServers.length === 0) return [];

  const maxWaitMs = options?.maxWaitMs ?? 1_800;
  const inspections = await Promise.all(
    enabledServers.slice(0, MAX_ACTIVE_MCP_SERVERS).map(async (server) => ({
      server,
      result: await inspectServerWithBudget(server, maxWaitMs),
    }))
  );

  const bindings: ActiveMcpToolBinding[] = [];
  const usedNames = new Set<string>();
  for (const { server, result } of inspections) {
    if (!result.ok) continue;
    for (const tool of result.tools.slice(0, MAX_MCP_TOOLS_PER_SERVER)) {
      let fnName = buildMcpFunctionName(server.id, tool.name);
      let suffix = 2;
      while (usedNames.has(fnName)) fnName = `${fnName.slice(0, 60)}_${suffix++}`;
      usedNames.add(fnName);
      bindings.push({
        functionName: fnName, server, tool,
        ...(result.instructions ? { serverInstructions: result.instructions } : {}),
      });
      if (bindings.length >= MAX_TOTAL_MCP_TOOLS) return bindings;
    }
  }
  return bindings;
}
