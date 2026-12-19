import { readAliasedValue } from "@/lib/chat/tools/arguments";
import { readOptionalString } from "@/lib/chat/tools/arguments";
import { buildDependencyGraph, findSymbolInWorkspace, searchCodeInWorkspace } from "@/lib/code-intel";
import { listLocalEntries, readLocalFile } from "@/lib/local-fs";

import type { ParallelToolInput } from "./parallel-tool-input";

export function scheduleReadFile(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedReadFile } = context;
  const p = String(
    readAliasedValue(cArgs, ["path", "filePath", "file_path", "filename", "Path"]) ?? ""
  ).trim();
  if (p) {
    parallelTasks.push(async () => {
      preExecutedReadFile.set(c.id, readLocalFile(p, toolTurn.currentLocalCwd));
    });
  }
}

export function scheduleListFiles(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedListFiles } = context;
  const rawDir = readOptionalString(cArgs.path);
  parallelTasks.push(async () => {
    preExecutedListFiles.set(c.id, listLocalEntries(rawDir, toolTurn.currentLocalCwd));
  });
}

export function scheduleSearchCode(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedSearchCode } = context;
  const q = String(cArgs.query ?? "").trim();
  parallelTasks.push(async () => {
    preExecutedSearchCode.set(
      c.id,
      searchCodeInWorkspace(toolTurn.currentLocalCwd, q, {
        subpath: readOptionalString(cArgs.path),
        extension: readOptionalString(cArgs.extension),
        regex: Boolean(cArgs.regex),
      })
    );
  });
}

export function scheduleFindSymbol(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedFindSymbol } = context;
  const sym = String(cArgs.symbol ?? "").trim();
  parallelTasks.push(async () => {
    preExecutedFindSymbol.set(
      c.id,
      findSymbolInWorkspace(
        toolTurn.currentLocalCwd,
        sym,
        readOptionalString(cArgs.path)
      )
    );
  });
}

export function scheduleGetDependencyGraph(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, toolTurn, preExecutedDepGraph } = context;
  const focusFile =
    readOptionalString(cArgs.focus_file);
  parallelTasks.push(async () => {
    preExecutedDepGraph.set(c.id, buildDependencyGraph(toolTurn.currentLocalCwd, focusFile));
  });
}
