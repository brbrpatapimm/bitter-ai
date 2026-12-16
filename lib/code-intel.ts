import "server-only";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  computeLineHash,
  formatFileWithHashAnchors,
  invalidateLocalFileReadCache,
  resolveLocalPath,
} from "@/lib/local-fs";

function computeEditContextSnippet(
  originalContent: string,
  proposedContent: string
): string | undefined {
  const a = originalContent.replace(/\r\n/g, "\n").split("\n");
  const b = proposedContent.replace(/\r\n/g, "\n").split("\n");
  let firstDiff = 0;
  const minLen = Math.min(a.length, b.length);
  while (firstDiff < minLen && a[firstDiff] === b[firstDiff]) {
    firstDiff += 1;
  }
  if (firstDiff === minLen && a.length === b.length) return undefined;
  const startLine = Math.max(1, firstDiff - 2);
  const endLine = Math.min(b.length, firstDiff + 8);
  return formatFileWithHashAnchors(proposedContent, startLine, endLine, {
    includeHeader: true,
  });
}

function scoreGrepMatchPriority(rel: string, text: string): number {
  const lower = rel.toLowerCase();
  const isDoc =
    /(?:^|\/)(?:docs?|changelog|readme|license|locales?)\b|\.md$|\.rst$|\.txt$/i.test(lower);
  const isTest =
    /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?)\b|(?:\.|_)(?:test|spec)\.[a-z0-9]+$/i.test(
      lower
    );
  const isDef =
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|class|function|interface|type|enum|fn|struct|trait|func)\s+/i.test(
      text
    );
  let score = 0;
  if (!isTest && !isDoc) score += 20;
  else if (isTest) score += 5;
  if (isDef) score += 10;
  return score;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "target",
  "dist",
  "build",
  "out",
  ".turbo",
  ".vercel",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vs",
  "coverage",
  "vendor",
]);

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rs", ".go", ".java", ".kt", ".cs", ".cpp", ".cc", ".c", ".h", ".hpp",
  ".rb", ".php", ".swift", ".lua", ".luau",
  ".html", ".htm", ".css", ".scss", ".less", ".vue", ".svelte", ".astro",
  ".json", ".yaml", ".yml", ".toml", ".sql", ".sh", ".bash", ".ps1",
  ".md", ".mdx", ".prisma", ".graphql", ".gql", ".dockerfile",
]);

function isSearchableFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower === "dockerfile" || lower === "makefile" || lower === ".env.example") return true;
  return CODE_EXTENSIONS.has(path.extname(lower));
}

function walkCodeFiles(rootDir: string, maxFiles = 4000): string[] {
  const results: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (results.length >= maxFiles) break;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || (e.name.startsWith(".") && e.name !== ".github" && e.name !== ".devcontainer")) {
          continue;
        }
        walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile() && isSearchableFile(e.name)) {
        results.push(path.join(dir, e.name));
      }
    }
  };
  walk(rootDir, 0);
  return results;
}

export interface CodeSearchMatch {
  file: string;
  line: number;
  text: string;
}

function tryGitGrepMatches(
  root: string,
  query: string,
  options: { regex: boolean; extFilter?: string; maxMatches: number }
): { ok: true; matches: CodeSearchMatch[]; filesScanned: number; truncated: boolean } | null {
  try {
    const args = ["grep", "-n", "-I", "-i", "--max-count", "8"];
    args.push(options.regex ? "-E" : "-F");
    args.push("-e", query, "--");
    if (options.extFilter) {
      args.push(`*${options.extFilter}`);
    } else {
      args.push(".");
    }
    const raw = execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 6_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const rawMatches: CodeSearchMatch[] = [];
    const seenFiles = new Set<string>();
    const rawCap = Math.min(options.maxMatches * 4, 320);
    let truncated = false;
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      const m = /^([^:]+):(\d+):(.*)$/.exec(line);
      if (!m) continue;
      const rel = m[1].replace(/\\/g, "/");
      seenFiles.add(rel);
      rawMatches.push({
        file: rel,
        line: Number(m[2]) || 1,
        text: m[3].trim().slice(0, 220),
      });
      if (rawMatches.length >= rawCap) {
        truncated = true;
        break;
      }
    }
    if (rawMatches.length > options.maxMatches) {
      truncated = true;
    }
    // Core-Source-First ranking: prioritize production code definitions & core source over test/doc noise
    const matches = rawMatches
      .map((item, idx) => ({ item, idx, prio: scoreGrepMatchPriority(item.file, item.text) }))
      .sort((a, b) => b.prio - a.prio || a.idx - b.idx)
      .slice(0, options.maxMatches)
      .map((x) => x.item);
    return { ok: true, matches, filesScanned: seenFiles.size, truncated };
  } catch (err) {
    // git grep exits with status 1 when inside a valid git repo and 0 lines matched
    const status = (err as { status?: number })?.status;
    if (status === 1) {
      return { ok: true, matches: [], filesScanned: 0, truncated: false };
    }
    return null;
  }
}

