import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";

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

function walkCodeFiles(rootDir: string, maxFiles = 900): string[] {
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

  const files = walkCodeFiles(root);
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
  error?: string;
} {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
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

  const originalContent = fs.readFileSync(resolvedPath, "utf8");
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
    return {
      ok: true,
      resolvedPath,
      originalContent,
      proposedContent,
      replacementsCount,
      matchStrategy,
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
    if (
      targetLines.length > 0 &&
      targetLines.every((line) => !line.trim() || /^\s*\d+:\s/.test(line))
    ) {
      const strippedTarget = targetLines
        .map((line) => line.replace(/^\s*\d+:\s?/, ""))
        .join("\n");
      const strippedRepl = normalizedRepl
        .split("\n")
        .map((line) => line.replace(/^\s*\d+:\s?/, ""))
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
  target: string;
  replacement: string;
  replaceAll?: boolean;
}

/**
 * Atomic multi-hunk surgical search-and-replace editing:
 * Applies multiple independent `{ target, replacement }` edits in one tool call.
 * If ANY edit fails to match, nothing is written to disk and every failing edit index is reported.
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
  matchStrategy?: "exact" | "line_trimmed" | "block_anchor";
  error?: string;
} {
  const resolvedPath = resolveLocalPath(rawPath, cwd);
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

  const originalContent = fs.readFileSync(resolvedPath, "utf8");
  const hasCrlf = originalContent.includes("\r\n");
  let workingNormalized = originalContent.replace(/\r\n/g, "\n");
  let totalReplacements = 0;
  let lastStrategy: "exact" | "line_trimmed" | "block_anchor" = "exact";
  const failures: string[] = [];

  for (let i = 0; i < edits.length; i++) {
    const op = edits[i];
    const target = typeof op?.target === "string" ? op.target : "";
    const replacement = typeof op?.replacement === "string" ? op.replacement : "";
    const replaceAll = Boolean(op?.replaceAll);

    if (!target) {
      failures.push(`Edit #${i + 1}: target text cannot be empty.`);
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
        targetLines.every((line) => !line.trim() || /^\s*\d+:\s/.test(line))
      ) {
        const strippedTarget = targetLines
          .map((line) => line.replace(/^\s*\d+:\s?/, ""))
          .join("\n");
        const strippedRepl = normalizedRepl
          .split("\n")
          .map((line) => line.replace(/^\s*\d+:\s?/, ""))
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
        `Edit #${i + 1}: ${attempt.error || "Target text not found in file."}`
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
  return {
    ok: true,
    resolvedPath,
    originalContent,
    proposedContent,
    replacementsCount: totalReplacements,
    appliedEdits: edits.length,
    matchStrategy: lastStrategy,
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
