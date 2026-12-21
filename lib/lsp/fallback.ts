import "server-only";
import fs from "node:fs";
import path from "node:path";
import { findSymbolCallers, readSymbolSource } from "@/lib/code-graph";
import { isIgnoredGeneratedPath, MAX_SINGLE_FILE_BYTES, SKIP_DIRS } from "@/lib/code-graph/types";
import {
  computeContentHash,
  computeFileContentHash,
  getLineSnippet,
  normalizeFileKey,
  type LspLocation,
  type LspQueryResult,
} from "./types";
import type { LspQueryParams } from "./query";

export interface FallbackMeta {
  fallbackReason?: string;
  staleResponseDiscarded?: boolean;
}

export function queryAstFallback(
  params: LspQueryParams,
  resolved: string,
  startedAt: number,
  meta?: FallbackMeta
): LspQueryResult | null {
  const fallbackSym = (params.symbol || "").trim();
  if (!fallbackSym) return null;
  const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");

  if (params.action === "definition" || params.action === "hover") {
    const symRes = readSymbolSource(params.cwd, fallbackSym, {
      fileHint: relFile,
      baseDataDir: params.baseDataDir,
    });
    if (!symRes.ok || !symRes.file) return null;
    const abs = symRes.resolvedPath || path.resolve(params.cwd, symRes.file);
    return {
      ok: true,
      engine: "ast-fallback",
      source: "ast",
      confidence: symRes.confidence ?? "medium",
      contentHash: symRes.contentHash ?? computeFileContentHash(abs),
      ambiguous: Boolean(symRes.ambiguous),
      clarificationRequired: Boolean(symRes.clarificationRequired),
      ...(symRes.clarificationPrompt ? { clarificationPrompt: symRes.clarificationPrompt } : {}),
      writeTargetSafe: Boolean(symRes.writeTargetSafe),
      ...(meta?.fallbackReason ? { fallbackReason: meta.fallbackReason } : {}),
      ...(meta?.staleResponseDiscarded ? { staleResponseDiscarded: true } : {}),
      action: params.action,
      file: relFile,
      durationMs: Date.now() - startedAt,
      symbol: fallbackSym,
      hoverType: symRes.qualifiedName ? `${symRes.kind || "symbol"} ${symRes.qualifiedName}` : undefined,
      locations: [
        {
          file: abs,
          relPath: symRes.file,
          line: symRes.startLine || 1,
          endLine: symRes.endLine || symRes.startLine || 1,
          col: 1,
          endCol: 1,
          snippet: getLineSnippet(abs, symRes.startLine || 1),
          isDefinition: true,
          source: "ast",
          confidence: symRes.confidence ?? "medium",
          contentHash: symRes.contentHash,
          writeTargetSafe: Boolean(symRes.writeTargetSafe),
        },
      ],
    };
  }
  if (params.action === "references") {
    const callers = findSymbolCallers(params.cwd, fallbackSym, {
      fileHint: relFile,
      limit: 50,
      baseDataDir: params.baseDataDir,
    });
    const locations: LspLocation[] = [
      ...callers.definitions.map((d) => ({
        file: path.resolve(params.cwd, d.file),
        relPath: d.file,
        line: d.startLine,
        endLine: d.endLine,
        col: 1,
        endCol: 1,
        snippet: d.signature,
        isDefinition: true,
        source: "ast" as const,
        confidence: d.confidence ?? callers.confidence ?? "medium",
        contentHash: d.contentHash,
        writeTargetSafe: Boolean(d.writeTargetSafe),
      })),
      ...callers.callers.map((c) => ({
        file: path.resolve(params.cwd, c.callerFile),
        relPath: c.callerFile,
        line: c.line,
        endLine: c.line,
        col: 1,
        endCol: 1,
        snippet: c.snippet,
        isDefinition: false,
        source: "ast" as const,
        confidence: c.confidence ?? callers.confidence ?? "medium",
        contentHash: c.contentHash,
        writeTargetSafe: Boolean(c.writeTargetSafe),
      })),
    ];
    if (locations.length === 0) return null;
    return {
      ok: true,
      engine: "ast-fallback",
      source: "ast",
      confidence: callers.confidence ?? "medium",
      contentHash: computeFileContentHash(resolved),
      ambiguous: Boolean(callers.ambiguous),
      clarificationRequired: Boolean(callers.clarificationRequired),
      ...(callers.clarificationPrompt ? { clarificationPrompt: callers.clarificationPrompt } : {}),
      writeTargetSafe: Boolean(callers.writeTargetSafe),
      ...(meta?.fallbackReason ? { fallbackReason: meta.fallbackReason } : {}),
      ...(meta?.staleResponseDiscarded ? { staleResponseDiscarded: true } : {}),
      action: "references",
      file: relFile,
      durationMs: Date.now() - startedAt,
      symbol: fallbackSym,
      locations,
    };
  }
  return null;
}