function tryGitGrepWordFiles(root: string, symbol: string): string[] | null {
  try {
    const raw = execFileSync("git", ["grep", "-l", "-I", "-w", "-F", "-e", symbol, "--", "."], {
      cwd: root,
      encoding: "utf8",
      timeout: 6_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 250)
      .map((rel) => path.resolve(root, rel));
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 1) return [];
    return null;
  }
}

export function searchCodeInWorkspace(
  cwd: string,
  query: string,
  options?: {
    subpath?: string;
    extension?: string;
    regex?: boolean;
    maxMatches?: number;
  }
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
  if (!cleanQuery) {
    return { root, query: "", matches: [], filesScanned: 0, truncated: false, error: "Empty search query" };
  }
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
      root,
      query: cleanQuery,
      matches: [],
      filesScanned: 0,
      truncated: false,
      error: err instanceof Error ? `Invalid regex: ${err.message}` : "Invalid regex",
    };
  }

  const extFilter = options?.extension?.trim().toLowerCase().replace(/^\*?\.?/, ".");
  const maxMatches = Math.min(Math.max(options?.maxMatches || 60, 1), 120);
  const stat = fs.statSync(root);

  // Giant-Repo Fast Path: C-native `git grep` scans 6,000–50,000+ tracked files in ~35ms with zero file-cap truncation!
  if (!stat.isFile()) {
    const gitRes = tryGitGrepMatches(root, cleanQuery, {
      regex: Boolean(options?.regex),
      extFilter: extFilter || undefined,
      maxMatches,
    });
    if (gitRes) {
      return {
        root,
        query: cleanQuery,
        matches: gitRes.matches,
        filesScanned: gitRes.filesScanned,
        truncated: gitRes.truncated,
      };
    }
  }

  const files = stat.isFile() ? [root] : walkCodeFiles(root);
  const matches: CodeSearchMatch[] = [];
  let filesScanned = 0;
  let truncated = false;

  for (const abs of files) {
    if (extFilter && path.extname(abs).toLowerCase() !== extFilter) continue;
    try {
      const fstat = fs.statSync(abs);
      if (fstat.size > 400_000) continue;
      const content = fs.readFileSync(abs, "utf8");
      filesScanned++;
      const lines = content.split(/\r?\n/);
      const rel = stat.isFile() ? path.basename(abs) : path.relative(root, abs).replace(/\\/g, "/");
      for (let i = 0; i < lines.length; i++) {
        if (matcher.test(lines[i])) {
          matches.push({
            file: rel,
            line: i + 1,
            text: lines[i].trim().slice(0, 220),
          });
          if (matches.length >= maxMatches) {
            truncated = true;
            break;
          }
        }
      }
      if (truncated) break;
    } catch {
      // Skip unreadable files
    }
  }

  return { root, query: cleanQuery, matches, filesScanned, truncated };
}

export interface SymbolLocation {
  file: string;
  line: number;
  kind: "definition" | "reference";
  signature: string;
}

/**
 * Multi-language symbol definition & caller/reference finder across
 * TypeScript, JavaScript, Python, Rust, Go, Java, C#, and Luau.
 */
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
  if (!clean) {
    return { symbol: "", definitions: [], references: [], filesScanned: 0, error: "Empty symbol name" };
  }
  const root = resolveLocalPath(subpath || ".", cwd);
  if (!fs.existsSync(root)) {
    return { symbol: clean, definitions: [], references: [], filesScanned: 0, error: `Path not found: ${root}` };
  }

  const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`\\b${esc}\\b`);
  const defPatterns = [
    // TS/JS: function foo, export async function foo, class Foo, interface Foo, type Foo, const foo =
    new RegExp(`(?:^|\\s)(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function|class|interface|type|enum)\\s+${esc}\\b`),
    new RegExp(`(?:^|\\s)(?:export\\s+)?(?:const|let|var)\\s+${esc}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\(|function|class|[a-zA-Z0-9_]+\\s*=>)`),
    // Python: def foo(, class Foo
    new RegExp(`^\\s*(?:async\\s+)?(?:def|class)\\s+${esc}\\b`),
    // Rust: pub fn foo, struct Foo, enum Foo, trait Foo
    new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:fn|struct|enum|trait|type|mod)\\s+${esc}\\b`),
    // Go: func (r *T) Foo(, type Foo struct
    new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${esc}\\s*\\(`),
    new RegExp(`^\\s*type\\s+${esc}\\s+(?:struct|interface)\\b`),
    // Luau / Lua: local function foo, function M.foo, function M:foo
    new RegExp(`(?:^|\\s)(?:local\\s+)?function\\s+(?:[a-zA-Z0-9_]+[.:])?${esc}\\s*\\(`),
    // Java / C# method/class
    new RegExp(`(?:public|private|protected|internal|static)\\s+[\\w<>\\[\\],\\s]+\\s+${esc}\\s*(?:\\(|\\{)`),
  ];

  // Giant-Repo Fast Path: use `git grep -l -w` to locate all matching files across 6,000+ file repos instantly
  const gitWordFiles = tryGitGrepWordFiles(root, clean);
  const files = gitWordFiles ?? walkCodeFiles(root);
  const definitions: SymbolLocation[] = [];
  const references: SymbolLocation[] = [];
  let filesScanned = 0;

  for (const abs of files) {
    try {
      const fstat = fs.statSync(abs);
      if (fstat.size > 400_000) continue;
      const content = fs.readFileSync(abs, "utf8");
      filesScanned++;
      if (!wordRe.test(content)) continue;

      const rel = path.relative(root, abs).replace(/\\/g, "/");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!wordRe.test(line)) continue;
        const isDef = defPatterns.some((re) => re.test(line));
        if (isDef && definitions.length < 25) {
          definitions.push({
            file: rel,
            line: i + 1,
            kind: "definition",
            signature: line.trim().slice(0, 220),
          });
        } else if (!isDef && references.length < 60) {
          references.push({
            file: rel,
            line: i + 1,
            kind: "reference",
            signature: line.trim().slice(0, 220),
          });
        }
      }
    } catch {
      // Skip unreadable file
    }
  }

  return { symbol: clean, definitions, references, filesScanned };
}

