import { runWebSearch, scrapeWebUrl } from "@/lib/web-tools";
import { buildDependencyGraph, findSymbolInWorkspace, searchCodeInWorkspace } from "@/lib/code-intel";
import { findSymbolCallers, generateRepoMap, readSymbolSource } from "@/lib/code-graph";
import { generateVisualAsset } from "@/lib/web-preview";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import { runGitInspect } from "@/lib/project-intel";
import { callMcpServerTool } from "@/lib/mcp-client";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";
import { listLocalEntries, readLocalFile } from "@/lib/local-fs";

export function createParallelToolResults() {
  const preExecutedWebSearch = new Map<
    string,
    Awaited<ReturnType<typeof runWebSearch>>
  >();
  const preExecutedScrapeUrl = new Map<
    string,
    Awaited<ReturnType<typeof scrapeWebUrl>>
  >();
  const preExecutedMcp = new Map<
    string,
    Awaited<ReturnType<typeof callMcpServerTool>>
  >();
  const preExecutedGenerateImage = new Map<
    string,
    Awaited<ReturnType<typeof generateVisualAsset>>
  >();
  const preExecutedReadFile = new Map<
    string,
    ReturnType<typeof readLocalFile>
  >();
  const preExecutedListFiles = new Map<
    string,
    ReturnType<typeof listLocalEntries>
  >();
  const preExecutedSearchCode = new Map<
    string,
    ReturnType<typeof searchCodeInWorkspace>
  >();
  const preExecutedFindSymbol = new Map<
    string,
    ReturnType<typeof findSymbolInWorkspace>
  >();
  const preExecutedDepGraph = new Map<
    string,
    ReturnType<typeof buildDependencyGraph>
  >();
  const preExecutedRepoMap = new Map<
    string,
    ReturnType<typeof generateRepoMap>
  >();
  const preExecutedFindCallers = new Map<
    string,
    ReturnType<typeof findSymbolCallers>
  >();
  const preExecutedReadSymbol = new Map<
    string,
    ReturnType<typeof readSymbolSource>
  >();
  const preExecutedLspQuery = new Map<
    string,
    Awaited<ReturnType<typeof queryLspSymbol>>
  >();
  const preExecutedSemanticSearch = new Map<
    string,
    ReturnType<typeof semanticCodeSearch>
  >();
  const preExecutedGitInspect = new Map<
    string,
    Awaited<ReturnType<typeof runGitInspect>>
  >();
  const preExecutedLspDiag = new Map<
    string,
    Awaited<ReturnType<typeof getFileDiagnostics>>
  >();
  return { preExecutedWebSearch, preExecutedScrapeUrl, preExecutedMcp, preExecutedGenerateImage, preExecutedReadFile, preExecutedListFiles, preExecutedSearchCode, preExecutedFindSymbol, preExecutedDepGraph, preExecutedRepoMap, preExecutedFindCallers, preExecutedReadSymbol, preExecutedLspQuery, preExecutedSemanticSearch, preExecutedGitInspect, preExecutedLspDiag };
}

export type ParallelToolResults = ReturnType<typeof createParallelToolResults>;
