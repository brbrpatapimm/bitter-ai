import { readOptionalString, readOptionalNumber, isOneOf } from "@/lib/chat/tools/arguments";
import { findSymbolCallers, generateRepoMap, readSymbolSource } from "@/lib/code-graph";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import { runGitInspect } from "@/lib/project-intel";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";

import type { ParallelToolInput } from "./parallel-tool-input";

export function scheduleRepoMap(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedRepoMap } = context;
  const focusQuery =
    readOptionalString(cArgs.focus_query);
  const subpath = readOptionalString(cArgs.subpath);
  const maxTokens =
    readOptionalNumber(cArgs.max_tokens);
  parallelTasks.push(async () => {
    preExecutedRepoMap.set(
      c.id,
      generateRepoMap(toolTurn.currentLocalCwd, { focusQuery, subpath, maxTokens })
    );
  });
}

export function scheduleFindCallers(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedFindCallers } = context;
  const sym = String(cArgs.symbol ?? "").trim();
  const fileHint =
    readOptionalString(cArgs.file_hint);
  const limit = readOptionalNumber(cArgs.limit);
  parallelTasks.push(async () => {
    preExecutedFindCallers.set(
      c.id,
      findSymbolCallers(toolTurn.currentLocalCwd, sym, { fileHint, limit })
    );
  });
}

export function scheduleReadSymbol(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedReadSymbol } = context;
  const sym = String(cArgs.symbol ?? "").trim();
  const fileHint =
    readOptionalString(cArgs.file_hint);
  const maxLines =
    readOptionalNumber(cArgs.max_lines);
  parallelTasks.push(async () => {
    preExecutedReadSymbol.set(
      c.id,
      readSymbolSource(toolTurn.currentLocalCwd, sym, { fileHint, maxLines })
    );
  });
}

export function scheduleLspQuery(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedLspQuery } = context;
  const rawAct = String(cArgs.action ?? "definition");
  const action: "definition" | "references" | "hover" | "diagnostics" =
    isOneOf(rawAct, ["references", "hover", "diagnostics"])
      ? rawAct
      : "definition";
  const targetPath = String(cArgs.path ?? "").trim();
  parallelTasks.push(async () => {
    preExecutedLspQuery.set(
      c.id,
      await queryLspSymbol({
        cwd: toolTurn.currentLocalCwd,
        action,
        filePath: targetPath,
        line: readOptionalNumber(cArgs.line),
        column: readOptionalNumber(cArgs.column),
        symbol: readOptionalString(cArgs.symbol),
      })
    );
  });
}

export function scheduleSemanticCodeSearch(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedSemanticSearch } = context;
  const q = String(cArgs.query ?? "").trim();
  const subpath = readOptionalString(cArgs.subpath);
  const limit = readOptionalNumber(cArgs.limit);
  parallelTasks.push(async () => {
    preExecutedSemanticSearch.set(
      c.id,
      semanticCodeSearch(toolTurn.currentLocalCwd, q, { subpath, limit })
    );
  });
}

export function scheduleGitInspect(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedGitInspect } = context;
  const rawMode = String(cArgs.mode ?? "status");
  const mode: "status" | "diff" | "staged" | "log" | "blame" =
    isOneOf(rawMode, ["diff", "staged", "log", "blame"])
      ? rawMode
      : "status";
  const target = readOptionalString(cArgs.target);
  parallelTasks.push(async () => {
    preExecutedGitInspect.set(c.id, await runGitInspect(toolTurn.currentLocalCwd, mode, target));
  });
}

export function scheduleLspDiagnostics(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedLspDiag } = context;
  const targetPath = String(cArgs.path ?? "").trim();
  if (targetPath) {
    parallelTasks.push(async () => {
      preExecutedLspDiag.set(
        c.id,
        await getFileDiagnostics(targetPath, toolTurn.currentLocalCwd)
      );
    });
  }
}
