import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import { findSymbolCallers, readSymbolSource } from "@/lib/code-graph";
import {
  getLineSnippet,
  normalizeFileKey,
  resolveOffsetInSource,
  STDIO_LSP_SPECS,
  TS_SERVICE_IDLE_MS,
  type LspLocation,
  type LspQueryAction,
  type LspQueryResult,
} from "./types";
import {
  disposeIdleTsServices,
  disposeTsServicesForWorkspace,
  getOrCreateTsLanguageService,
  getTsServiceCount,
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

interface QueryParams {
  cwd: string;
  action: LspQueryAction;
  filePath: string;
  line?: number;
  column?: number;
  symbol?: string;
}

function resolveTsSpanLocation(
  program: import("typescript").Program | undefined,
  cwd: string,
  fileName: string,
  start: number,
  isDefinition: boolean
): LspLocation {
  const sf = program?.getSourceFile(fileName);
  const lc = sf ? sf.getLineAndCharacterOfPosition(start) : { line: 0, character: 0 };
  const line1 = lc.line + 1;
  return {
    file: path.resolve(fileName),
    relPath: path.relative(cwd, fileName).replace(/\\/g, "/"),
    line: line1,
    col: lc.character + 1,
    snippet: getLineSnippet(fileName, line1),
    isDefinition,
  };
}

interface TsActionContext {
  entry: NonNullable<ReturnType<typeof getOrCreateTsLanguageService>>;
  params: QueryParams;
  resolved: string;
  relFile: string;
  offset: number;
  startedAt: number;
}

function queryTsHover(ctx: TsActionContext): LspQueryResult {
  const { entry, params, resolved, relFile, offset, startedAt } = ctx;
  const info = entry.service.getQuickInfoAtPosition(resolved, offset);
  const display = info?.displayParts ? entry.ts.displayPartsToString(info.displayParts) : "";
  const docs = info?.documentation ? entry.ts.displayPartsToString(info.documentation) : "";
  return {
    ok: Boolean(display), engine: "ts-language-service", action: "hover", file: relFile,
    durationMs: Date.now() - startedAt, symbol: params.symbol,
    hoverType: display || undefined, documentation: docs || undefined,
    ...(display ? {} : { error: "No type information at requested position." }),
  };
}

function queryTsReferences(ctx: TsActionContext): LspQueryResult {
  const { entry, params, resolved, relFile, offset, startedAt } = ctx;
  const program = entry.service.getProgram();
  const locations: LspLocation[] = [];
  const seen = new Set<string>();
  for (const grp of entry.service.findReferences(resolved, offset) ?? []) {
    for (const r of grp.references) {
      const loc = resolveTsSpanLocation(program, params.cwd, r.fileName, r.textSpan.start, Boolean(r.isDefinition));
      const dedup = `${normalizeFileKey(r.fileName)}:${loc.line}:${loc.col}`;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      locations.push(loc);
    }
  }
  return {
    ok: locations.length > 0, engine: "ts-language-service", action: "references", file: relFile,
    durationMs: Date.now() - startedAt, symbol: params.symbol, locations: locations.slice(0, 60),
    ...(locations.length === 0 ? { error: "No compiler references found." } : {}),
  };
}

function queryTsLanguageService(params: QueryParams, resolved: string, startedAt: number): LspQueryResult | null {
  const entry = getOrCreateTsLanguageService(resolved, params.cwd);
  if (!entry) return null;
  const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

  if (params.action === "diagnostics") {
    const diagRes = getPersistentTsDiagnostics(resolved, params.cwd, { includeCrossFile: true });
    return {
      ok: true, engine: "ts-language-service", action: "diagnostics", file: relFile,
      durationMs: Date.now() - startedAt, diagnostics: diagRes.sameFile, crossFileDiagnostics: diagRes.crossFile,
    };
  }

  const snap = syncSnapshotFromDisk(entry, resolved, false);
  if (!snap) return null;
  const pos = resolveOffsetInSource(snap.content, params.line, params.column, params.symbol);
  if (!pos) {
    return {
      ok: false, engine: "ts-language-service", action: params.action, file: relFile,
      durationMs: Date.now() - startedAt,
      error: `Could not locate symbol/position in ${path.basename(resolved)}. Provide valid 'line' or 'symbol'.`,
    };
  }

  const ctx: TsActionContext = { entry, params, resolved, relFile, offset: pos.offset, startedAt };
  if (params.action === "hover") return queryTsHover(ctx);
  if (params.action === "definition") {
    const program = entry.service.getProgram();
    const def = entry.service.getDefinitionAndBoundSpan(resolved, pos.offset);
    const locations = (def?.definitions ?? []).map((d) =>
      resolveTsSpanLocation(program, params.cwd, d.fileName, d.textSpan.start, true)
    );
    return {
      ok: locations.length > 0, engine: "ts-language-service", action: "definition", file: relFile,
      durationMs: Date.now() - startedAt, symbol: params.symbol, locations: locations.slice(0, 20),
      ...(locations.length === 0 ? { error: "No compiler definition resolved." } : {}),
    };
  }
  return queryTsReferences(ctx);
}

async function queryStdioLsp(params: QueryParams, resolved: string, ext: string, startedAt: number): Promise<LspQueryResult | null> {
  const client = await getStdioLspClient(ext, params.cwd);
  if (!client) return null;
  try {
    const content = fs.readFileSync(resolved, "utf8");
    const pos = resolveOffsetInSource(content, params.line, params.column, params.symbol);
    if (!pos) return null;
    const uri = client.syncDocument(resolved, content);
    const position = { line: pos.line - 1, character: pos.col - 1 };
    const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

    if (params.action === "definition") {
      const locations = parseStdioLspLocations(await client.request("textDocument/definition", { textDocument: { uri }, position }), params.cwd);
      return { ok: locations.length > 0, engine: "stdio-lsp", action: "definition", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol, locations: locations.slice(0, 20) };
    }
    if (params.action === "references") {
      const locations = parseStdioLspLocations(
        await client.request("textDocument/references", { textDocument: { uri }, position, context: { includeDeclaration: true } }),
        params.cwd
      );
      return { ok: locations.length > 0, engine: "stdio-lsp", action: "references", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol, locations: locations.slice(0, 60) };
    }
    if (params.action === "hover") {
      const raw = (await client.request("textDocument/hover", { textDocument: { uri }, position })) as { contents?: unknown } | null;
      const text = typeof raw?.contents === "string"
        ? raw.contents
        : raw?.contents && typeof raw.contents === "object" && "value" in raw.contents
          ? String((raw.contents as { value: unknown }).value)
          : "";
      return { ok: Boolean(text), engine: "stdio-lsp", action: "hover", file: relFile, durationMs: Date.now() - startedAt, symbol: params.symbol, hoverType: text.slice(0, 400) || undefined };
    }
  } catch {
    // Fall through to AST fallback
  }
  return null;
}

function queryAstFallback(params: QueryParams, resolved: string, startedAt: number): LspQueryResult | null {
  const fallbackSym = (params.symbol || "").trim();
  if (!fallbackSym) return null;
  const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

  if (params.action === "definition" || params.action === "hover") {
    const symRes = readSymbolSource(params.cwd, fallbackSym, { fileHint: relFile });
    if (!symRes.ok || !symRes.file) return null;
    const abs = symRes.resolvedPath || path.resolve(params.cwd, symRes.file);
    return {
      ok: true, engine: "ast-fallback", action: params.action, file: relFile, durationMs: Date.now() - startedAt,
      symbol: fallbackSym,
      hoverType: symRes.qualifiedName ? `${symRes.kind || "symbol"} ${symRes.qualifiedName}` : undefined,
      locations: [{ file: abs, relPath: symRes.file, line: symRes.startLine || 1, col: 1, snippet: getLineSnippet(abs, symRes.startLine || 1), isDefinition: true }],
    };
  }
  if (params.action === "references") {
    const callers = findSymbolCallers(params.cwd, fallbackSym, { limit: 50 });
    const locations: LspLocation[] = [
      ...callers.definitions.map((d) => ({ file: path.resolve(params.cwd, d.file), relPath: d.file, line: d.startLine, col: 1, snippet: d.signature, isDefinition: true })),
      ...callers.callers.map((c) => ({ file: path.resolve(params.cwd, c.callerFile), relPath: c.callerFile, line: c.line, col: 1, snippet: c.snippet, isDefinition: false })),
    ];
    return { ok: locations.length > 0, engine: "ast-fallback", action: "references", file: relFile, durationMs: Date.now() - startedAt, symbol: fallbackSym, locations };
  }
  return null;
}

export async function queryLspSymbol(params: QueryParams): Promise<LspQueryResult> {
  const startedAt = Date.now();
  const resolved = resolveLocalPath(params.filePath, params.cwd);
  if (!params.filePath.trim() || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return {
      ok: false, engine: "ast-fallback", action: params.action, file: resolved,
      durationMs: Date.now() - startedAt, error: `File does not exist or is a directory: ${resolved}`,
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const tsRes = queryTsLanguageService(params, resolved, startedAt);
    if (tsRes) return tsRes;
  }

  if (STDIO_LSP_SPECS[ext] && params.action !== "diagnostics") {
    const stdioRes = await queryStdioLsp(params, resolved, ext, startedAt);
    if (stdioRes) return stdioRes;
  }

  const astRes = queryAstFallback(params, resolved, startedAt);
  if (astRes) return astRes;

  return {
    ok: false, engine: "ast-fallback", action: params.action,
    file: path.relative(params.cwd, resolved).replace(/\\/g, "/"),
    durationMs: Date.now() - startedAt,
    error: `LSP unavailable for '${ext}' and no fallback symbol matched.`,
  };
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
