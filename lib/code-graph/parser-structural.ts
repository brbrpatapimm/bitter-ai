import "server-only";

import path from "node:path";
import { extractTsJsWithAst, loadTypeScriptAst } from "./parser-ts";
import {
  CALL_NOISE_NAMES,
  EXT_TO_LANG,
  type ExtractedFileData,
  type IndexedCallRef,
  type IndexedSymbol,
} from "./types";

function findBraceBlockEnd(lines: string[], startIdx: number): number {
  let depth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 800);
  for (let i = startIdx; i < maxScan; i++) {
    const line = lines[i];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === "{") {
        depth++;
        seenOpen = true;
      } else if (ch === "}") {
        depth--;
        if (seenOpen && depth <= 0) return i + 1;
      }
    }
    if (!seenOpen && i > startIdx + 4 && /;\s*$/.test(line)) {
      return i + 1;
    }
  }
  return Math.min(lines.length, startIdx + 1);
}

function recordLineCalls(params: {
  line: string;
  trimmed: string;
  lineNo: number;
  callerSym: string;
  callRe: RegExp;
  seenCalls: Set<string>;
  callRefs: Omit<IndexedCallRef, "callerFile">[];
  skipSelf?: boolean;
}): void {
  const { line, trimmed, lineNo, callerSym, callRe, seenCalls, callRefs, skipSelf } = params;
  callRe.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = callRe.exec(line)) !== null) {
    const cname = cm[1];
    if (!cname || cname.length < 2 || CALL_NOISE_NAMES.has(cname)) continue;
    if (skipSelf && cname === callerSym) continue;
    const dedup = `${cname}@${lineNo}@${callerSym}`;
    if (seenCalls.has(dedup)) continue;
    seenCalls.add(dedup);
    callRefs.push({
      symbolName: cname,
      callerSymbol: callerSym,
      line: lineNo,
      snippet: trimmed.slice(0, 180),
    });
  }
}

export function extractPythonStructural(content: string): ExtractedFileData {
  const lines = content.split(/\r?\n/);
  const imports: string[] = [];
  const symbols: Omit<IndexedSymbol, "filePath">[] = [];
  const callRefs: Omit<IndexedCallRef, "callerFile">[] = [];
  const seenCalls = new Set<string>();

  const scopeStack: Array<{ name: string; indent: number; symIdx: number }> = [];
  const defRe = /^(\s*)(?:async\s+)?(def|class)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/;
  const fromImpRe = /^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/;
  const impRe = /^\s*import\s+([a-zA-Z0-9_.]+)/;
  const callRe = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;
    while (scopeStack.length > 0 && indent <= scopeStack[scopeStack.length - 1].indent) {
      const closed = scopeStack.pop()!;
      symbols[closed.symIdx].endLine = Math.max(symbols[closed.symIdx].startLine, i);
    }

    const fm = fromImpRe.exec(line);
    if (fm) imports.push(fm[1]);
    else {
      const im = impRe.exec(line);
      if (im) imports.push(im[1]);
    }

    const dm = defRe.exec(line);
    if (dm) {
      const kind = dm[2] === "class" ? "class" : scopeStack.length > 0 ? "method" : "function";
      const name = dm[3];
      const parentName = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1].name : null;
      const qualifiedName = parentName ? `${parentName}.${name}` : name;
      const symIdx = symbols.length;
      symbols.push({
        name,
        qualifiedName,
        kind,
        signature: trimmed.slice(0, 180),
        startLine: i + 1,
        endLine: lines.length,
        exported: !name.startsWith("_"),
        parentName,
      });
      scopeStack.push({ name: qualifiedName, indent, symIdx });
      continue;
    }

    if (callRefs.length < 250) {
      const callerSym = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1].name : "<module>";
      recordLineCalls({ line, trimmed, lineNo: i + 1, callerSym, callRe, seenCalls, callRefs });
    }
  }

  for (const open of scopeStack) {
    symbols[open.symIdx].endLine = lines.length;
  }

  return { lang: "py", lineCount: lines.length, imports, symbols, callRefs };
}

interface DefMatcher {
  re: RegExp;
  kindIdx: number;
  nameIdx: number;
  exported?: (line: string) => boolean;
}