export function queryTextHintFallback(
  params: LspQueryParams,
  resolved: string,
  startedAt: number,
  meta?: FallbackMeta
): LspQueryResult | null {
  const sym = (params.symbol || "").trim();
  if (!sym || params.action === "diagnostics") return null;
  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`\\b${escaped}\\b`);
  const relFile = path.relative(params.cwd, resolved).replace(/\\/g, "/");
  const root = path.resolve(params.cwd);
  const locations: LspLocation[] = [];
  const visited = new Set<string>();

  const scanFile = (absPath: string) => {
    const key = normalizeFileKey(absPath);
    if (visited.has(key) || locations.length >= 20) return;
    visited.add(key);
    const rel = path.relative(root, absPath).replace(/\\/g, "/");
    if (rel.startsWith("..") || isIgnoredGeneratedPath(rel)) return;
    try {
      const st = fs.statSync(absPath);
      if (!st.isFile() || st.size > MAX_SINGLE_FILE_BYTES) return;
      const content = fs.readFileSync(absPath, "utf8");
      if (content.includes("\u0000")) return;
      const contentHash = computeContentHash(content);
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length && locations.length < 20; i++) {
        const lineText = lines[i];
        const trimmed = lineText.trim();
        if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) continue;
        const m = wordRe.exec(lineText);
        if (!m) continue;
        locations.push({
          file: absPath,
          relPath: rel,
          line: i + 1,
          endLine: i + 1,
          col: m.index + 1,
          endCol: m.index + sym.length + 1,
          snippet: trimmed.slice(0, 140),
          isDefinition: false,
          source: "text-hint",
          confidence: "low",
          contentHash,
          writeTargetSafe: false,
        });
      }
    } catch {
      // Ignore unreadable file
    }
  };

  scanFile(resolved);
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let scannedCount = 1;
  while (stack.length > 0 && locations.length < 20 && scannedCount < 120) {
    const cur = stack.pop()!;
    if (cur.depth > 6) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (locations.length >= 20 || scannedCount >= 120) break;
      const full = path.join(cur.dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name) && !ent.name.startsWith(".")) {
          stack.push({ dir: full, depth: cur.depth + 1 });
        }
      } else if (ent.isFile()) {
        scannedCount += 1;
        scanFile(full);
      }
    }
  }

  if (locations.length === 0) return null;
  return {
    ok: true,
    engine: "text-hint",
    source: "text-hint",
    confidence: "low",
    contentHash: computeFileContentHash(resolved),
    ambiguous: locations.length > 1,
    clarificationRequired: true,
    clarificationPrompt: `Text-hint fallback only (unverified by LSP/AST) for "${sym}". Verify exact target before editing.`,
    writeTargetSafe: false,
    fallbackReason: meta?.fallbackReason ?? "no_parser",
    ...(meta?.staleResponseDiscarded ? { staleResponseDiscarded: true } : {}),
    action: params.action,
    file: relFile,
    durationMs: Date.now() - startedAt,
    symbol: sym,
    locations,
  };
}
