import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  invalidateCodeGraph,
  reindexFileInCodeGraph,
} from "@/lib/code-graph";
import { isIgnoredGeneratedPath } from "@/lib/code-graph/types";
import { queryAstFallback, queryTextHintFallback } from "./fallback";
import {
  computeContentHash,
  computeFileContentHash,
  getLineSnippet,
  normalizeFileKey,
  resolveOffsetInSource,
  STDIO_LSP_SPECS,
  TS_SERVICE_IDLE_MS,
  type LspLocation,
  type LspQueryAction,
  type LspQueryResult,
  type StdioLspClientLike,
} from "./types";
import {
  disposeIdleTsServices,
  disposeTsServicesForWorkspace,
  getOrCreateTsLanguageService,
  getTsServiceCount,
  invalidateTsServiceForWorkspace,
  notifyLspFileChanged,
  syncSnapshotFromDisk,
} from "./ts-service";
import { getPersistentTsDiagnostics } from "./ts-diagnostics";
import {
  disposeIdleStdioClients,
  disposeStdioForWorkspace,
  getStdioClientCount,
  getStdioLspClient,
  parseStdioLspLocations,
} from "./stdio-client";

export interface LspQueryParams {
  cwd: string;
  action: LspQueryAction;
  filePath: string;
  line?: number;
  column?: number;
  symbol?: string;
  timeoutMs?: number;
  baseDataDir?: string;
  disableTsService?: boolean;
  stdioClientOverride?: StdioLspClientLike | null;
}

function resolveTsSpanLocation(
  program: import("typescript").Program | undefined,
  cwd: string,
  fileName: string,
  start: number,
  length: number,
  isDefinition: boolean,
  hashCache: Map<string, string | undefined>
): LspLocation {
  const sf = program?.getSourceFile(fileName);
  const startLc = sf ? sf.getLineAndCharacterOfPosition(start) : { line: 0, character: 0 };
  const endPos = Math.max(start, start + Math.max(0, length));
  const endLc = sf ? sf.getLineAndCharacterOfPosition(endPos) : startLc;
  const line1 = startLc.line + 1;
  const endLine1 = Math.max(line1, endLc.line + 1);
  const abs = path.resolve(fileName);
  if (!hashCache.has(abs)) {
    hashCache.set(abs, sf ? computeContentHash(sf.text) : computeFileContentHash(abs));
  }
  return {
    file: abs,
    relPath: path.relative(cwd, fileName).replace(/\\/g, "/"),
    line: line1,
    endLine: endLine1,
    col: startLc.character + 1,
    endCol: Math.max(1, endLc.character + 1),
    snippet: getLineSnippet(fileName, line1),
    isDefinition,
    source: "lsp",
    confidence: "high",
    contentHash: hashCache.get(abs),
    writeTargetSafe: true,
  };
}

interface TsActionContext {
  entry: NonNullable<ReturnType<typeof getOrCreateTsLanguageService>>;
  params: LspQueryParams;
  resolved: string;
  relFile: string;
  contentHash: string;
  offset: number;
  startedAt: number;
}

function queryTsHover(ctx: TsActionContext): LspQueryResult {
  const { entry, params, resolved, relFile, contentHash, offset, startedAt } = ctx;
  const info = entry.service.getQuickInfoAtPosition(resolved, offset);
  const display = info?.displayParts ? entry.ts.displayPartsToString(info.displayParts) : "";
  const docs = info?.documentation ? entry.ts.displayPartsToString(info.documentation) : "";
  return {
    ok: Boolean(display), engine: "ts-language-service", source: "lsp",
    confidence: display ? "high" : "low", contentHash, writeTargetSafe: Boolean(display),
    action: "hover", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol,
    hoverType: display || undefined, documentation: docs || undefined,
    ...(display ? {} : { error: "No type information at requested position." }),
  };
}

function queryTsReferences(ctx: TsActionContext): LspQueryResult {
  const { entry, params, resolved, relFile, contentHash, offset, startedAt } = ctx;
  const program = entry.service.getProgram();
  const hashCache = new Map<string, string | undefined>();
  const locations: LspLocation[] = [];
  const seen = new Set<string>();
  const cwdNorm = normalizeFileKey(params.cwd);
  for (const grp of entry.service.findReferences(resolved, offset) ?? []) {
    for (const r of grp.references) {
      const refNorm = normalizeFileKey(r.fileName);
      if (refNorm !== cwdNorm && !refNorm.startsWith(`${cwdNorm}/`)) continue;
      const rel = path.relative(params.cwd, r.fileName).replace(/\\/g, "/");
      if (isIgnoredGeneratedPath(rel)) continue;
      const loc = resolveTsSpanLocation(
        program,
        params.cwd,
        r.fileName,
        r.textSpan.start,
        r.textSpan.length,
        Boolean(r.isDefinition),
        hashCache
      );
      const dedup = `${refNorm}:${loc.line}:${loc.col}`;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      locations.push(loc);
    }
  }
  return {
    ok: locations.length > 0, engine: "ts-language-service", source: "lsp",
    confidence: locations.length > 0 ? "high" : "low", contentHash,
    ambiguous: false, clarificationRequired: false, writeTargetSafe: locations.length > 0,
    action: "references", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol,
    locations: locations.slice(0, 60),
    ...(locations.length === 0 ? { error: "No compiler references found." } : {}),
  };
}

