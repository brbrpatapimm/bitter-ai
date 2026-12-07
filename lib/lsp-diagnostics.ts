import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { buildSanitizedChildEnv, resolveLocalPath } from "@/lib/local-fs";
import { getPersistentTsDiagnostics, notifyLspFileChanged } from "@/lib/lsp-engine";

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
  durationMs?: number;
}

const TSC_CACHE_TTL_MS = 4000;
const tscWorkspaceCache = new Map<
  string,
  { timestampMs: number; diagnostics: DiagnosticItem[] }
>();

/**
 * Invalidates cached workspace TypeScript diagnostics for a modified file's
 * project root (and workspace cwd) so the very next inline check after `edit_file`
 * or `write_file` never returns stale pre-edit diagnostics.
 */
export function invalidateDiagnosticsCache(filePath: string, cwd: string): void {
  const resolvedPath = resolveLocalPath(filePath, cwd);
  const resolvedCwd = path.resolve(cwd);
  notifyLspFileChanged(resolvedPath, resolvedCwd);
  tscWorkspaceCache.delete(resolvedCwd.toLowerCase());
  const nearest = findNearestFileUp(path.dirname(resolvedPath), resolvedCwd, "tsconfig.json");
  if (nearest) {
    tscWorkspaceCache.delete(path.dirname(nearest).toLowerCase());
  }
}

interface DirectExecResult {
  exitCode: number;
  output: string;
  spawnFailed: boolean;
}

/**
 * Spawns a compiler/checker binary directly without booting `powershell.exe`
 * (~45–80ms instead of ~1,200ms shell startup overhead on Windows).
 */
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
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          env: buildSanitizedChildEnv(),
        },
        (err, stdout, stderr) => {
          const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
          if (!err) {
            resolve({ exitCode: 0, output: combined, spawnFailed: false });
            return;
          }
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "EACCES") {
            resolve({ exitCode: 127, output: combined || err.message, spawnFailed: true });
            return;
          }
          const rawStatus = (err as unknown as { status?: unknown }).status;
          const numericCode =
            typeof rawStatus === "number"
              ? rawStatus
              : typeof code === "number"
                ? code
                : 1;
          resolve({ exitCode: numericCode || 1, output: combined || err.message, spawnFailed: false });
        }
      );
    } catch (err) {
      resolve({
        exitCode: 127,
        output: err instanceof Error ? err.message : String(err),
        spawnFailed: true,
      });
    }
  });
}

/**
 * Walks up from `startDir` to `stopDir` (inclusive) to locate the nearest config/file
 * (e.g. `tsconfig.json` or `node_modules/typescript/bin/tsc`).
 */