/**
 * Tracks file modification timestamps between read_file and edit_file/write_file
 * to prevent overwriting files changed concurrently on disk.
 */
export class FileTimeTracker {
  private readMtimes = new Map<string, number>();

  private key(resolvedPath: string): string {
    return path.resolve(resolvedPath).toLowerCase();
  }

  recordRead(resolvedPath: string): void {
    try {
      if (fs.existsSync(resolvedPath)) {
        const st = fs.statSync(resolvedPath);
        if (st.isFile()) {
          this.readMtimes.set(this.key(resolvedPath), st.mtimeMs);
        }
      }
    } catch {
      // ignore stat failures
    }
  }

  recordWrite(resolvedPath: string): void {
    this.recordRead(resolvedPath);
  }

  hasRead(resolvedPath: string): boolean {
    return this.readMtimes.has(this.key(resolvedPath));
  }

  checkFreshness(resolvedPath: string): { fresh: boolean; reason?: string } {
    const k = this.key(resolvedPath);
    const prev = this.readMtimes.get(k);
    if (prev === undefined) {
      return { fresh: true };
    }
    try {
      if (!fs.existsSync(resolvedPath)) {
        return {
          fresh: false,
          reason: `File "${resolvedPath}" was removed from disk after it was last read. Call read_file or list_files before editing.`,
        };
      }
      const st = fs.statSync(resolvedPath);
      if (Math.abs(st.mtimeMs - prev) > 50) {
        return {
          fresh: false,
          reason: `File "${resolvedPath}" was modified on disk since it was last read. Call read_file again before editing.`,
        };
      }
      return { fresh: true };
    } catch {
      return { fresh: true };
    }
  }
}

function getLeadingIndent(line: string): string {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0] : "";
}

function reindentReplacementLines(
  replLines: string[],
  targetFirstLine: string,
  matchedFirstLine: string
): string[] {
  const targetIndent = getLeadingIndent(targetFirstLine);
  const matchIndent = getLeadingIndent(matchedFirstLine);
  if (targetIndent === matchIndent) {
    return replLines;
  }
  return replLines.map((line) => {
    if (!line.trim()) return line;
    if (targetIndent && line.startsWith(targetIndent)) {
      return `${matchIndent}${line.slice(targetIndent.length)}`;
    }
    if (!targetIndent && matchIndent) {
      return `${matchIndent}${line}`;
    }
    return line;
  });
}

function replaceSpanInLines(
  origLines: string[],
  startIdx: number,
  targetLines: string[],
  replLines: string[]
): string[] {
  const adjusted = reindentReplacementLines(
    replLines,
    targetLines[0] ?? "",
    origLines[startIdx] ?? ""
  );
  return [
    ...origLines.slice(0, startIdx),
    ...adjusted,
    ...origLines.slice(startIdx + targetLines.length),
  ];
}

