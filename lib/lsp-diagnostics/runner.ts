import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildSanitizedChildEnv, resolveLocalPath } from "@/lib/local-fs";
import { readJsonFileSync, stripUtf8Bom } from "@/lib/local-fs/json-file";
import { getPersistentTsDiagnostics, notifyLspFileChanged } from "@/lib/lsp-engine";
import type { DiagnosticItem, FileDiagnosticsResult } from "@/lib/lsp-types";
import {
  checkHtmlInlineScriptSyntax,
  findNearestFileUp,
  parseCargoDiagnostics,
  parseGoVetDiagnostics,
  parseJsonSyntaxDiagnostic,
  parseNodeSyntaxDiagnostics,
  parsePythonDiagnostics,
  parseTscDiagnostics,
} from "@/lib/lsp-diagnostics/parsers";

const TSC_CACHE_TTL_MS = 4000;
const tscWorkspaceCache = new Map<string, { timestampMs: number; diagnostics: DiagnosticItem[] }>();

export function invalidateDiagnosticsCache(filePath: string, cwd: string): void {
  const resolvedPath = resolveLocalPath(filePath, cwd);
  const resolvedCwd = path.resolve(cwd);
  notifyLspFileChanged(resolvedPath, resolvedCwd);
  tscWorkspaceCache.delete(resolvedCwd.toLowerCase());
  const nearest = findNearestFileUp(path.dirname(resolvedPath), resolvedCwd, "tsconfig.json");
  if (nearest) tscWorkspaceCache.delete(path.dirname(nearest).toLowerCase());
}

interface DirectExecResult {
  exitCode: number;
  output: string;
  spawnFailed: boolean;
}

function execToolDirect(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 15_000
): Promise<DirectExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        args,
        { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env: buildSanitizedChildEnv() },
        (err, stdout, stderr) => {
          const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
          if (!err) return resolve({ exitCode: 0, output: combined, spawnFailed: false });
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "EACCES") {
            return resolve({ exitCode: 127, output: combined || err.message, spawnFailed: true });
          }
          const rawStatus = (err as unknown as { status?: unknown }).status;
          const numericCode =
            typeof rawStatus === "number" ? rawStatus : typeof code === "number" ? code : 1;
          resolve({ exitCode: numericCode || 1, output: combined || err.message, spawnFailed: false });
        }
      );
    } catch (err) {
      resolve({ exitCode: 127, output: err instanceof Error ? err.message : String(err), spawnFailed: true });
    }
  });
}

function checkJsonOrHtml(resolvedPath: string, ext: string, startedAt: number): FileDiagnosticsResult {
  if (ext === ".json") {
    try {
      readJsonFileSync(resolvedPath);
      return { ok: true, language: "json", diagnostics: [], summary: "No JSON syntax errors.", durationMs: Date.now() - startedAt };
    } catch (err) {
      const raw = fs.existsSync(resolvedPath) ? stripUtf8Bom(fs.readFileSync(resolvedPath, "utf8")) : "";
      const diag = parseJsonSyntaxDiagnostic(raw, resolvedPath, err);
      return {
        ok: false, language: "json", diagnostics: [diag],
        summary: `${path.basename(resolvedPath)}:${diag.line}:${diag.col} ${diag.message}`,
        durationMs: Date.now() - startedAt,
      };
    }
  }
  try {
    const diags = checkHtmlInlineScriptSyntax(fs.readFileSync(resolvedPath, "utf8"), resolvedPath).slice(0, 6);
    return {
      ok: diags.length === 0, language: "html", diagnostics: diags,
      summary: diags.length === 0 ? "No inline script syntax errors." : `${diags.length} inline script syntax error(s) in HTML.`,
      durationMs: Date.now() - startedAt,
    };
  } catch {
    return { ok: true, language: "html", diagnostics: [], summary: "HTML check skipped.", durationMs: Date.now() - startedAt };
  }
}

