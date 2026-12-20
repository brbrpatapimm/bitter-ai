import "server-only";

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type { DiagnosticItem } from "@/lib/lsp-types";

export function findNearestFileUp(
  startDir: string,
  stopDir: string,
  relativeTarget: string
): string | null {
  let cur = path.resolve(startDir);
  const boundary = path.resolve(stopDir).toLowerCase();
  for (let depth = 0; depth < 12; depth++) {
    const candidate = path.join(cur, relativeTarget);
    if (fs.existsSync(candidate)) return candidate;
    if (cur.toLowerCase() === boundary) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function parseTscDiagnostics(output: string, cwd: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const parenRe = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;
  const colonRe = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning)\s+(TS\d+):\s+(.+)$/;

  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = parenRe.exec(trimmed) ?? colonRe.exec(trimmed);
    if (!match) continue;
    const rawFile = match[1].trim();
    items.push({
      file: path.isAbsolute(rawFile) ? path.normalize(rawFile) : path.resolve(cwd, rawFile),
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

export function parseNodeSyntaxDiagnostics(output: string, filePath: string): DiagnosticItem[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  const lineMatch = /^([^\r\n]+):(\d+)\s*$/m.exec(trimmed);
  const errMatch = /(SyntaxError|ReferenceError|Error):\s+(.+)/i.exec(trimmed);
  if (!lineMatch && !errMatch) return [];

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
      message:
        errMatch?.[2]?.trim() ?? trimmed.split(/\r?\n/).slice(-1)[0] ?? "JavaScript syntax error",
      source: "node-syntax",
    },
  ];
}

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
    if (!body.trim() || /\bsrc\s*=/i.test(attrs)) continue;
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
    if (scriptType === "module" && /^\s*(?:import|export)\b/m.test(body)) continue;

    const bodyOffset = m.index + m[0].indexOf(">") + 1;
    const lineOffset = htmlContent.slice(0, bodyOffset).split(/\r?\n/).length - 1;
    try {
      new vm.Script(body, { filename: resolvedPath, lineOffset });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack || "" : "";
      const lineMatch = /:(\d+)\b/.exec(stack);
      items.push({
        file: resolvedPath,
        line: lineMatch ? Number(lineMatch[1]) || lineOffset + 1 : lineOffset + 1,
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

export function parseCargoDiagnostics(output: string, cwd: string): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const cargoRe = /^(.+?):(\d+):(\d+):\s+(error|warning)(?:\[(E\d+)\])?:\s+(.+)$/i;

  for (const rawLine of output.split(/\r?\n/)) {
    const match = cargoRe.exec(rawLine.trim());
    if (!match) continue;
    const rawFile = match[1].trim();
    items.push({
      file: path.isAbsolute(rawFile) ? path.normalize(rawFile) : path.resolve(cwd, rawFile),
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

export function parsePythonDiagnostics(output: string, filePath: string): DiagnosticItem[] {
  const lineMatch = /File\s+"([^"]+)",\s+line\s+(\d+)/i.exec(output);
  const errMatch = /(SyntaxError|IndentationError|TabError):\s+(.+)/i.exec(output);
  if (!lineMatch && !errMatch) return [];
  return [
    {
      file: lineMatch?.[1] ? path.resolve(lineMatch[1]) : path.resolve(filePath),
      line: lineMatch?.[2] ? Number(lineMatch[2]) : 1,
      col: 1,
      severity: "error",
      code: errMatch?.[1] ?? "SyntaxError",
      message:
        errMatch?.[2]?.trim() ?? output.trim().split(/\r?\n/).slice(-1)[0] ?? "Python syntax error",
      source: "python",
    },
  ];
}

export function parseJsonSyntaxDiagnostic(
  rawContent: string,
  resolvedPath: string,
  err: unknown
): DiagnosticItem {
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
      const splitLines = rawContent.slice(0, pos).split(/\r?\n/);
      line = splitLines.length;
      col = (splitLines[splitLines.length - 1]?.length ?? 0) + 1;
    }
  }

  return { file: resolvedPath, line, col, severity: "error", code: "JSON_SYNTAX", message: msg, source: "json" };
}

export function parseGoVetDiagnostics(output: string, cwd: string): DiagnosticItem[] {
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
