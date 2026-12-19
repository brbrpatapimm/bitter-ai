import { isOneOf, readTrimmedString, readOptionalNumber, readOptionalString } from "@/lib/chat/tools/arguments";
import { buildDependencyGraph } from "@/lib/code-intel";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleLspQuery(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    preExecutedLspQuery,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const rawAct = String(args.action ?? "definition");
  const action: "definition" | "references" | "hover" | "diagnostics" =
    isOneOf(rawAct, ["references", "hover", "diagnostics"])
      ? rawAct
      : "definition";
  const targetPath = String(args.path ?? "").trim();
  const sym = readTrimmedString(args.symbol);
  const res = canUseLocalFs
    ? (preExecutedLspQuery.get(call.id) ??
      (await queryLspSymbol({
        cwd: toolTurn.currentLocalCwd,
        action,
        filePath: targetPath,
        line: readOptionalNumber(args.line),
        column: readOptionalNumber(args.column),
        symbol: sym,
      })))
    : {
        ok: false,
        engine: "ast-fallback" as const,
        action,
        file: targetPath,
        durationMs: 0,
        error: "Requires local desktop mode.",
      };
  send("tool_call", {
    name: "lsp_query",
    path: `${action}: ${sym || targetPath}`,
    count: res.locations?.length ?? res.diagnostics?.length ?? 0,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export function handleSemanticCodeSearch(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedSemanticSearch,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const q = String(args.query ?? "").trim();
  const subpath = readOptionalString(args.subpath);
  const limit = typeof args.limit === "number" ? args.limit : 8;
  const res = canUseLocalFs
    ? (preExecutedSemanticSearch.get(call.id) ??
      semanticCodeSearch(toolTurn.currentLocalCwd, q, { subpath, limit }))
    : {
        ok: false,
        query: q,
        expandedConcepts: [],
        matches: [],
        stats: { totalChunks: 0, indexedNow: 0, durationMs: 0 },
        error: "Requires local desktop mode.",
      };
  send("tool_call", {
    name: "semantic_code_search",
    path: q.slice(0, 60),
    count: res.matches.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export function handleGetDependencyGraph(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedDepGraph,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const focusFile =
    readOptionalString(args.focus_file);
  const res = canUseLocalFs
    ? (preExecutedDepGraph.get(call.id) ??
      buildDependencyGraph(toolTurn.currentLocalCwd, focusFile))
    : { root: "", totalFiles: 0, totalEdges: 0, topHubs: [], circularDeps: [] };
  send("tool_call", {
    name: "get_dependency_graph",
    path: focusFile || `${res.totalFiles} files`,
    count: res.totalEdges,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export async function handleLspDiagnostics(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    preExecutedLspDiag,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const targetPath = String(args.path ?? "").trim();
  const res = canUseLocalFs
    ? (preExecutedLspDiag.get(call.id) ??
      (await getFileDiagnostics(targetPath, toolTurn.currentLocalCwd)))
    : {
        ok: false,
        language: "unknown",
        diagnostics: [],
        summary: "LSP diagnostics require local desktop workspace mode.",
      };
  send("tool_call", {
    name: "lsp_diagnostics",
    path: targetPath,
    count: res.diagnostics.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}