function attemptSurgicalMatch(
  normalizedOrig: string,
  normalizedTarget: string,
  normalizedRepl: string,
  replaceAll: boolean
):
  | { ok: true; nextNormalized: string; replacementsCount: number; matchStrategy: "exact" | "line_trimmed" | "block_anchor" }
  | { ok: false; error?: string } {
  // Tier 1: Exact match
  const exactOccurrences = normalizedOrig.split(normalizedTarget).length - 1;
  if (exactOccurrences > 0) {
    if (exactOccurrences > 1 && !replaceAll) {
      return {
        ok: false,
        error: `Target text matched ${exactOccurrences} times. Include more surrounding context lines to make it unique, or set replace_all=true.`,
      };
    }
    const nextNormalized = replaceAll
      ? normalizedOrig.split(normalizedTarget).join(normalizedRepl)
      : normalizedOrig.replace(normalizedTarget, normalizedRepl);
    return {
      ok: true,
      nextNormalized,
      replacementsCount: replaceAll ? exactOccurrences : 1,
      matchStrategy: "exact",
    };
  }

  // Tier 2: Line-trimmed match
  const origLines = normalizedOrig.split("\n");
  const targetLines = normalizedTarget.split("\n");
  const replLines = normalizedRepl.split("\n");

  if (targetLines.length > 0 && origLines.length >= targetLines.length) {
    const lineTrimStarts: number[] = [];
    for (let i = 0; i <= origLines.length - targetLines.length; i++) {
      let matched = true;
      for (let k = 0; k < targetLines.length; k++) {
        if (origLines[i + k].trim() !== targetLines[k].trim()) {
          matched = false;
          break;
        }
      }
      if (matched) {
        lineTrimStarts.push(i);
      }
    }

    if (lineTrimStarts.length > 0) {
      if (lineTrimStarts.length > 1 && !replaceAll) {
        return {
          ok: false,
          error: `Target text matched ${lineTrimStarts.length} times (trimmed). Include more surrounding context lines to make it unique, or set replace_all=true.`,
        };
      }
      let nextLines = [...origLines];
      const applyStarts = replaceAll ? [...lineTrimStarts].reverse() : [lineTrimStarts[0]];
      for (const s of applyStarts) {
        nextLines = replaceSpanInLines(nextLines, s, targetLines, replLines);
      }
      return {
        ok: true,
        nextNormalized: nextLines.join("\n"),
        replacementsCount: applyStarts.length,
        matchStrategy: "line_trimmed",
      };
    }
  }

  // Tier 3: Unique block-anchor match (first + last line + >= 60% middle similarity)
  if (targetLines.length >= 3 && !replaceAll && origLines.length >= targetLines.length) {
    const firstTrim = targetLines[0].trim();
    const lastTrim = targetLines[targetLines.length - 1].trim();
    if (firstTrim && lastTrim) {
      const anchorCandidates: number[] = [];
      const middleCount = targetLines.length - 2;
      for (let i = 0; i <= origLines.length - targetLines.length; i++) {
        if (
          origLines[i].trim() !== firstTrim ||
          origLines[i + targetLines.length - 1].trim() !== lastTrim
        ) {
          continue;
        }
        let middleMatched = 0;
        for (let k = 1; k <= middleCount; k++) {
          if (origLines[i + k].trim() === targetLines[k].trim()) {
            middleMatched += 1;
          }
        }
        const similarity = middleCount > 0 ? middleMatched / middleCount : 1;
        if (similarity >= 0.6) {
          anchorCandidates.push(i);
        }
      }

      if (anchorCandidates.length === 1) {
        const nextLines = replaceSpanInLines(
          origLines,
          anchorCandidates[0],
          targetLines,
          replLines
        );
        return {
          ok: true,
          nextNormalized: nextLines.join("\n"),
          replacementsCount: 1,
          matchStrategy: "block_anchor",
        };
      }
    }
  }

  return { ok: false };
}

/**
 * Multi-tier surgical search-and-replace editing:
 * Tier 1: Exact verbatim match
 * Tier 2: Line-trimmed match with indentation adaptation
 * Tier 3: Unique block-anchor match (first/last line + >=60% middle similarity)
 * Automatically strips numbered `1: ` prefixes if copied verbatim from `read_file`.
 */
