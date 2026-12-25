import { NextResponse } from "next/server";
import { BITTER_APP_VERSION } from "@/lib/app-version";
import { getDefaultLocalCwd } from "@/lib/local-fs";
import { recordMcpActivityFinish, recordMcpActivityStart } from "@/lib/mcp-server/activity-log";
import { isLoopbackMcpRequest } from "@/lib/mcp-server/request-guard";
import {
  BITTER_MCP_TOOLS,
  DEFAULT_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@/lib/mcp-server/tool-definitions";
import { dispatchBitterMcpTool } from "@/lib/mcp-server/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function rpcOk(id: unknown, result: unknown) {
  return NextResponse.json({ jsonrpc: "2.0", id: id ?? null, result }, { headers: { "Cache-Control": "no-store" } });
}

function rpcError(id: unknown, code: number, message: string, status = 200) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: Request) {
  if (!isLoopbackMcpRequest(request)) {
    return NextResponse.json(
      { error: "Bitter AI MCP Server is restricted to local loopback connections." },
      { status: 403 }
    );
  }
  const accept = (request.headers.get("accept") || "").toLowerCase();
  if (accept.includes("text/event-stream") && !accept.includes("application/json")) {
    return new NextResponse(null, { status: 405, headers: { Allow: "POST, DELETE, OPTIONS" } });
  }
  return NextResponse.json({
    name: "bitter-ai",
    version: BITTER_APP_VERSION,
    protocol: "MCP Streamable HTTP (JSON-RPC 2.0)",
    protocolVersion: DEFAULT_PROTOCOL_VERSION,
    toolCount: BITTER_MCP_TOOLS.length,
    tools: BITTER_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  });
}

export async function DELETE(request: Request) {
  if (!isLoopbackMcpRequest(request)) return new NextResponse(null, { status: 403 });
  return new NextResponse(null, { status: 204 });
}

function handleInitialize(id: unknown, params?: Record<string, unknown>) {
  const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
  const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : DEFAULT_PROTOCOL_VERSION;
  return rpcOk(id, {
    protocolVersion: negotiated,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "bitter-ai", version: BITTER_APP_VERSION },
    instructions:
      "Bitter AI local desktop agent MCP server. Exposes local filesystem, safe command execution, live web search, webpage scraping, and Bitter AI skills tools.",
  });
}

async function handleToolCall(
  id: unknown,
  params: Record<string, unknown> | undefined,
  request: Request
) {
  const toolName = String(params?.name ?? "");
  const args = (params?.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
  const textResult = (payload: unknown, isError = false) =>
    rpcOk(id, {
      content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
      ...(isError ? { isError: true } : {}),
    });

  const started = recordMcpActivityStart(toolName, args);
  try {
    const outcome = await dispatchBitterMcpTool(toolName, args, getDefaultLocalCwd(), request);
    if (!outcome) {
      recordMcpActivityFinish(started, { ok: false, error: `Unknown tool: ${toolName}` });
      return rpcError(id, -32602, `Unknown tool: ${toolName}`);
    }
    recordMcpActivityFinish(started, { ok: !outcome.isError, payload: outcome.payload });
    return textResult(outcome.payload, Boolean(outcome.isError));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Tool execution failed";
    recordMcpActivityFinish(started, { ok: false, error: msg });
    return textResult({ error: msg }, true);
  }
}

const STATIC_RPC_RESULTS: Record<string, () => unknown> = {
  ping: () => ({}),
  "resources/list": () => ({ resources: [] }),
  "prompts/list": () => ({ prompts: [] }),
  "tools/list": () => ({ tools: BITTER_MCP_TOOLS }),
};

export async function POST(request: Request) {
  if (!isLoopbackMcpRequest(request)) {
    return rpcError(null, -32001, "Bitter AI MCP Server only accepts local loopback requests.", 403);
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return rpcError(null, -32600, "Content-Type must be application/json", 415);
  }

  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return rpcError(null, -32700, "Parse error: invalid JSON", 400);
  }

  const { id, method, params } = body;
  if (!method) return rpcError(id, -32600, "Invalid Request: missing method", 400);
  if (method === "initialize") return handleInitialize(id, params);
  if (method.startsWith("notifications/")) return new NextResponse(null, { status: 202 });
  if (method in STATIC_RPC_RESULTS) return rpcOk(id, STATIC_RPC_RESULTS[method]());
  if (method === "tools/call") return handleToolCall(id, params, request);

  return rpcError(id, -32601, `Method not found: ${method}`);
}