function getDefMatchersForLang(lang: string): DefMatcher[] {
  if (lang === "rs") {
    return [
      {
        re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|type|mod)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/,
        kindIdx: 1,
        nameIdx: 2,
        exported: (l) => /^\s*pub\b/.test(l),
      },
    ];
  }
  if (lang === "go") {
    return [
      {
        re: /^\s*(func)\s+(?:\([^)]*\)\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/,
        kindIdx: 1,
        nameIdx: 2,
        exported: () => true,
      },
      {
        re: /^\s*type\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+(struct|interface)\b/,
        kindIdx: 2,
        nameIdx: 1,
        exported: () => true,
      },
    ];
  }
  if (lang === "lua") {
    return [
      {
        re: /^\s*(?:local\s+)?(function)\s+([a-zA-Z0-9_.:]+)\s*\(/,
        kindIdx: 1,
        nameIdx: 2,
        exported: (l) => !/^\s*local\b/.test(l),
      },
    ];
  }
  return [
    {
      re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\b/,
      kindIdx: 1,
      nameIdx: 2,
      exported: (l) => /\bexport\b/.test(l),
    },
    {
      re: /^\s*(?:public|private|protected|internal|static|\s)*[\w<>\[\]]+\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\([^;]*\)\s*\{/,
      kindIdx: 0,
      nameIdx: 1,
      exported: (l) => /\bpublic\b/.test(l),
    },
  ];
}

function extractBraceImport(line: string, lang: string): string | null {
  if (lang === "rs") {
    const um = /^\s*use\s+crate::([a-zA-Z0-9_:]+)/.exec(line);
    return um ? um[1] : null;
  }
  if (lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx") {
    const im = /(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/.exec(line);
    return im ? im[1] || im[2] : null;
  }
  return null;
}

function matchBraceSymbolDef(
  lines: string[],
  idx: number,
  lang: string,
  defMatchers: DefMatcher[]
): { symbol: Omit<IndexedSymbol, "filePath">; span: { name: string; startLine: number; endLine: number } } | null {
  const line = lines[idx];
  const trimmed = line.trim();
  for (const dm of defMatchers) {
    const m = dm.re.exec(line);
    if (!m) continue;
    const rawName = m[dm.nameIdx];
    if (!rawName || CALL_NOISE_NAMES.has(rawName)) continue;
    const kind = dm.kindIdx > 0 ? m[dm.kindIdx] : "method";
    const endLine = lang === "lua" ? Math.min(lines.length, idx + 40) : findBraceBlockEnd(lines, idx);
    const shortName =
      rawName.includes(".") || rawName.includes(":")
        ? rawName.split(/[.:]/).pop() || rawName
        : rawName;
    const exported =
      lang === "go" ? /^[A-Z]/.test(shortName) : dm.exported ? dm.exported(line) : false;
    return {
      symbol: {
        name: shortName,
        qualifiedName: rawName,
        kind: kind === "fn" || kind === "func" ? "function" : kind,
        signature: trimmed.slice(0, 180),
        startLine: idx + 1,
        endLine,
        exported,
        parentName: null,
      },
      span: { name: rawName, startLine: idx + 1, endLine },
    };
  }
  return null;
}

function findEnclosingSpan(
  spans: Array<{ name: string; startLine: number; endLine: number }>,
  lineNo: number
): string {
  for (let s = spans.length - 1; s >= 0; s--) {
    if (lineNo >= spans[s].startLine && lineNo <= spans[s].endLine) {
      return spans[s].name;
    }
  }
  return "<module>";
}

function stripInlineComments(line: string, inBlockComment: boolean): { cleaned: string; inBlockComment: boolean } {
  let out = "";
  let inBlock = inBlockComment;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < line.length) {
        out += line[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i += 1;
      continue;
    }
    out += ch;
  }
  return { cleaned: out, inBlockComment: inBlock };
}

export function extractBraceLanguageStructural(content: string, lang: string): ExtractedFileData {
  const lines = content.split(/\r?\n/);
  const imports: string[] = [];
  const symbols: Omit<IndexedSymbol, "filePath">[] = [];
  const callRefs: Omit<IndexedCallRef, "callerFile">[] = [];
  const seenCalls = new Set<string>();
  const defMatchers = getDefMatchersForLang(lang);
  const spans: Array<{ name: string; startLine: number; endLine: number }> = [];
  const cleanedLines: string[] = [];

  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const res = stripInlineComments(lines[i], inBlock);
    inBlock = res.inBlockComment;
    cleanedLines.push(res.cleaned);
    const trimmed = res.cleaned.trim();
    if (!trimmed) continue;

    const imp = extractBraceImport(res.cleaned, lang);
    if (imp) imports.push(imp);

    const matched = matchBraceSymbolDef(lines, i, lang, defMatchers);
    if (matched) {
      symbols.push(matched.symbol);
      spans.push(matched.span);
    }
  }

  const callRe = /\b([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
  for (let i = 0; i < cleanedLines.length && callRefs.length < 250; i++) {
    const line = cleanedLines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    const lineNo = i + 1;
    recordLineCalls({
      line,
      trimmed: lines[i].trim(),
      lineNo,
      callerSym: findEnclosingSpan(spans, lineNo),
      callRe,
      seenCalls,
      callRefs,
      skipSelf: true,
    });
  }

  return { lang, lineCount: lines.length, imports, symbols, callRefs };
}

export function extractFileIndexData(relPath: string, content: string): ExtractedFileData {
  const ext = path.posix.extname(relPath).toLowerCase();
  const lang = EXT_TO_LANG[ext] || "text";
  if (lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx") {
    const ts = loadTypeScriptAst();
    if (ts) {
      try {
        return extractTsJsWithAst(ts, relPath, content, lang);
      } catch {
        // Fallback to structural parser
      }
    }
    return extractBraceLanguageStructural(content, lang);
  }
  if (lang === "py") {
    return extractPythonStructural(content);
  }
  return extractBraceLanguageStructural(content, lang);
}