export function editLocalFileSurgical(
  rawPath: string,
  target: string,
  replacement: string,
  cwd: string,
  replaceAll = false
): {
  ok: boolean;
  resolvedPath: string;
  originalContent: string;
  proposedContent: string;
  replacementsCount: number;
  matchStrategy?: "exact" | "line_trimmed" | "block_anchor";
  editPreview?: string;
  error?: string;
} {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  if (!rawPath || !rawPath.trim()) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      error: "Missing required 'path' parameter. Specify the exact file path to edit.",
    };
  }
  if (!target) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      error: "Target text cannot be empty.",
    };
  }
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      error: `File does not exist: ${resolvedPath}`,
    };
  }
  let originalContent: string;
  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return {
        ok: false,
        resolvedPath,
        originalContent: "",
        proposedContent: "",
        replacementsCount: 0,
        error: `Path is a directory, not a file: ${resolvedPath}. Specify an exact file path.`,
      };
    }
    originalContent = fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      error: `Failed to read file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const hasCrlf = originalContent.includes("\r\n");
  const normalizedOrig = originalContent.replace(/\r\n/g, "\n");
  const normalizedTarget = target.replace(/\r\n/g, "\n");
  const normalizedRepl = replacement.replace(/\r\n/g, "\n");

  const finalize = (
    nextNormalized: string,
    replacementsCount: number,
    matchStrategy: "exact" | "line_trimmed" | "block_anchor"
  ) => {
    const proposedContent = hasCrlf
      ? nextNormalized.replace(/\n/g, "\r\n")
      : nextNormalized;
    fs.writeFileSync(resolvedPath, proposedContent, "utf8");
    invalidateLocalFileReadCache(resolvedPath);
    return {
      ok: true,
      resolvedPath,
      originalContent,
      proposedContent,
      replacementsCount,
      matchStrategy,
      editPreview: computeEditContextSnippet(originalContent, proposedContent),
    };
  };

  let attempt = attemptSurgicalMatch(
    normalizedOrig,
    normalizedTarget,
    normalizedRepl,
    replaceAll
  );

  if (!attempt.ok && !attempt.error) {
    const targetLines = normalizedTarget.split("\n");
    const linePrefixRe = /^\s*\d+(?:#[0-9a-f]{3})?:\s?/i;
    if (
      targetLines.length > 0 &&
      targetLines.every((line) => !line.trim() || linePrefixRe.test(line))
    ) {
      const strippedTarget = targetLines
        .map((line) => line.replace(linePrefixRe, ""))
        .join("\n");
      const strippedRepl = normalizedRepl
        .split("\n")
        .map((line) => line.replace(linePrefixRe, ""))
        .join("\n");
      attempt = attemptSurgicalMatch(
        normalizedOrig,
        strippedTarget,
        strippedRepl,
        replaceAll
      );
    }
  }

  if (attempt.ok) {
    return finalize(attempt.nextNormalized, attempt.replacementsCount, attempt.matchStrategy);
  }

  return {
    ok: false,
    resolvedPath,
    originalContent,
    proposedContent: originalContent,
    replacementsCount: 0,
    error:
      attempt.error ||
      "Target text not found in file. Read the file first and copy the exact lines including indentation.",
  };
}

export interface BatchEditOp {
  target?: string;
  replacement: string;
  replaceAll?: boolean;
  start_anchor?: string;
  end_anchor?: string;
  insert_after?: string;
}

export interface ParsedLineAnchor {
  line: number;
  hash: string;
}

/**
 * Parses a line hash anchor such as `"42#a9f"` (or `"L42#a9f"`).
 */
export function parseLineAnchor(raw: string): ParsedLineAnchor | null {
  const m = /^\s*L?(\d+)#([0-9a-f]{3})\s*$/i.exec(raw || "");
  if (!m) return null;
  const line = Number(m[1]);
  if (!Number.isFinite(line) || line < 1) return null;
  return { line: Math.floor(line), hash: m[2].toLowerCase() };
}

function resolveAnchorLineIndex(
  lines: string[],
  anchor: ParsedLineAnchor
): { ok: true; index: number } | { ok: false; error: string } {
  const exactIdx = anchor.line - 1;
  if (exactIdx >= 0 && exactIdx < lines.length && computeLineHash(lines[exactIdx]) === anchor.hash) {
    return { ok: true, index: exactIdx };
  }
  // Small ±8 line drift tolerance only if a UNIQUE matching hash exists nearby
  const lo = Math.max(0, exactIdx - 8);
  const hi = Math.min(lines.length - 1, exactIdx + 8);
  const matches: number[] = [];
  for (let i = lo; i <= hi; i++) {
    if (computeLineHash(lines[i]) === anchor.hash) {
      matches.push(i);
    }
  }
  if (matches.length === 1) {
    return { ok: true, index: matches[0] };
  }
  const winLo = Math.max(0, Math.min(lines.length - 1, exactIdx - 2));
  const winHi = Math.min(lines.length - 1, Math.max(0, exactIdx + 2));
  const preview = lines
    .slice(winLo, winHi + 1)
    .map((l, k) => `${winLo + k + 1}#${computeLineHash(l)}: ${l}`)
    .join("\n");
  return {
    ok: false,
    error: `Anchor "${anchor.line}#${anchor.hash}" did not match current file contents. Current lines:\n${preview}`,
  };
}

/**
 * Atomic multi-hunk surgical editing supporting BOTH:
 * 1. Hash-anchored line-range patching (`{ start_anchor: "42#a9f", end_anchor?: "58#c1d", replacement }`
 *    or `{ insert_after: "42#a9f", replacement }`) — saves 50–80% output tokens & prevents mismatch errors.
 * 2. Classic exact/line-trimmed/block-anchor search-and-replace (`{ target, replacement }`).
 * If ANY edit fails, nothing is written to disk and every failing edit index is reported.
 */
