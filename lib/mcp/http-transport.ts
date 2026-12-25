import "server-only";
import type { McpServerConfig } from "@/lib/mcp-store";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import {
  extractInitMetadata,
  MCP_PROTOCOL_VERSION,
  type JsonRpcResponse,
  type McpInitMetadata,
} from "./types";

function parseSseOrJsonRpc(text: string, expectedId?: number): JsonRpcResponse | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcResponse | JsonRpcResponse[];
      if (Array.isArray(parsed)) {
        return parsed.find((item) => expectedId === undefined || item.id === expectedId) ?? parsed[0] ?? null;
      }
      return parsed;
    } catch {
      // Fall through to SSE parsing
    }
  }

  let lastValid: JsonRpcResponse | null = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as JsonRpcResponse;
      lastValid = parsed;
      if (expectedId !== undefined && parsed.id === expectedId) return parsed;
    } catch {
      // Ignore malformed SSE lines
    }
  }
  return lastValid;
}

export async function runHttpMcpSequence<T>(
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

  const sendRequest = async (method: string, params?: Record<string, unknown>, isNotification = false): Promise<unknown> => {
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
        method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, cache: "no-store",
      });
      const returnedSession = res.headers.get("mcp-session-id");
      if (returnedSession) sessionId = returnedSession;
      if (isNotification) return null;

      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 220) || res.statusText}`);

      const rpc = parseSseOrJsonRpc(text, id);
      if (!rpc) throw new Error("Empty or non-JSON-RPC response from MCP server");
      if (rpc.error) throw new Error(rpc.error.message || `MCP error ${rpc.error.code ?? ""}`);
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
  await sendRequest("notifications/initialized", undefined, true).catch((err) => {
    reportSwallowedError("mcp_http", "notifications_initialized", err);
  });

  return await action((method, params) => sendRequest(method, params, false), initMeta);
}
