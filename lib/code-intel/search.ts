import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  tryGitGrepMatches,
  tryGitGrepWordFiles,
  walkCodeFiles,
  type CodeSearchMatch,
  type SymbolLocation,
} from "./scanner";

function scanFilesForQuery(params: {
  root: string;
  isSingleFile: boolean;
  files: string[];
  extFilter?: string;
  matcher: RegExp;
  maxMatches: number;
}): { matches: CodeSearchMatch[]; filesScanned: number; truncated: boolean } {
  const matches: CodeSearchMatch[] = [];
  let filesScanned = 0;
  let truncated = false;

  for (const abs of params.files) {
    if (params.extFilter && path.extname(abs).toLowerCase() !== params.extFilter) continue;
    try {
      if (fs.statSync(abs).size > 400_000) continue;
      const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
      filesScanned++;
      const rel = params.isSingleFile ? path.basename(abs) : path.relative(params.root, abs).replace(/\\/g, "/");
      for (let i = 0; i < lines.length; i++) {
        if (!params.matcher.test(lines[i])) continue;
        matches.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 220) });
        if (matches.length >= params.maxMatches) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    } catch {
      // Skip unreadable files
    }
  }
  return { matches, filesScanned, truncated };
}

export function searchCodeInWorkspace(
  cwd: string,
  query: string,
  options?: { subpath?: string; extension?: string; regex?: boolean; maxMatches?: number }
): {
  root: string;
  query: string;
  matches: CodeSearchMatch[];
  filesScanned: number;
  truncated: boolean;
  error?: string;
} {
  const root = resolveLocalPath(options?.subpath || ".", cwd);
  const cleanQuery = query.trim();
  if (!cleanQuery) return { root, query: "", matches: [], filesScanned: 0, truncated: false, error: "Empty search query" };
  if (!fs.existsSync(root)) {
    return { root, query: cleanQuery, matches: [], filesScanned: 0, truncated: false, error: `Path not found: ${root}` };
  }

  let matcher: RegExp;
  try {
    matcher = options?.regex
      ? new RegExp(cleanQuery, "i")
      : new RegExp(cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  } catch (err) {
    return {
      root, query: cleanQuery, matches: [], filesScanned: 0, truncated: false,
      error: err instanceof Error ? `Invalid regex: ${err.message}` : "Invalid regex",
    };
  }

  const extFilter = options?.extension?.trim().toLowerCase().replace(/^\*?\.?/, ".");
  const maxMatches = Math.min(Math.max(options?.maxMatches || 60, 1), 120);
  const isSingleFile = fs.statSync(root).isFile();

  if (!isSingleFile) {
    const gitRes = tryGitGrepMatches(root, cleanQuery, { regex: Boolean(options?.regex), extFilter: extFilter || undefined, maxMatches });
    if (gitRes) {
      return { root, query: cleanQuery, matches: gitRes.matches, filesScanned: gitRes.filesScanned, truncated: gitRes.truncated };
    }
  }

  const files = isSingleFile ? [root] : walkCodeFiles(root);
  const scanned = scanFilesForQuery({ root, isSingleFile, files, extFilter: extFilter || undefined, matcher, maxMatches });
  return { root, query: cleanQuery, ...scanned };
}

function buildSymbolDefPatterns(esc: string): RegExp[] {
  return [
    new RegExp(`(?:^|\\s)(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function|class|interface|type|enum)\\s+${esc}\\b`),
    new RegExp(`(?:^|\\s)(?:export\\s+)?(?:const|let|var)\\s+${esc}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\(|function|class|[a-zA-Z0-9_]+\\s*=>)`),
    new RegExp(`^\\s*(?:async\\s+)?(?:def|class)\\s+${esc}\\b`),
    new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:fn|struct|enum|trait|type|mod)\\s+${esc}\\b`),
    new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${esc}\\s*\\(`),
    new RegExp(`^\\s*type\\s+${esc}\\s+(?:struct|interface)\\b`),
    new RegExp(`(?:^|\\s)(?:local\\s+)?function\\s+(?:[a-zA-Z0-9_]+[.:])?${esc}\\s*\\(`),
    new RegExp(`(?:public|private|protected|internal|static)\\s+[\\w<>\\[\\],\\s]+\\s+${esc}\\s*(?:\\(|\\{)`),
  ];
}

function scanSymbolInFile(
  abs: string,
  root: string,
  wordRe: RegExp,
  defPatterns: RegExp[],
  out: { definitions: SymbolLocation[]; references: SymbolLocation[] }
): boolean {
  try {
    if (fs.statSync(abs).size > 400_000) return false;
    const content = fs.readFileSync(abs, "utf8");
    if (!wordRe.test(content)) return true;
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!wordRe.test(line)) continue;
      const isDef = defPatterns.some((re) => re.test(line));
      if (isDef && out.definitions.length < 25) {
        out.definitions.push({ file: rel, line: i + 1, kind: "definition", signature: line.trim().slice(0, 220) });
      } else if (!isDef && out.references.length < 60) {
        out.references.push({ file: rel, line: i + 1, kind: "reference", signature: line.trim().slice(0, 220) });
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function findSymbolInWorkspace(
  cwd: string,
  symbolName: string,
  subpath?: string
): {
  symbol: string;
  definitions: SymbolLocation[];
  references: SymbolLocation[];
  filesScanned: number;
  error?: string;
} {
  const clean = symbolName.trim();
  if (!clean) return { symbol: "", definitions: [], references: [], filesScanned: 0, error: "Empty symbol name" };
  const root = resolveLocalPath(subpath || ".", cwd);
  if (!fs.existsSync(root)) return { symbol: clean, definitions: [], references: [], filesScanned: 0, error: `Path not found: ${root}` };

  const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`\\b${esc}\\b`);
  const defPatterns = buildSymbolDefPatterns(esc);
  const files = tryGitGrepWordFiles(root, clean) ?? walkCodeFiles(root);
  const out: { definitions: SymbolLocation[]; references: SymbolLocation[] } = { definitions: [], references: [] };
  let filesScanned = 0;

  for (const abs of files) {
    if (scanSymbolInFile(abs, root, wordRe, defPatterns, out)) filesScanned++;
  }
  return { symbol: clean, definitions: out.definitions, references: out.references, filesScanned };
}