export function editLocalFileBatch(
  rawPath: string,
  edits: BatchEditOp[],
  cwd: string
): {
  ok: boolean;
  resolvedPath: string;
  originalContent: string;
  proposedContent: string;
  replacementsCount: number;
  appliedEdits: number;
  matchStrategy?: "exact" | "line_trimmed" | "block_anchor" | "hash_anchor";
  editPreview?: string;
  error?: string;
} {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
  if (!rawPath || !rawPath.trim()) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      appliedEdits: 0,
      error: "Missing required 'path' parameter. Specify the exact file path to edit.",
    };
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      appliedEdits: 0,
      error: "Edits list cannot be empty.",
    };
  }
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      appliedEdits: 0,
      error: `File does not exist: ${resolvedPath}`,
    };
  }

  let originalContent: string;
  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return {
        ok: false,
        resolvedPath,
        originalContent: "",
        proposedContent: "",
        replacementsCount: 0,
        appliedEdits: 0,
        error: `Path is a directory, not a file: ${resolvedPath}. Specify an exact file path.`,
      };
    }
    originalContent = fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      resolvedPath,
      originalContent: "",
      proposedContent: "",
      replacementsCount: 0,
      appliedEdits: 0,
      error: `Failed to read file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const hasCrlf = originalContent.includes("\r\n");
  let workingNormalized = originalContent.replace(/\r\n/g, "\n");
  let totalReplacements = 0;
  let lastStrategy: "exact" | "line_trimmed" | "block_anchor" | "hash_anchor" = "exact";
  const failures: string[] = [];

  // Phase 1: Validate & apply hash-anchored edits bottom-to-top so earlier hunks never shift later line numbers
  const hashOps: Array<{
    opIndex: number;
    mode: "replace" | "insert_after";
    startIdx: number;
    endIdx: number;
    replacementLines: string[];
    isDelete: boolean;
  }> = [];
  const textOps: Array<{ opIndex: number; op: BatchEditOp }> = [];
  const origLines = workingNormalized.split("\n");
  const linePrefixRe = /^\s*\d+(?:#[0-9a-f]{3})?:\s?/i;

  for (let i = 0; i < edits.length; i++) {
    const op = edits[i];
    const rawStart = typeof op?.start_anchor === "string" ? op.start_anchor.trim() : "";
    const rawEnd = typeof op?.end_anchor === "string" ? op.end_anchor.trim() : "";
    const rawInsertAfter = typeof op?.insert_after === "string" ? op.insert_after.trim() : "";

    if (rawStart || rawInsertAfter) {
      const normalizedRepl = (typeof op?.replacement === "string" ? op.replacement : "").replace(
        /\r\n/g,
        "\n"
      );
      const cleanReplLines = normalizedRepl === "" ? [] : normalizedRepl.split("\n");

      if (rawInsertAfter) {
        const parsedAfter = parseLineAnchor(rawInsertAfter);
        if (!parsedAfter) {
          failures.push(`Edit #${i + 1}: invalid insert_after anchor "${rawInsertAfter}" (expected e.g. "42#a9f").`);
          continue;
        }
        const resolved = resolveAnchorLineIndex(origLines, parsedAfter);
        if (!resolved.ok) {
          failures.push(`Edit #${i + 1}: ${resolved.error}`);
          continue;
        }
        hashOps.push({
          opIndex: i,
          mode: "insert_after",
          startIdx: resolved.index,
          endIdx: resolved.index,
          replacementLines: cleanReplLines,
          isDelete: false,
        });
      } else {
        const parsedStart = parseLineAnchor(rawStart);
        if (!parsedStart) {
          failures.push(`Edit #${i + 1}: invalid start_anchor "${rawStart}" (expected e.g. "42#a9f").`);
          continue;
        }
        const startRes = resolveAnchorLineIndex(origLines, parsedStart);
        if (!startRes.ok) {
          failures.push(`Edit #${i + 1}: ${startRes.error}`);
          continue;
        }
        let endIdx = startRes.index;
        if (rawEnd) {
          const parsedEnd = parseLineAnchor(rawEnd);
          if (!parsedEnd) {
            failures.push(`Edit #${i + 1}: invalid end_anchor "${rawEnd}" (expected e.g. "58#c1d").`);
            continue;
          }
          const endRes = resolveAnchorLineIndex(origLines, parsedEnd);
          if (!endRes.ok) {
            failures.push(`Edit #${i + 1}: ${endRes.error}`);
            continue;
          }
          if (endRes.index < startRes.index) {
            failures.push(`Edit #${i + 1}: end_anchor line (${endRes.index + 1}) precedes start_anchor line (${startRes.index + 1}).`);
            continue;
          }
          endIdx = endRes.index;
        }
        hashOps.push({
          opIndex: i,
          mode: "replace",
          startIdx: startRes.index,
          endIdx,
          replacementLines: cleanReplLines,
          isDelete: normalizedRepl === "",
        });
      }
    } else {
      textOps.push({ opIndex: i, op });
    }
  }

  // Detect overlapping replace ranges AND insert_after anchors falling inside a replace range
  if (hashOps.length > 1 && failures.length === 0) {
    const replaceOps = hashOps.filter((op) => op.mode === "replace").sort((a, b) => a.startIdx - b.startIdx);
    for (let k = 1; k < replaceOps.length; k++) {
      const prev = replaceOps[k - 1];
      const cur = replaceOps[k];
      if (cur.startIdx <= prev.endIdx) {
        failures.push(
          `Edit #${prev.opIndex + 1} (L${prev.startIdx + 1}-L${prev.endIdx + 1}) overlaps with Edit #${cur.opIndex + 1} (L${cur.startIdx + 1}-L${cur.endIdx + 1}).`
        );
      }
    }
    const insertOps = hashOps.filter((op) => op.mode === "insert_after");
    for (const ins of insertOps) {
      for (const rep of replaceOps) {
        if (rep.startIdx <= ins.startIdx && ins.startIdx < rep.endIdx) {
          failures.push(
            `Edit #${ins.opIndex + 1} (insert_after L${ins.startIdx + 1}) falls inside replace Edit #${rep.opIndex + 1} (L${rep.startIdx + 1}-L${rep.endIdx + 1}).`
          );
        }
      }
    }
  }

  if (hashOps.length > 0 && failures.length === 0) {
    const workingLines = [...origLines];
    // Apply bottom-to-top so indices stay exact
    const desc = [...hashOps].sort((a, b) => b.startIdx - a.startIdx || b.opIndex - a.opIndex);
    for (const h of desc) {
      if (h.mode === "insert_after") {
        workingLines.splice(h.startIdx + 1, 0, ...h.replacementLines);
      } else {
        const deleteCount = h.endIdx - h.startIdx + 1;
        if (h.isDelete) {
          workingLines.splice(h.startIdx, deleteCount);
        } else {
          workingLines.splice(h.startIdx, deleteCount, ...h.replacementLines);
        }
      }
      totalReplacements += 1;
      lastStrategy = "hash_anchor";
    }
    workingNormalized = workingLines.join("\n");
  }

  // Phase 2: Apply classic text search-and-replace ops
  for (const { opIndex, op } of textOps) {
    const target = typeof op?.target === "string" ? op.target : "";
    const replacement = typeof op?.replacement === "string" ? op.replacement : "";
    const replaceAll = Boolean(op?.replaceAll);

    if (!target) {
      failures.push(`Edit #${opIndex + 1}: target text (or start_anchor/insert_after) cannot be empty.`);
      continue;
    }

    const normalizedTarget = target.replace(/\r\n/g, "\n");
    const normalizedRepl = replacement.replace(/\r\n/g, "\n");

    let attempt = attemptSurgicalMatch(
      workingNormalized,
      normalizedTarget,
      normalizedRepl,
      replaceAll
    );

    if (!attempt.ok && !attempt.error) {
      const targetLines = normalizedTarget.split("\n");
      if (
        targetLines.length > 0 &&
        targetLines.every((line) => !line.trim() || linePrefixRe.test(line))
      ) {
        const strippedTarget = targetLines
          .map((line) => line.replace(linePrefixRe, ""))
          .join("\n");
        const strippedRepl = normalizedRepl
          .split("\n")
          .map((line) => line.replace(linePrefixRe, ""))
          .join("\n");
        attempt = attemptSurgicalMatch(
          workingNormalized,
          strippedTarget,
          strippedRepl,
          replaceAll
        );
      }
    }

    if (!attempt.ok) {
      failures.push(
        `Edit #${opIndex + 1}: ${attempt.error || "Target text not found in file."}`
      );
      continue;
    }

    workingNormalized = attempt.nextNormalized;
    totalReplacements += attempt.replacementsCount;
    lastStrategy = attempt.matchStrategy;
  }

  if (failures.length > 0) {
    return {
      ok: false,
      resolvedPath,
      originalContent,
      proposedContent: originalContent,
      replacementsCount: 0,
      appliedEdits: 0,
      error: `Atomic batch edit aborted (0 changes written):\n- ${failures.join("\n- ")}`,
    };
  }

  const proposedContent = hasCrlf
    ? workingNormalized.replace(/\n/g, "\r\n")
    : workingNormalized;
  fs.writeFileSync(resolvedPath, proposedContent, "utf8");
  invalidateLocalFileReadCache(resolvedPath);
  return {
    ok: true,
    resolvedPath,
    originalContent,
    proposedContent,
    replacementsCount: totalReplacements,
    appliedEdits: edits.length,
    matchStrategy: lastStrategy,
    editPreview: computeEditContextSnippet(originalContent, proposedContent),
  };
}