async function checkJsTsDiagnostics(
  resolvedPath: string,
  ext: string,
  cwd: string,
  startedAt: number
): Promise<FileDiagnosticsResult> {
  const resolvedCwd = path.resolve(cwd);
  const isPlainJsFamily = [".js", ".mjs", ".cjs"].includes(ext);
  const nearestTsconfig = findNearestFileUp(path.dirname(resolvedPath), resolvedCwd, "tsconfig.json");

  if (!isPlainJsFamily) {
    const lspDiag = getPersistentTsDiagnostics(resolvedPath, resolvedCwd, { includeCrossFile: true });
    if (lspDiag.available) {
      const combined = [...lspDiag.sameFile, ...lspDiag.crossFile].slice(0, 10);
      const crossCount = lspDiag.crossFile.length;
      return {
        ok: combined.filter((d) => d.severity === "error").length === 0,
        language: "typescript",
        diagnostics: combined,
        summary:
          combined.length === 0
            ? "No TypeScript errors (persistent LSP)."
            : `${combined.length} TypeScript diagnostic(s) via persistent LSP${crossCount > 0 ? ` (${crossCount} cross-file caller error(s))` : ""}.`,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  if (nearestTsconfig && !isPlainJsFamily) {
    const projectRoot = path.dirname(nearestTsconfig);
    const tscJsPath = findNearestFileUp(projectRoot, resolvedCwd, path.join("node_modules", "typescript", "bin", "tsc"));
    if (tscJsPath) {
      const cacheKey = projectRoot.toLowerCase();
      const cached = tscWorkspaceCache.get(cacheKey);
      let allDiagnostics: DiagnosticItem[];
      if (cached && Date.now() - cached.timestampMs < TSC_CACHE_TTL_MS) {
        allDiagnostics = cached.diagnostics;
      } else {
        const res = await execToolDirect(process.execPath, [tscJsPath, "--noEmit", "--pretty", "false"], projectRoot, 20_000);
        if (res.spawnFailed) {
          return { ok: true, language: "typescript", diagnostics: [], summary: "TypeScript compiler unavailable.", durationMs: Date.now() - startedAt };
        }
        allDiagnostics = parseTscDiagnostics(res.output || "", projectRoot);
        tscWorkspaceCache.set(cacheKey, { timestampMs: Date.now(), diagnostics: allDiagnostics });
      }
      const sameFile = allDiagnostics.filter((d) => d.file.toLowerCase() === resolvedPath.toLowerCase());
      const prioritized = (sameFile.length > 0 ? sameFile : allDiagnostics).slice(0, 8);
      return {
        ok: prioritized.length === 0, language: "typescript", diagnostics: prioritized,
        summary: prioritized.length === 0 ? "No TypeScript errors." : `${prioritized.length} TypeScript diagnostic(s) found.`,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  if (isPlainJsFamily) {
    const res = await execToolDirect(process.execPath, ["--check", resolvedPath], path.dirname(resolvedPath), 8_000);
    if (res.spawnFailed || res.exitCode === 0) {
      return { ok: true, language: "javascript", diagnostics: [], summary: "No JavaScript syntax errors.", durationMs: Date.now() - startedAt };
    }
    const diags = parseNodeSyntaxDiagnostics(res.output, resolvedPath).slice(0, 6);
    return {
      ok: diags.length === 0, language: "javascript", diagnostics: diags,
      summary: diags.length > 0 ? `${path.basename(resolvedPath)}:${diags[0].line} ${diags[0].message}` : "JavaScript syntax check reported an issue.",
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    ok: true, language: "typescript", diagnostics: [],
    summary: nearestTsconfig ? "Local TypeScript binary not installed in this folder." : "No tsconfig.json in active directory.",
    durationMs: Date.now() - startedAt,
  };
}

async function checkPythonRustGo(
  resolvedPath: string,
  ext: string,
  cwd: string,
  startedAt: number
): Promise<FileDiagnosticsResult> {
  if (ext === ".py") {
    const res = await execToolDirect("python", ["-m", "py_compile", resolvedPath], path.dirname(resolvedPath), 8_000);
    if (res.spawnFailed || res.exitCode === 0) {
      return {
        ok: true, language: "python", diagnostics: [],
        summary: res.spawnFailed ? "Python compiler unavailable." : "No Python syntax errors.",
        durationMs: Date.now() - startedAt,
      };
    }
    const diags = parsePythonDiagnostics(res.output || "", resolvedPath).slice(0, 8);
    return {
      ok: diags.length === 0, language: "python", diagnostics: diags,
      summary: diags.length > 0 ? `${diags.length} Python syntax diagnostic(s).` : "Python compiler check reported an issue.",
      durationMs: Date.now() - startedAt,
    };
  }

  const isRust = ext === ".rs";
  const res = isRust
    ? await execToolDirect("cargo", ["check", "--message-format=short"], cwd, 25_000)
    : await execToolDirect("go", ["vet", "./..."], cwd, 15_000);
  if (res.spawnFailed) {
    return {
      ok: true, language: isRust ? "rust" : "go", diagnostics: [],
      summary: isRust ? "Cargo unavailable." : "Go toolchain unavailable.",
      durationMs: Date.now() - startedAt,
    };
  }
  const parsed = isRust ? parseCargoDiagnostics(res.output || "", cwd) : parseGoVetDiagnostics(res.output || "", cwd);
  const sameFile = parsed.filter((d) => d.file.toLowerCase() === resolvedPath.toLowerCase());
  const prioritized = (sameFile.length > 0 ? sameFile : parsed).slice(0, 8);
  const ok = isRust ? prioritized.filter((d) => d.severity === "error").length === 0 : prioritized.length === 0;
  return {
    ok, language: isRust ? "rust" : "go", diagnostics: prioritized,
    summary:
      prioritized.length === 0
        ? isRust ? "No Cargo diagnostics." : "No Go vet diagnostics."
        : `${prioritized.length} ${isRust ? "Rust" : "Go"} diagnostic(s) found.`,
    durationMs: Date.now() - startedAt,
  };
}

export async function getFileDiagnostics(filePath: string, cwd: string): Promise<FileDiagnosticsResult> {
  const startedAt = Date.now();
  const resolvedPath = resolveLocalPath(filePath, cwd);
  const ext = path.extname(resolvedPath).toLowerCase();

  if (ext === ".json" || ext === ".html" || ext === ".htm") {
    return checkJsonOrHtml(resolvedPath, ext, startedAt);
  }
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    return checkJsTsDiagnostics(resolvedPath, ext, cwd, startedAt);
  }
  if (ext === ".py" || ext === ".rs" || ext === ".go") {
    return checkPythonRustGo(resolvedPath, ext, cwd, startedAt);
  }
  return { ok: true, language: "text", diagnostics: [], summary: "No compiler diagnostics needed.", durationMs: Date.now() - startedAt };
}
