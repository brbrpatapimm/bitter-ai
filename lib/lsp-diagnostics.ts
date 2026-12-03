import "server-only";

import fs from "node:fs";
import path from "node:path";
import { executeLocalShellCommand, resolveLocalPath } from "@/lib/local-fs";

export interface DiagnosticItem {
  file: string;
  line: number;
  col: number;
  severity: "error" | "warning";
  code?: string;
  message: string;
  source: string;
}

export interface FileDiagnosticsResult {
  ok: boolean;
  language: string;
  diagnostics: DiagnosticItem[];
  summary: string;
}

const TSC_CACHE_TTL_MS = 4000;
const tscWorkspaceCache = new Map<
  string,
  { timestampMs: number; diagnostics: DiagnosticItem[] }
>();

/**
 * Parses `tsc --noEmit` diagnostics in both `file(line,col): severity TScode: msg`
 * and `file:line:col - severity TScode: msg` formats.
 */
export function parseTscDiagnostics(output: string, cwd: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const lines = output.split(/\r?\n/);

  const parenRe = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;
  const colonRe = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning)\s+(TS\d+):\s+(.+)$/;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const match = parenRe.exec(trimmed) ?? colonRe.exec(trimmed);
    if (!match) continue;

    const rawFile = match[1].trim();
    const resolvedFile = path.isAbsolute(rawFile)
      ? path.normalize(rawFile)
      : path.resolve(cwd, rawFile);

    items.push({
      file: resolvedFile,
      line: Number(match[2]) || 1,
      col: Number(match[3]) || 1,
      severity: match[4] === "warning" ? "warning" : "error",
      code: match[5],
      message: match[6].trim(),
      source: "tsc",
    });
  }

  return items;
}

/**
 * Parses `cargo check --message-format=short` diagnostics.
 */
export function parseCargoDiagnostics(output: string, cwd: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const lines = output.split(/\r?\n/);
  const cargoRe = /^(.+?):(\d+):(\d+):\s+(error|warning)(?:\[(E\d+)\])?:\s+(.+)$/i;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = cargoRe.exec(trimmed);
    if (!match) continue;

    const rawFile = match[1].trim();
    const resolvedFile = path.isAbsolute(rawFile)
      ? path.normalize(rawFile)
      : path.resolve(cwd, rawFile);

    items.push({
      file: resolvedFile,
      line: Number(match[2]) || 1,
      col: Number(match[3]) || 1,
      severity: match[4].toLowerCase() === "warning" ? "warning" : "error",
      ...(match[5] ? { code: match[5] } : {}),
      message: match[6].trim(),
      source: "cargo",
    });
  }

  return items;
}

/**
 * Parses `python -m py_compile` traceback syntax errors.
 */
export function parsePythonDiagnostics(output: string, filePath: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const lineMatch = /File\s+"([^"]+)",\s+line\s+(\d+)/i.exec(output);
  const errMatch = /(SyntaxError|IndentationError|TabError):\s+(.+)/i.exec(output);

  if (lineMatch || errMatch) {
    items.push({
      file: lineMatch?.[1] ? path.resolve(lineMatch[1]) : path.resolve(filePath),
      line: lineMatch?.[2] ? Number(lineMatch[2]) : 1,
      col: 1,
      severity: "error",
      code: errMatch?.[1] ?? "SyntaxError",
      message: errMatch?.[2]?.trim() ?? output.trim().split(/\r?\n/).slice(-1)[0] ?? "Python syntax error",
      source: "python",
    });
  }

  return items;
}

function parseJsonSyntaxDiagnostic(rawContent: string, resolvedPath: string, err: unknown): DiagnosticItem {
  const msg = err instanceof Error ? err.message : "Invalid JSON syntax";
  let line = 1;
  let col = 1;

  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(msg);
  if (lineColMatch) {
    line = Number(lineColMatch[1]) || 1;
    col = Number(lineColMatch[2]) || 1;
  } else {
    const posMatch = /position\s+(\d+)/i.exec(msg);
    if (posMatch) {
      const pos = Math.min(Number(posMatch[1]) || 0, rawContent.length);
      const prefix = rawContent.slice(0, pos);
      const splitLines = prefix.split(/\r?\n/);
      line = splitLines.length;
      col = (splitLines[splitLines.length - 1]?.length ?? 0) + 1;
    }
  }

  return {
    file: resolvedPath,
    line,
    col,
    severity: "error",
    code: "JSON_SYNTAX",
    message: msg,
    source: "json",
  };
}

function parseGoVetDiagnostics(output: string, cwd: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const goRe = /^(.+?\.go):(\d+):(?:(\d+):)?\s+(.+)$/;
  for (const rawLine of output.split(/\r?\n/)) {
    const m = goRe.exec(rawLine.trim());
    if (!m) continue;
    items.push({
      file: path.isAbsolute(m[1]) ? path.normalize(m[1]) : path.resolve(cwd, m[1]),
      line: Number(m[2]) || 1,
      col: Number(m[3]) || 1,
      severity: "error",
      message: m[4].trim(),
      source: "go-vet",
    });
  }
  return items;
}

/**
 * Runs fast language-appropriate compiler/syntax diagnostics for a modified file.
 * Never throws on missing toolchains.
 */
