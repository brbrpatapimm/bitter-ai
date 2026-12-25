import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DiagnosticItem } from "@/lib/lsp-types";

export type TsModule = typeof import("typescript");

export type LspQueryAction = "definition" | "references" | "hover" | "diagnostics";
export type NavigationSource = "lsp" | "ast" | "text-hint";
export type NavigationConfidence = "high" | "medium" | "low";

export interface StdioLspClientLike {
  syncDocument(resolvedFile: string, content: string): string;
  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

export interface LspLocation {
  file: string;
  relPath: string;
  line: number;
  endLine?: number;
  col: number;
  endCol?: number;
  snippet: string;
  isDefinition?: boolean;
  source?: NavigationSource;
  confidence?: NavigationConfidence;
  contentHash?: string;
  writeTargetSafe?: boolean;
}

export interface LspQueryResult {
  ok: boolean;
  engine: "ts-language-service" | "stdio-lsp" | "ast-fallback" | "text-hint";
  source?: NavigationSource;
  confidence?: NavigationConfidence;
  contentHash?: string;
  ambiguous?: boolean;
  clarificationRequired?: boolean;
  clarificationPrompt?: string;
  writeTargetSafe?: boolean;
  fallbackReason?: string;
  staleResponseDiscarded?: boolean;
  action: LspQueryAction;
  file: string;
  durationMs: number;
  symbol?: string;
  hoverType?: string;
  documentation?: string;
  locations?: LspLocation[];
  diagnostics?: DiagnosticItem[];
  crossFileDiagnostics?: DiagnosticItem[];
  error?: string;
}

export function computeContentHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

export function computeFileContentHash(filePath: string): string | undefined {
  try {
    return computeContentHash(fs.readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

export interface TrackedFileSnapshot {
  version: number;
  mtimeMs: number;
  size: number;
  content: string;
}

export interface PersistentTsServiceEntry {
  projectRoot: string;
  tsconfigPath: string | null;
  ts: TsModule;
  service: import("typescript").LanguageService;
  compilerOptions: import("typescript").CompilerOptions;
  rootFiles: Set<string>;
  snapshots: Map<string, TrackedFileSnapshot>;
  lastUsedAt: number;
  lastFileScanAt: number;
}

export const MAX_WARM_TS_SERVICES = 2;
export const TS_SERVICE_IDLE_MS = 6 * 60 * 1000;
export const ROOT_SCAN_REFRESH_MS = 5_000;
export const MAX_CROSS_FILE_CHECK_FILES = 40;

export const STDIO_LSP_SPECS: Record<string, Array<{ bin: string; args: string[]; langId: string }>> = {
  ".py": [
    { bin: "basedpyright-langserver", args: ["--stdio"], langId: "python" },
    { bin: "pyright-langserver", args: ["--stdio"], langId: "python" },
    { bin: "ruff", args: ["server"], langId: "python" },
  ],
  ".rs": [{ bin: "rust-analyzer", args: [], langId: "rust" }],
  ".go": [{ bin: "gopls", args: [], langId: "go" }],
};

export function normalizeFileKey(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

export function getLineSnippet(filePath: string, line1Based: number): string {
  try {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    return (lines[Math.max(0, line1Based - 1)] || "").trim().slice(0, 140);
  } catch {
    return "";
  }
}

function lineForOffset(lineStarts: number[], offset: number): number {
  let l = 1;
  for (let i = 0; i < lineStarts.length; i++) {
    if (lineStarts[i] <= offset) l = i + 1;
    else break;
  }
  return l;
}

function findSymbolOffsetInContent(
  content: string,
  lineStarts: number[],
  sym: string
): { offset: number; line: number; col: number } | null {
  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declRe = new RegExp(`(?:export\\s+)?(?:async\\s+)?(?:function|class|interface|type|enum|const|let|var)\\s+(${escaped})\\b`);
  const declMatch = declRe.exec(content);
  if (declMatch && typeof declMatch.index === "number") {
    const idx = declMatch.index + declMatch[0].lastIndexOf(sym);
    const l = lineForOffset(lineStarts, idx);
    return { offset: idx, line: l, col: idx - lineStarts[l - 1] + 1 };
  }
  const wm = new RegExp(`\\b${escaped}\\b`).exec(content);
  if (wm && typeof wm.index === "number") {
    const l = lineForOffset(lineStarts, wm.index);
    return { offset: wm.index, line: l, col: wm.index - lineStarts[l - 1] + 1 };
  }
  return null;
}

export function resolveOffsetInSource(
  content: string,
  line?: number,
  col?: number,
  symbol?: string
): { offset: number; line: number; col: number } | null {
  const lines = content.split(/\r?\n/);
  const sym = (symbol || "").trim();

  const lineStarts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStarts.push(cursor);
    cursor += lines[i].length;
    if (content[cursor] === "\r" && content[cursor + 1] === "\n") cursor += 2;
    else if (content[cursor] === "\n") cursor += 1;
  }

  if (line && line >= 1 && line <= lines.length && sym) {
    const lineText = lines[line - 1];
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`\\b${escaped}\\b`).exec(lineText);
    const idx = match ? match.index : lineText.indexOf(sym);
    if (idx >= 0) return { offset: lineStarts[line - 1] + idx, line, col: idx + 1 };
  }

  if (line && line >= 1 && line <= lines.length) {
    const safeCol = Math.max(1, Math.min(col ?? 1, Math.max(1, lines[line - 1].length)));
    return { offset: lineStarts[line - 1] + (safeCol - 1), line, col: safeCol };
  }

  return sym ? findSymbolOffsetInContent(content, lineStarts, sym) : null;
}