export function findNearestFileUp(
  startDir: string,
  stopDir: string,
  relativeTarget: string
): string | null {
  let cur = path.resolve(startDir);
  const boundary = path.resolve(stopDir).toLowerCase();
  for (let depth = 0; depth < 12; depth++) {
    const candidate = path.join(cur, relativeTarget);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (cur.toLowerCase() === boundary) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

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
 * Parses `node --check <file>` syntax error output into structured diagnostics.
 */
export function parseNodeSyntaxDiagnostics(output: string, filePath: string): DiagnosticItem[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  const lineMatch = /^([^\r\n]+):(\d+)\s*$/m.exec(trimmed);
  const errMatch = /(SyntaxError|ReferenceError|Error):\s+(.+)/i.exec(trimmed);
  if (!lineMatch && !errMatch) return [];

  // Estimate column from caret line `    ^^^^` if present
  let col = 1;
  const caretLine = trimmed.split(/\r?\n/).find((l) => /^\s*\^+\s*$/.test(l));
  if (caretLine) {
    const idx = caretLine.indexOf("^");
    if (idx >= 0) col = idx + 1;
  }

  return [
    {
      file: path.resolve(filePath),
      line: lineMatch?.[2] ? Number(lineMatch[2]) || 1 : 1,
      col,
      severity: "error",
      code: errMatch?.[1] ?? "SyntaxError",
      message: errMatch?.[2]?.trim() ?? trimmed.split(/\r?\n/).slice(-1)[0] ?? "JavaScript syntax error",
      source: "node-syntax",
    },
  ];
}

/**
 * Fast zero-subprocess syntax check for inline `<script>` blocks inside HTML files
 * using V8's `vm.Script` parser (<2ms). Skips external `<script src=...>` and non-JS
 * blocks (`type="application/json"`, `importmap`, etc.) and skips ES module `import`/`export`
 * syntax cleanly if module syntax is used (falling back to no false positives).
 */
export function checkHtmlInlineScriptSyntax(
  htmlContent: string,
  resolvedPath: string
): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  while ((m = scriptRe.exec(htmlContent)) !== null) {
    const attrs = m[1] || "";
    const body = m[2] || "";
    if (!body.trim()) continue;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = /\btype\s*=\s*["']?([^"'\s>]+)["']?/i.exec(attrs);
    const scriptType = (typeMatch?.[1] || "").toLowerCase();
    if (
      scriptType &&
      scriptType !== "text/javascript" &&
      scriptType !== "application/javascript" &&
      scriptType !== "module"
    ) {
      continue;
    }

    const bodyOffset = m.index + m[0].indexOf(">") + 1;
    const lineOffset = htmlContent.slice(0, bodyOffset).split(/\r?\n/).length - 1;
    // Strip top-level ES module `import` / `export` lines only if `type="module"` so vm.Script
    // doesn't flag valid ESM keywords while still catching brace/paren/token syntax errors.
    const isModule = scriptType === "module";
    if (isModule && /^\s*(?:import|export)\b/m.test(body)) {
      continue;
    }

    try {
      new vm.Script(body, { filename: resolvedPath, lineOffset });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack || "" : "";
      const lineMatch = /:(\d+)\b/.exec(stack);
      const line = lineMatch ? Number(lineMatch[1]) || lineOffset + 1 : lineOffset + 1;
      items.push({
        file: resolvedPath,
        line,
        col: 1,
        severity: "error",
        code: "HTML_SCRIPT_SYNTAX",
        message: msg,
        source: "html-script",
      });
    }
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
 * Runs fast, direct (no PowerShell boot overhead) compiler/syntax diagnostics for a modified file.
 * Covers JSON, HTML inline `<script>`, JS/MJS/CJS (`node --check`), TS/TSX (nearest `tsconfig.json`
 * via direct `node <tsc>`), Python (`python -m py_compile`), Rust (`cargo check`), and Go (`go vet`).
 * Never throws on missing toolchains.
 */
export async function getFileDiagnostics(
  filePath: string,
  cwd: string
): Promise<FileDiagnosticsResult> {
  const startedAt = Date.now();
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
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const raw = fs.existsSync(resolvedPath) ? fs.readFileSync(resolvedPath, "utf8") : "";
      const diag = parseJsonSyntaxDiagnostic(raw, resolvedPath, err);
      return {
        ok: false,
        language: "json",
        diagnostics: [diag],
        summary: `${path.basename(resolvedPath)}:${diag.line}:${diag.col} ${diag.message}`,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  if (ext === ".html" || ext === ".htm") {
    try {
      const raw = fs.readFileSync(resolvedPath, "utf8");
      const diags = checkHtmlInlineScriptSyntax(raw, resolvedPath).slice(0, 6);
      return {
        ok: diags.length === 0,
        language: "html",
        diagnostics: diags,
        summary:
          diags.length === 0
            ? "No inline script syntax errors."
            : `${diags.length} inline script syntax error(s) in HTML.`,
        durationMs: Date.now() - startedAt,
      };
    } catch {
      return {
        ok: true,
        language: "html",
        diagnostics: [],
        summary: "HTML check skipped.",
        durationMs: Date.now() - startedAt,
      };
    }
  }

  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const resolvedCwd = path.resolve(cwd);
    const isPlainJsFamily = [".js", ".mjs", ".cjs"].includes(ext);
    const nearestTsconfig = findNearestFileUp(
      path.dirname(resolvedPath),
      resolvedCwd,
      "tsconfig.json"
    );

    // Phase 2 Fast Path: Persistent in-process TypeScript LanguageService (<30ms warm + cross-file caller breakage!)
    if (!isPlainJsFamily) {
      const lspDiag = getPersistentTsDiagnostics(resolvedPath, resolvedCwd, {
        includeCrossFile: true,
      });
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
      const tscJsPath =
        findNearestFileUp(projectRoot, resolvedCwd, path.join("node_modules", "typescript", "bin", "tsc")) ??
        null;

      if (tscJsPath) {
        const cacheKey = projectRoot.toLowerCase();
        const cached = tscWorkspaceCache.get(cacheKey);
        let allDiagnostics: DiagnosticItem[];

        if (cached && Date.now() - cached.timestampMs < TSC_CACHE_TTL_MS) {
          allDiagnostics = cached.diagnostics;
        } else {
          const res = await execToolDirect(
            process.execPath,
            [tscJsPath, "--noEmit", "--pretty", "false"],
            projectRoot,
            20_000
          );
          if (res.spawnFailed) {
            return {
              ok: true,
              language: "typescript",
              diagnostics: [],
              summary: "TypeScript compiler unavailable.",
              durationMs: Date.now() - startedAt,
            };
          }
          allDiagnostics = parseTscDiagnostics(res.output || "", projectRoot);
          tscWorkspaceCache.set(cacheKey, {
            timestampMs: Date.now(),
            diagnostics: allDiagnostics,
          });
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
          durationMs: Date.now() - startedAt,
        };
      }
    }

    // Fast direct `node --check` syntax verification for `.js` / `.mjs` / `.cjs` (~45ms, zero tsconfig needed)
    if (isPlainJsFamily) {
      const res = await execToolDirect(
        process.execPath,
        ["--check", resolvedPath],
        path.dirname(resolvedPath),
        8_000
      );
      if (res.spawnFailed || res.exitCode === 0) {
        return {
          ok: true,
          language: "javascript",
          diagnostics: [],
          summary: "No JavaScript syntax errors.",
          durationMs: Date.now() - startedAt,
        };
      }
      const diags = parseNodeSyntaxDiagnostics(res.output, resolvedPath).slice(0, 6);
      return {
        ok: diags.length === 0,
        language: "javascript",
        diagnostics: diags,
        summary:
          diags.length > 0
            ? `${path.basename(resolvedPath)}:${diags[0].line} ${diags[0].message}`
            : "JavaScript syntax check reported an issue.",
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      language: "typescript",
      diagnostics: [],
      summary: nearestTsconfig
        ? "Local TypeScript binary not installed in this folder."
        : "No tsconfig.json in active directory.",
      durationMs: Date.now() - startedAt,
    };
  }

  if (ext === ".py") {
    const res = await execToolDirect(
      "python",
      ["-m", "py_compile", resolvedPath],
      path.dirname(resolvedPath),
      8_000
    );
    if (res.spawnFailed) {
      return {
        ok: true,
        language: "python",
        diagnostics: [],
        summary: "Python compiler unavailable.",
        durationMs: Date.now() - startedAt,
      };
    }
    if (res.exitCode === 0) {
      return {
        ok: true,
        language: "python",
        diagnostics: [],
        summary: "No Python syntax errors.",
        durationMs: Date.now() - startedAt,
      };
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
      durationMs: Date.now() - startedAt,
    };
  }

  if (ext === ".rs") {
    const res = await execToolDirect("cargo", ["check", "--message-format=short"], cwd, 25_000);
    if (res.spawnFailed) {
      return {
        ok: true,
        language: "rust",
        diagnostics: [],
        summary: "Cargo unavailable.",
        durationMs: Date.now() - startedAt,
      };
    }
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
      durationMs: Date.now() - startedAt,
    };
  }

  if (ext === ".go") {
    const res = await execToolDirect("go", ["vet", "./..."], cwd, 15_000);
    if (res.spawnFailed) {
      return {
        ok: true,
        language: "go",
        diagnostics: [],
        summary: "Go toolchain unavailable.",
        durationMs: Date.now() - startedAt,
      };
    }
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
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    ok: true,
    language: "text",
    diagnostics: [],
    summary: "No compiler diagnostics needed.",
    durationMs: Date.now() - startedAt,
  };
}