export async function getFileDiagnostics(
  filePath: string,
  cwd: string
): Promise<FileDiagnosticsResult> {
  const resolvedPath = resolveLocalPath(filePath, cwd);
  const ext = path.extname(resolvedPath).toLowerCase();

  if (ext === ".json") {
    try {
      const raw = fs.readFileSync(resolvedPath, "utf8");
      JSON.parse(raw);
      return {
        ok: true,
        language: "json",
        diagnostics: [],
        summary: "No JSON syntax errors.",
      };
    } catch (err) {
      const raw = fs.existsSync(resolvedPath) ? fs.readFileSync(resolvedPath, "utf8") : "";
      const diag = parseJsonSyntaxDiagnostic(raw, resolvedPath, err);
      return {
        ok: false,
        language: "json",
        diagnostics: [diag],
        summary: `${path.basename(resolvedPath)}:${diag.line}:${diag.col} ${diag.message}`,
      };
    }
  }

  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx"].includes(ext)) {
    const resolvedCwd = path.resolve(cwd);
    if (!fs.existsSync(path.join(resolvedCwd, "tsconfig.json"))) {
      return {
        ok: true,
        language: "typescript",
        diagnostics: [],
        summary: "No tsconfig.json in active directory.",
      };
    }

    const hasLocalTsc =
      fs.existsSync(path.join(resolvedCwd, "node_modules", ".bin", "tsc")) ||
      fs.existsSync(path.join(resolvedCwd, "node_modules", ".bin", "tsc.cmd"));
    if (!hasLocalTsc) {
      return {
        ok: true,
        language: "typescript",
        diagnostics: [],
        summary: "Local TypeScript binary not installed in this folder.",
      };
    }

    const cacheKey = resolvedCwd.toLowerCase();
    const cached = tscWorkspaceCache.get(cacheKey);
    let allDiagnostics: DiagnosticItem[];

    if (cached && Date.now() - cached.timestampMs < TSC_CACHE_TTL_MS) {
      allDiagnostics = cached.diagnostics;
    } else {
      try {
        const res = await executeLocalShellCommand(
          "npx --no-install tsc --noEmit --pretty false",
          resolvedCwd
        );
        allDiagnostics = parseTscDiagnostics(res.output || "", resolvedCwd);
        tscWorkspaceCache.set(cacheKey, {
          timestampMs: Date.now(),
          diagnostics: allDiagnostics,
        });
      } catch {
        return {
          ok: true,
          language: "typescript",
          diagnostics: [],
          summary: "TypeScript compiler unavailable.",
        };
      }
    }

    const targetNorm = resolvedPath.toLowerCase();
    const sameFile = allDiagnostics.filter((d) => d.file.toLowerCase() === targetNorm);
    const prioritized = (sameFile.length > 0 ? sameFile : allDiagnostics).slice(0, 8);
    return {
      ok: prioritized.length === 0,
      language: "typescript",
      diagnostics: prioritized,
      summary:
        prioritized.length === 0
          ? "No TypeScript errors."
          : `${prioritized.length} TypeScript diagnostic(s) found.`,
    };
  }

  if (ext === ".py") {
    try {
      const quoted = resolvedPath.replace(/"/g, '\\"');
      const res = await executeLocalShellCommand(`python -m py_compile "${quoted}"`, cwd);
      if (res.exitCode === 0) {
        return { ok: true, language: "python", diagnostics: [], summary: "No Python syntax errors." };
      }
      const diags = parsePythonDiagnostics(res.output || "", resolvedPath).slice(0, 8);
      return {
        ok: diags.length === 0,
        language: "python",
        diagnostics: diags,
        summary:
          diags.length > 0
            ? `${diags.length} Python syntax diagnostic(s).`
            : "Python compiler check reported an issue.",
      };
    } catch {
      return { ok: true, language: "python", diagnostics: [], summary: "Python compiler unavailable." };
    }
  }

  if (ext === ".rs") {
    try {
      const res = await executeLocalShellCommand("cargo check --message-format=short", cwd);
      const parsed = parseCargoDiagnostics(res.output || "", cwd);
      const targetNorm = resolvedPath.toLowerCase();
      const sameFile = parsed.filter((d) => d.file.toLowerCase() === targetNorm);
      const prioritized = (sameFile.length > 0 ? sameFile : parsed).slice(0, 8);
      return {
        ok: prioritized.filter((d) => d.severity === "error").length === 0,
        language: "rust",
        diagnostics: prioritized,
        summary:
          prioritized.length === 0
            ? "No Cargo diagnostics."
            : `${prioritized.length} Rust diagnostic(s) found.`,
      };
    } catch {
      return { ok: true, language: "rust", diagnostics: [], summary: "Cargo unavailable." };
    }
  }

  if (ext === ".go") {
    try {
      const res = await executeLocalShellCommand("go vet ./...", cwd);
      const parsed = parseGoVetDiagnostics(res.output || "", cwd);
      const targetNorm = resolvedPath.toLowerCase();
      const sameFile = parsed.filter((d) => d.file.toLowerCase() === targetNorm);
      const prioritized = (sameFile.length > 0 ? sameFile : parsed).slice(0, 8);
      return {
        ok: prioritized.length === 0,
        language: "go",
        diagnostics: prioritized,
        summary:
          prioritized.length === 0
            ? "No Go vet diagnostics."
            : `${prioritized.length} Go diagnostic(s) found.`,
      };
    } catch {
      return { ok: true, language: "go", diagnostics: [], summary: "Go toolchain unavailable." };
    }
  }

  return {
    ok: true,
    language: "text",
    diagnostics: [],
    summary: "No compiler diagnostics needed.",
  };
}