function queryTsLanguageService(params: LspQueryParams, resolved: string, startedAt: number): LspQueryResult | null {
  if (params.disableTsService) return null;
  const entry = getOrCreateTsLanguageService(resolved, params.cwd);
  if (!entry) return null;
  const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

  if (params.action === "diagnostics") {
    const diagRes = getPersistentTsDiagnostics(resolved, params.cwd, { includeCrossFile: true });
    return {
      ok: true, engine: "ts-language-service", source: "lsp", confidence: "high",
      contentHash: computeFileContentHash(resolved), writeTargetSafe: true,
      action: "diagnostics", file: relFile,
      durationMs: Date.now() - startedAt, diagnostics: diagRes.sameFile, crossFileDiagnostics: diagRes.crossFile,
    };
  }

  const snap = syncSnapshotFromDisk(entry, resolved, false);
  if (!snap) return null;
  const contentHash = computeContentHash(snap.content);
  const pos = resolveOffsetInSource(snap.content, params.line, params.column, params.symbol);
  if (!pos) {
    return {
      ok: false, engine: "ts-language-service", source: "lsp", confidence: "low",
      contentHash, writeTargetSafe: false, action: params.action, file: relFile,
      durationMs: Date.now() - startedAt,
      error: `Could not locate symbol/position in ${path.basename(resolved)}. Provide valid 'line' or 'symbol'.`,
    };
  }

  const ctx: TsActionContext = { entry, params, resolved, relFile, contentHash, offset: pos.offset, startedAt };
  if (params.action === "hover") return queryTsHover(ctx);
  if (params.action === "definition") {
    const program = entry.service.getProgram();
    const hashCache = new Map<string, string | undefined>();
    const def = entry.service.getDefinitionAndBoundSpan(resolved, pos.offset);
    const locations = (def?.definitions ?? []).map((d) =>
      resolveTsSpanLocation(program, params.cwd, d.fileName, d.textSpan.start, d.textSpan.length, true, hashCache)
    );
    return {
      ok: locations.length > 0, engine: "ts-language-service", source: "lsp",
      confidence: locations.length > 0 ? "high" : "low", contentHash,
      ambiguous: false, clarificationRequired: false, writeTargetSafe: locations.length > 0,
      action: "definition", file: relFile,
      durationMs: Date.now() - startedAt, symbol: params.symbol, locations: locations.slice(0, 20),
      ...(locations.length === 0 ? { error: "No compiler definition resolved." } : {}),
    };
  }
  return queryTsReferences(ctx);
}

async function queryStdioLsp(
  params: LspQueryParams,
  resolved: string,
  ext: string,
  startedAt: number
): Promise<{ result: LspQueryResult | null; fallbackReason?: string; staleResponseDiscarded?: boolean }> {
  const client: StdioLspClientLike | null =
    params.stdioClientOverride !== undefined
      ? params.stdioClientOverride
      : await getStdioLspClient(ext, params.cwd);
  if (!client) {
    return { result: null, fallbackReason: "lsp_unavailable" };
  }
  const timeoutMs = Math.max(50, Math.min(params.timeoutMs ?? 6_000, 30_000));
  try {
    const beforeContent = fs.readFileSync(resolved, "utf8");
    const beforeHash = computeContentHash(beforeContent);
    const pos = resolveOffsetInSource(beforeContent, params.line, params.column, params.symbol);
    if (!pos) return { result: null, fallbackReason: "position_unresolved" };
    const uri = client.syncDocument(resolved, beforeContent);
    const position = { line: pos.line - 1, character: pos.col - 1 };
    const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

    const runWithTimeout = <T,>(promise: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("lsp_timeout")), timeoutMs);
        promise.then(
          (v) => { clearTimeout(timer); resolve(v); },
          (err) => { clearTimeout(timer); reject(err); }
        );
      });

    let rawResp: unknown;
    if (params.action === "definition") {
      rawResp = await runWithTimeout(client.request("textDocument/definition", { textDocument: { uri }, position }, timeoutMs));
    } else if (params.action === "references") {
      rawResp = await runWithTimeout(
        client.request("textDocument/references", { textDocument: { uri }, position, context: { includeDeclaration: true } }, timeoutMs)
      );
    } else if (params.action === "hover") {
      rawResp = await runWithTimeout(client.request("textDocument/hover", { textDocument: { uri }, position }, timeoutMs));
    } else {
      return { result: null, fallbackReason: "unsupported_action" };
    }

    const afterHash = computeFileContentHash(resolved);
    if (!afterHash || afterHash !== beforeHash) {
      return {
        result: null,
        fallbackReason: "stale_after_edit",
        staleResponseDiscarded: true,
      };
    }

    if (params.action === "definition") {
      const locations = parseStdioLspLocations(rawResp, params.cwd).map((loc) => ({ ...loc, isDefinition: true }));
      return {
        result: {
          ok: locations.length > 0, engine: "stdio-lsp", source: "lsp",
          confidence: locations.length > 0 ? "high" : "low", contentHash: beforeHash,
          ambiguous: false, clarificationRequired: false, writeTargetSafe: locations.length > 0,
          action: "definition", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol,
          locations: locations.slice(0, 20),
        },
      };
    }
    if (params.action === "references") {
      const locations = parseStdioLspLocations(rawResp, params.cwd);
      return {
        result: {
          ok: locations.length > 0, engine: "stdio-lsp", source: "lsp",
          confidence: locations.length > 0 ? "high" : "low", contentHash: beforeHash,
          ambiguous: false, clarificationRequired: false, writeTargetSafe: locations.length > 0,
          action: "references", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol,
          locations: locations.slice(0, 60),
        },
      };
    }
    const raw = rawResp as { contents?: unknown } | null;
    const text = typeof raw?.contents === "string"
      ? raw.contents
      : raw?.contents && typeof raw.contents === "object" && "value" in raw.contents
        ? String((raw.contents as { value: unknown }).value)
        : "";
    return {
      result: {
        ok: Boolean(text), engine: "stdio-lsp", source: "lsp",
        confidence: text ? "high" : "low", contentHash: beforeHash, writeTargetSafe: Boolean(text),
        action: "hover", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol,
        hoverType: text.slice(0, 400) || undefined,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const reason = /timed?\s*out|lsp_timeout/i.test(msg) ? "lsp_timeout" : "lsp_dead";
    return { result: null, fallbackReason: reason };
  }
}

