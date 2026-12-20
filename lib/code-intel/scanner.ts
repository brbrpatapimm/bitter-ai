import "server-only";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface CodeSearchMatch {
  file: string;
  line: number;
  text: string;
}

export interface SymbolLocation {
  file: string;
  line: number;
  kind: "definition" | "reference";
  signature: string;
}

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".next", "target", "dist", "build", "out",
  ".turbo", ".vercel", ".venv", "venv", "__pycache__", ".idea", ".vs", "coverage", "vendor",
]);

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rs", ".go", ".java", ".kt", ".cs", ".cpp", ".cc", ".c", ".h", ".hpp",
  ".rb", ".php", ".swift", ".lua", ".luau",
  ".html", ".htm", ".css", ".scss", ".less", ".vue", ".svelte", ".astro",
  ".json", ".yaml", ".yml", ".toml", ".sql", ".sh", ".bash", ".ps1",
  ".md", ".mdx", ".prisma", ".graphql", ".gql", ".dockerfile",
]);

export function isSearchableFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower === "dockerfile" || lower === "makefile" || lower === ".env.example") return true;
  return CODE_EXTENSIONS.has(path.extname(lower));
}

export function walkCodeFiles(rootDir: string, maxFiles = 4000): string[] {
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

export function scoreGrepMatchPriority(rel: string, text: string): number {
  const lower = rel.toLowerCase();
  const isDoc = /(?:^|\/)(?:docs?|changelog|readme|license|locales?)\b|\.md$|\.rst$|\.txt$/i.test(lower);
  const isTest = /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?)\b|(?:\.|_)(?:test|spec)\.[a-z0-9]+$/i.test(lower);
  const isDef = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|class|function|interface|type|enum|fn|struct|trait|func)\s+/i.test(text);
  let score = 0;
  if (!isTest && !isDoc) score += 20;
  else if (isTest) score += 5;
  if (isDef) score += 10;
  return score;
}

export function tryGitGrepMatches(
  root: string,
  query: string,
  options: { regex: boolean; extFilter?: string; maxMatches: number }
): { ok: true; matches: CodeSearchMatch[]; filesScanned: number; truncated: boolean } | null {
  try {
    const args = ["grep", "-n", "-I", "-i", "--max-count", "8", options.regex ? "-E" : "-F", "-e", query, "--"];
    args.push(options.extFilter ? `*${options.extFilter}` : ".");
    const raw = execFileSync("git", args, {
      cwd: root, encoding: "utf8", timeout: 6_000, maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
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
      rawMatches.push({ file: rel, line: Number(m[2]) || 1, text: m[3].trim().slice(0, 220) });
      if (rawMatches.length >= rawCap) {
        truncated = true;
        break;
      }
    }
    if (rawMatches.length > options.maxMatches) truncated = true;
    const matches = rawMatches
      .map((item, idx) => ({ item, idx, prio: scoreGrepMatchPriority(item.file, item.text) }))
      .sort((a, b) => b.prio - a.prio || a.idx - b.idx)
      .slice(0, options.maxMatches)
      .map((x) => x.item);
    return { ok: true, matches, filesScanned: seenFiles.size, truncated };
  } catch (err) {
    if ((err as { status?: number })?.status === 1) return { ok: true, matches: [], filesScanned: 0, truncated: false };
    return null;
  }
}

export function tryGitGrepWordFiles(root: string, symbol: string): string[] | null {
  try {
    const raw = execFileSync("git", ["grep", "-l", "-I", "-w", "-F", "-e", symbol, "--", "."], {
      cwd: root, encoding: "utf8", timeout: 6_000, maxBuffer: 2 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    });
    return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 250).map((rel) => path.resolve(root, rel));
  } catch (err) {
    if ((err as { status?: number })?.status === 1) return [];
    return null;
  }
}
