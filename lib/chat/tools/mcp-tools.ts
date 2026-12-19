import { readOptionalString } from "@/lib/chat/tools/arguments";
import type OpenAI from "openai";
import { callMcpServerTool } from "@/lib/mcp-client";
import { resolveLazyMcpToolSchemas } from "@/lib/token-optimizer";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleLoadMcpTools(
  context: Pick<
    ToolExecutionContext,
    | "activeMcpBindings" | "args" | "call" | "chatMessages" | "loadedLazyMcpTools"
    | "mcpBindingMap" | "send" | "toolsUsed"
  >,
): ToolExecutionResult {
  const {
    args,
    activeMcpBindings,
    mcpBindingMap,
    loadedLazyMcpTools,
    toolsUsed,
    send,
    chatMessages,
    call,
   } = context;
  const serverFilter = readOptionalString(args.server);
  const queryFilter = readOptionalString(args.query);
  const resolved = resolveLazyMcpToolSchemas(activeMcpBindings, {
    server: serverFilter,
    query: queryFilter,
  });
  for (const t of resolved.tools) {
    const binding = mcpBindingMap.get(t.name);
    if (binding && !loadedLazyMcpTools.has(t.name)) {
      loadedLazyMcpTools.set(t.name, {
        type: "function",
        function: {
          name: binding.functionName,
          description: `[MCP: ${binding.server.name}] ${binding.tool.description}`.slice(0, 260),
          parameters: t.parameters as OpenAI.FunctionParameters,
        },
      });
    }
  }
  toolsUsed.push("load_mcp_tools");
  send("tool_call", {
    name: "load_mcp_tools",
    path: serverFilter || queryFilter || "all",
    count: resolved.tools.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(resolved),
  });
}

export async function handleMcpTool(
  context: Pick<
    ToolExecutionContext,
    "args" | "call" | "chatMessages" | "mcpBindingMap" | "preExecutedMcp" | "send"
  >,
): Promise<ToolExecutionResult> {
  const {
    mcpBindingMap,
    call,
    preExecutedMcp,
    args,
    send,
    chatMessages,
   } = context;
  const binding = mcpBindingMap.get(call.name)!;
  const mcpRes =
    preExecutedMcp.get(call.id) ??
    (await callMcpServerTool(
      binding.server,
      binding.tool.name,
      args,
      binding.tool.inputSchema
    ));
  send("tool_call", {
    name: "mcp_tool",
    path: `${binding.server.name} / ${binding.tool.name}`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: mcpRes.ok
      ? mcpRes.output
      : JSON.stringify({
          error: mcpRes.error || "MCP tool execution failed",
          output: mcpRes.output,
        }),
  });
}

export function handleUnknownTool(context: Pick<ToolExecutionContext, "call" | "chatMessages">): ToolExecutionResult {
  const { chatMessages, call } = context;
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: `Unknown tool: ${call.name}`,
  });
}