export async function queryLspSymbol(params: LspQueryParams): Promise<LspQueryResult> {
  const startedAt = Date.now();
  const resolved = resolveLocalPath(params.filePath, params.cwd);
  if (!params.filePath.trim() || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return {
      ok: false, engine: "ast-fallback", source: "ast", confidence: "low", writeTargetSafe: false,
      action: params.action, file: resolved,
      durationMs: Date.now() - startedAt, error: `File does not exist or is a directory: ${resolved}`,
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const tsRes = queryTsLanguageService(params, resolved, startedAt);
    if (tsRes) return tsRes;
  }

  let fallbackReason: string | undefined;
  let staleResponseDiscarded = false;
  if ((STDIO_LSP_SPECS[ext] || params.stdioClientOverride !== undefined) && params.action !== "diagnostics") {
    const stdio = await queryStdioLsp(params, resolved, ext, startedAt);
    if (stdio.result) return stdio.result;
    fallbackReason = stdio.fallbackReason;
    staleResponseDiscarded = Boolean(stdio.staleResponseDiscarded);
  }

  const astRes = queryAstFallback(params, resolved, startedAt, { fallbackReason, staleResponseDiscarded });
  if (astRes) return astRes;

  const textRes = queryTextHintFallback(params, resolved, startedAt, {
    fallbackReason: fallbackReason ?? "no_parser",
    staleResponseDiscarded,
  });
  if (textRes) return textRes;

  return {
    ok: false, engine: "ast-fallback", source: "ast", confidence: "low", writeTargetSafe: false,
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(staleResponseDiscarded ? { staleResponseDiscarded: true } : {}),
    action: params.action,
    file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
    durationMs: Date.now() - startedAt,
    error: `LSP unavailable for '${ext}' and no fallback symbol matched.`,
  };
}

export function invalidateNavigationForPaths(
  cwd: string,
  filePaths: string[],
  baseDataDir?: string
): void {
  const root = path.resolve(cwd);
  for (const fp of filePaths) {
    try { notifyLspFileChanged(fp, root); } catch { /* ignore */ }
    try { reindexFileInCodeGraph(root, fp, baseDataDir); } catch { /* ignore */ }
  }
  invalidateTsServiceForWorkspace(root);
  invalidateCodeGraph(root, baseDataDir);
}

export function disposeLspForWorkspace(cwd: string): void {
  const normRoot = normalizeFileKey(cwd);
  disposeTsServicesForWorkspace(normRoot);
  disposeStdioForWorkspace(normRoot);
}

export function disposeIdleLspServices(maxIdleMs = TS_SERVICE_IDLE_MS): {
  disposedTs: number;
  disposedStdio: number;
  remainingTs: number;
  remainingStdio: number;
} {
  const { disposedTs, remainingTs } = disposeIdleTsServices(maxIdleMs);
  const disposedStdio = disposeIdleStdioClients(maxIdleMs);
  return { disposedTs, disposedStdio, remainingTs, remainingStdio: getStdioClientCount() };
}

export function getActiveLspCounts(): { tsServices: number; stdioClients: number } {
  return { tsServices: getTsServiceCount(), stdioClients: getStdioClientCount() };
}