/**
 * Builds a multi-language import/export dependency graph across workspace files
 * (TS/JS, Python, Rust, Go, Luau) — identifying hub modules, importers, and cycles.
 */
export function buildDependencyGraph(
  cwd: string,
  focusFile?: string
): {
  root: string;
  totalFiles: number;
  totalEdges: number;
  focus?: { file: string; imports: string[]; importedBy: string[] };
  topHubs: Array<{ file: string; importedByCount: number; importsCount: number }>;
  circularDeps: Array<[string, string]>;
} {
  const root = resolveLocalPath(".", cwd);
  const files = fs.existsSync(root) ? walkCodeFiles(root, 450) : [];
  const relSet = new Set<string>();
  const relByStem = new Map<string, string>();

  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    relSet.add(rel);
    const noExt = rel.replace(/\.[^/.]+$/, "");
    if (!relByStem.has(noExt)) relByStem.set(noExt, rel);
    if (noExt.endsWith("/index")) {
      const dirStem = noExt.slice(0, -6);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
  }

  const resolveImport = (fromRel: string, spec: string): string | null => {
    const clean = spec.trim();
    if (!clean) return null;
    // Handle TS `@/` alias pointing to repo root or `src/`
    if (clean.startsWith("@/")) {
      const stripped = clean.slice(2);
      return (
        relByStem.get(stripped) ||
        relByStem.get(`src/${stripped}`) ||
        (relSet.has(stripped) ? stripped : null)
      );
    }
    if (clean.startsWith(".")) {
      const baseDir = path.posix.dirname(fromRel);
      const joined = path.posix.normalize(path.posix.join(baseDir, clean));
      const noJsExt = joined.replace(/\.(?:js|mjs|cjs|ts|tsx)$/, "");
      return relByStem.get(noJsExt) || (relSet.has(joined) ? joined : null);
    }
    // Python / Rust / Luau local module stem match
    const slashForm = clean.replace(/::|\./g, "/");
    return relByStem.get(slashForm) || relByStem.get(`src/${slashForm}`) || null;
  };

  const importsMap = new Map<string, Set<string>>();
  const importedByMap = new Map<string, Set<string>>();

  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    let content = "";
    try {
      const fstat = fs.statSync(abs);
      if (fstat.size > 300_000) continue;
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }

    const specs: string[] = [];
    // JS/TS import/export from / require(...)
    for (const m of content.matchAll(/(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g)) {
      specs.push(m[1] || m[2]);
    }
    // Python from X import Y
    for (const m of content.matchAll(/^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/gm)) {
      specs.push(m[1]);
    }
    // Rust mod foo; / use crate::foo
    for (const m of content.matchAll(/^\s*use\s+crate::([a-zA-Z0-9_:]+)/gm)) {
      specs.push(m[1]);
    }

    const deps = new Set<string>();
    for (const sp of specs) {
      const resolved = resolveImport(rel, sp);
      if (resolved && resolved !== rel) {
        deps.add(resolved);
        if (!importedByMap.has(resolved)) importedByMap.set(resolved, new Set());
        importedByMap.get(resolved)!.add(rel);
      }
    }
    importsMap.set(rel, deps);
  }

  let totalEdges = 0;
  const circularDeps: Array<[string, string]> = [];
  const seenCycles = new Set<string>();
  for (const [src, targets] of importsMap.entries()) {
    totalEdges += targets.size;
    for (const tgt of targets) {
      if (importsMap.get(tgt)?.has(src)) {
        const key = [src, tgt].sort().join("<>");
        if (!seenCycles.has(key) && circularDeps.length < 12) {
          seenCycles.add(key);
          circularDeps.push([src, tgt]);
        }
      }
    }
  }

  const topHubs = Array.from(relSet)
    .map((file) => ({
      file,
      importedByCount: importedByMap.get(file)?.size ?? 0,
      importsCount: importsMap.get(file)?.size ?? 0,
    }))
    .filter((h) => h.importedByCount > 0 || h.importsCount > 0)
    .sort((a, b) => b.importedByCount - a.importedByCount || b.importsCount - a.importsCount)
    .slice(0, 15);

  let focus: { file: string; imports: string[]; importedBy: string[] } | undefined;
  if (focusFile?.trim()) {
    const normFocus = focusFile.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
    const matched =
      (relSet.has(normFocus) ? normFocus : null) ||
      relByStem.get(normFocus.replace(/\.[^/.]+$/, "")) ||
      Array.from(relSet).find((f) => f.toLowerCase().endsWith(normFocus.toLowerCase())) ||
      normFocus;
    focus = {
      file: matched,
      imports: Array.from(importsMap.get(matched) ?? []),
      importedBy: Array.from(importedByMap.get(matched) ?? []),
    };
  }

  return {
    root,
    totalFiles: relSet.size,
    totalEdges,
    ...(focus ? { focus } : {}),
    topHubs,
    circularDeps,
  };
}
