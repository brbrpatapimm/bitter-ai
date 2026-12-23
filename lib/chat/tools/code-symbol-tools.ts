import { readOptionalString, readOptionalNumber } from "@/lib/chat/tools/arguments";
import { findSymbolInWorkspace } from "@/lib/code-intel";
import { findSymbolCallers, generateRepoMap, readSymbolSource } from "@/lib/code-graph";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleFindSymbol(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedFindSymbol,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const sym = String(args.symbol ?? "").trim();
  const res = canUseLocalFs
    ? (preExecutedFindSymbol.get(call.id) ??
      findSymbolInWorkspace(
        toolTurn.currentLocalCwd,
        sym,
        readOptionalString(args.path)
      ))
    : { symbol: sym, definitions: [], references: [], filesScanned: 0, error: "Requires local desktop mode" };
  send("tool_call", {
    name: "find_symbol",
    path: sym,
    count: res.definitions.length + res.references.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export function handleRepoMap(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedRepoMap,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const focusQuery =
    readOptionalString(args.focus_query);
  const subpath = readOptionalString(args.subpath);
  const maxTokens =
    readOptionalNumber(args.max_tokens);
  const res = canUseLocalFs
    ? (preExecutedRepoMap.get(call.id) ??
      generateRepoMap(toolTurn.currentLocalCwd, { focusQuery, subpath, maxTokens }))
    : {
        ok: false,
        root: "",
        stats: { totalFiles: 0, totalSymbols: 0, totalEdges: 0, durationMs: 0 },
        topDirectories: [],
        rankedFiles: [],
        formattedMap: "Requires local desktop mode.",
      };
  send("tool_call", {
    name: "repo_map",
    path: subpath || focusQuery || `${res.stats.totalFiles} files`,
    count: res.stats.totalSymbols,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: res.ok ? res.formattedMap : JSON.stringify(res),
  });
}

export function handleFindCallers(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedFindCallers,
    call,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const sym = String(args.symbol ?? "").trim();
  const fileHint =
    readOptionalString(args.file_hint);
  const limit = readOptionalNumber(args.limit);
  const res = canUseLocalFs
    ? (preExecutedFindCallers.get(call.id) ??
      findSymbolCallers(toolTurn.currentLocalCwd, sym, { fileHint, limit }))
    : {
        ok: false,
        symbol: sym,
        definitions: [],
        callers: [],
        totalCallers: 0,
        stats: { totalFiles: 0, totalSymbols: 0, durationMs: 0 },
        error: "Requires local desktop mode.",
      };
  send("tool_call", {
    name: "find_callers",
    path: sym,
    count: res.definitions.length + res.callers.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export function handleReadSymbol(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    preExecutedReadSymbol,
    call,
    fileTimeTracker,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const sym = String(args.symbol ?? "").trim();
  const fileHint =
    readOptionalString(args.file_hint);
  const maxLines =
    readOptionalNumber(args.max_lines);
  const res = canUseLocalFs
    ? (preExecutedReadSymbol.get(call.id) ??
      readSymbolSource(toolTurn.currentLocalCwd, sym, { fileHint, maxLines }))
    : { ok: false, symbol: sym, error: "Requires local desktop mode." };
  if (res.ok && res.resolvedPath) {
    fileTimeTracker.recordRead(res.resolvedPath);
  }
  send("tool_call", {
    name: "read_symbol",
    path: res.file ? `${res.file}:${res.startLine}-${res.endLine} (${sym})` : sym,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: res.ok
      ? JSON.stringify({
          ok: true,
          file: res.file,
          qualifiedName: res.qualifiedName,
          kind: res.kind,
          lines: `${res.startLine}-${res.endLine}`,
          code: res.code,
          ...(res.source ? { source: res.source } : {}),
          ...(res.confidence ? { confidence: res.confidence } : {}),
          ...(res.contentHash ? { contentHash: res.contentHash } : {}),
          ...(res.symbolId ? { symbolId: res.symbolId } : {}),
          ...(res.packageName ? { packageName: res.packageName } : {}),
          ...(typeof res.verifiedOnDisk === "boolean" ? { verifiedOnDisk: res.verifiedOnDisk } : {}),
          ...(res.staleReason ? { staleReason: res.staleReason } : {}),
          ...(typeof res.nonExhaustive === "boolean" ? { nonExhaustive: res.nonExhaustive } : {}),
          ...(res.semanticCapability ? { semanticCapability: res.semanticCapability } : {}),
          ...(res.readAt ? { readAt: res.readAt } : {}),
          ...(typeof res.reindexedAfterStale === "boolean"
            ? { reindexedAfterStale: res.reindexedAfterStale }
            : {}),
          ...(typeof res.ambiguous === "boolean" ? { ambiguous: res.ambiguous } : {}),
          ...(typeof res.clarificationRequired === "boolean"
            ? { clarificationRequired: res.clarificationRequired }
            : {}),
          ...(res.clarificationPrompt ? { clarificationPrompt: res.clarificationPrompt } : {}),
          ...(typeof res.writeTargetSafe === "boolean"
            ? { writeTargetSafe: res.writeTargetSafe }
            : {}),
          ...(res.otherMatches ? { otherMatches: res.otherMatches } : {}),
        })
      : JSON.stringify(res),
  });
}
