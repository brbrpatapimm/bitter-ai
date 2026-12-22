import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";

export interface SymbolIdentityInput {
  root: string;
  packageName?: string | null;
  file: string;
  startLine: number;
  endLine: number;
  kind: string;
  versionHash: string;
}

export interface CanonicalSymbolIdentity {
  id: string;
  root: string;
  packageName: string;
  file: string;
  startLine: number;
  endLine: number;
  kind: string;
  versionHash: string;
}

export function derivePackageName(relFile: string): string {
  const norm = relFile.replace(/\\/g, "/").replace(/^\.?\//, "");
  const m = /^(packages|apps)\/([^/]+)\//i.exec(norm);
  if (m) return `${m[1].toLowerCase()}/${m[2]}`;
  return "root";
}

export function buildCanonicalSymbolId(input: SymbolIdentityInput): CanonicalSymbolIdentity {
  const normRoot = path.resolve(input.root).replace(/\\/g, "/");
  const normFile = input.file.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  const pkg = input.packageName?.trim() || derivePackageName(normFile);
  const startLine = Math.max(1, Math.floor(input.startLine));
  const endLine = Math.max(startLine, Math.floor(input.endLine));
  const kind = input.kind.trim().toLowerCase() || "unknown";
  const versionHash = input.versionHash.trim();
  const payload = `${normRoot}|${pkg}|${normFile}|${startLine}-${endLine}|${kind}|${versionHash}`;
  const digest = crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
  return {
    id: `sym_${digest}`,
    root: normRoot,
    packageName: pkg,
    file: normFile,
    startLine,
    endLine,
    kind,
    versionHash,
  };
}

export interface RangeVerificationResult {
  valid: boolean;
  reason: string | null;
  currentContentHash?: string;
  snippet?: string;
}

/**
 * Re-verifies a symbol's line range and optional content hash against live disk
 * bytes before displaying or accepting it as a refactor target.
 */
export function verifySymbolRangeAgainstDisk(params: {
  cwd: string;
  file: string;
  startLine: number;
  endLine?: number;
  expectedSymbol?: string;
  expectedContentHash?: string;
}): RangeVerificationResult {
  const abs = resolveLocalPath(params.file, params.cwd);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    return { valid: false, reason: "file_missing" };
  }
  const buf = fs.readFileSync(abs);
  const currentContentHash = crypto.createHash("sha256").update(buf).digest("hex");
  if (
    params.expectedContentHash &&
    currentContentHash !== params.expectedContentHash &&
    !currentContentHash.startsWith(params.expectedContentHash)
  ) {
    return {
      valid: false,
      reason: "content_hash_mismatch",
      currentContentHash,
    };
  }
  const lines = buf.toString("utf8").split(/\r?\n/);
  const start = Math.floor(params.startLine);
  const end = Math.floor(params.endLine ?? params.startLine);
  if (start < 1 || end < start || end > lines.length) {
    return {
      valid: false,
      reason: "line_range_out_of_bounds",
      currentContentHash,
    };
  }
  const snippet = lines.slice(start - 1, end).join("\n");
  if (params.expectedSymbol && !snippet.includes(params.expectedSymbol)) {
    return {
      valid: false,
      reason: "symbol_missing_in_range",
      currentContentHash,
      snippet,
    };
  }
  return {
    valid: true,
    reason: null,
    currentContentHash,
    snippet,
  };
}

export function describeSemanticCapability(filePath: string): {
  level: "semantic" | "ast_only" | "textual_only";
  completeCallersGuaranteed: boolean;
  note: string;
} {
  const ext = path.extname(filePath).toLowerCase();
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    return {
      level: "semantic",
      completeCallersGuaranteed: true,
      note: "TypeScript language service resolves aliases, barrels, overloads, and cross-package types.",
    };
  }
  if ([".py", ".rs", ".go", ".java", ".kt"].includes(ext)) {
    return {
      level: "ast_only",
      completeCallersGuaranteed: false,
      note: "Structural AST / optional stdio LSP; verify completeness when LSP is unavailable.",
    };
  }
  return {
    level: "textual_only",
    completeCallersGuaranteed: false,
    note: `No semantic parser for '${ext || "unknown"}'; results are textual hints only and not exhaustive.`,
  };
}
