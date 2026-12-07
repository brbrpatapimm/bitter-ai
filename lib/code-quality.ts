import "server-only";
import { execFileSync } from "node:child_process";
import fs from "fs";
import path from "path";
import { buildDependencyGraph } from "@/lib/code-intel";
import { inspectWorkspaceStack } from "@/lib/project-intel";

const DEEP_CODING_INTENT_RE =
  /\b(refactor|arsitektur|architecture|implement|implementasi|(?:buat|buatkan|bangun|bikin)\s+(?:fitur|komponen|component|halaman|page|api|endpoint|backend|frontend|website|landing page|dashboard|sistem|modul|service|database|skema|schema|engine|compiler|parser|router|simulator|aplikasi|web app)|build\s+(?:a|the)?\s*(?:feature|component|page|app|api|website|dashboard|system|engine|compiler|parser|router|simulator)|fix\s+(?:bug|error|issue|crash)|perbaiki\s+(?:bug|error|kode|fitur)|debug|optimasi|optimize|migrate|migrasi|unit test|integration test|node\s+--test|pytest|vitest|unittest|full[- ]?stack|typescript|javascript|es\s+module|next\.?js|react|tailwind|supabase|rust|tauri|python|golang|c#)\b/i;

const MULTI_FILE_COMPLEX_RE =
  /\b(refactor|arsitektur|architecture|full[- ]?stack|multi[- ]?file|lintas file|sistem|dashboard|landing page|migrasi|migrate|redesign|end[- ]?to[- ]?end|integrasi|integration)\b/i;

/**
 * Detects whether a prompt is a substantive coding / engineering task
 * (meriting Repo-Map context injection, strict production code standards,
 * smartest coding model routing, and the autonomous self-heal verification gate).
 */
export function isDeepCodingTurn(
  userMessage: string,
  hasLocalCwd: boolean,
  isDesktopControlTurn: boolean
): boolean {
  if (isDesktopControlTurn) return false;
  const trimmed = userMessage.trim();
  if (trimmed.length < 10) return false;
  if (DEEP_CODING_INTENT_RE.test(trimmed)) return true;
  if (
    hasLocalCwd &&
    /\b(edit|ubah|tambah|hapus|tulis|bangun|buat|buatkan|bikin|jalankan|write|create|build|update|run)\b/i.test(
      trimmed
    ) &&
    /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|rs|go|cs|cpp|c|java|kt|swift|lua|luau|svelte|vue|css|html|sql|json)\b/i.test(
      trimmed
    )
  ) {
    return true;
  }
  return false;
}

export function isMultiFileArchitectureTask(userMessage: string): boolean {
  return MULTI_FILE_COMPLEX_RE.test(userMessage) || userMessage.trim().length >= 160;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "build",
  "target",
  "out",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
]);

function buildCompactDirectoryTree(rootDir: string, maxEntries = 42): string[] {
  const lines: string[] = [];
  const walk = (dir: string, depth: number, prefix: string) => {
    if (depth > 2 || lines.length >= maxEntries) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const e of entries) {
      if (lines.length >= maxEntries) break;
      if (e.name.startsWith(".") && e.name !== ".env.example") continue;
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      lines.push(`${prefix}${e.name}${e.isDirectory() ? "/" : ""}`);
      if (e.isDirectory() && depth < 2) {
        walk(path.join(dir, e.name), depth + 1, `${prefix}  `);
      }
    }
  };
  walk(rootDir, 0, "");
  return lines;
}

interface CachedRepoSnapshot {
  ts: number;
  fileCount: number;
  block: string;
}

const repoSnapshotCache = new Map<string, CachedRepoSnapshot>();
const REPO_SNAPSHOT_TTL_MS = 45_000;

/**
 * Ultra-fast (<25ms cold, <0.2ms warm) cached repo snapshot tailored by repo size:
 * - Small & medium repos (<=120 files): exact `<repo_file_tree>` sorted core-source-first
 *   so Step 0 immediately knows every file path without wasting 2-3 `list_files` turns.
 * - Large & giant repos (>120 files): top-level module directories + dirty files only
 *   (zero synchronous full-repo SQLite sync lag before Step 0).
 */
export function buildFastRepoSnapshot(localCwd: string): {
  fileCount: number;
  block: string;
} {
  const cleanCwd = path.resolve(localCwd);
  const cached = repoSnapshotCache.get(cleanCwd);
  if (cached && Date.now() - cached.ts < REPO_SNAPSHOT_TTL_MS) {
    return { fileCount: cached.fileCount, block: cached.block };
  }

  let files: string[] = [];
  let isGit = false;
  try {
    const out = execFileSync("git", ["ls-files"], {
      cwd: cleanCwd,
      encoding: "utf8",
      timeout: 2_500,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    if (out) {
      files = out.split(/\r?\n/).filter(Boolean);
      isGit = true;
    }
  } catch {
    // Non-git folder: fall back to compact 2-level tree
  }

  let block = "";
  let fileCount = files.length;

  if (isGit && files.length > 0 && files.length <= 120) {
    // Small & medium repos: provide full sorted file list (<1,600 chars) directly on Step 0!
    const sorted = [...files].sort((a, b) => {
      const aTest = /(?:^|\/)(?:tests?|__tests__|docs?)\b/i.test(a) ? 1 : 0;
      const bTest = /(?:^|\/)(?:tests?|__tests__|docs?)\b/i.test(b) ? 1 : 0;
      return aTest - bTest || a.localeCompare(b);
    });
    const rendered: string[] = [];
    let chars = 0;
    for (const f of sorted) {
      if (chars + f.length + 1 > 1_550) {
        rendered.push(`... (+${sorted.length - rendered.length} more files)`);
        break;
      }
      rendered.push(f);
      chars += f.length + 1;
    }
    block = `<repo_file_tree files="${files.length}">\n${rendered.join("\n")}\n</repo_file_tree>`;
  } else if (isGit && files.length > 120) {
    // Large & giant repos: top-level module layout + active dirty files (zero sync SQLite stall)
    const topDirs = new Map<string, number>();
    for (const f of files) {
      const seg = f.includes("/") ? `${f.split("/")[0]}/` : f;
      topDirs.set(seg, (topDirs.get(seg) ?? 0) + 1);
    }
    const topSummary = Array.from(topDirs.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 22)
      .map(([name, count]) => (name.endsWith("/") ? `${name} (${count})` : name))
      .join(", ");
    let dirtyLine = "";
    try {
      const st = execFileSync("git", ["status", "--short"], {
        cwd: cleanCwd,
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      }).trim();
      if (st) {
        const dirtyList = st.split(/\r?\n/).slice(0, 12).join(", ");
        dirtyLine = `\nModified/Untracked: ${dirtyList}`;
      }
    } catch {
      // Ignore
    }
    block = `<repo_overview files="${files.length}">\nTop modules: ${topSummary}${dirtyLine}\nUse \`search_code\` (C-native git grep, ~45ms), \`find_symbol\`, \`lsp_query\`, or \`semantic_code_search\` to jump directly to exact path:line.\n</repo_overview>`;
  } else {
    const tree = buildCompactDirectoryTree(cleanCwd, 36);
    fileCount = tree.length;
    if (tree.length > 0) {
      block = `<repo_file_tree>\n${tree.join("\n")}\n</repo_file_tree>`;
    }
  }

  repoSnapshotCache.set(cleanCwd, { ts: Date.now(), fileCount, block });
  if (repoSnapshotCache.size > 20) {
    const oldest = repoSnapshotCache.keys().next().value;
    if (oldest) repoSnapshotCache.delete(oldest);
  }
  return { fileCount, block };
}

/**
 * Builds a concise, high-signal Architectural Repo-Map (<900 tokens) before the LLM writes
 * line 1 of code: project stack, fast cached repo layout, and strict production engineering contract.
 */
export function buildDeepCodingContextBlock(
  localCwd: string | null,
  userMessage: string,
  options?: {
    skipHeavyRepoMap?: boolean;
    stackPrecomputed?: ReturnType<typeof inspectWorkspaceStack> | null;
  }
): string {
  const sections: string[] = [];

  if (localCwd && !options?.skipHeavyRepoMap && fs.existsSync(localCwd)) {
    const stack = options?.stackPrecomputed ?? inspectWorkspaceStack(localCwd);
    const snap = buildFastRepoSnapshot(localCwd);

    const mapLines: string[] = [];
    if (stack.languages.length > 0) {
      mapLines.push(`Languages: ${stack.languages.join(", ")}`);
    }
    if (stack.packageManagers.length > 0) {
      mapLines.push(`Package Managers: ${stack.packageManagers.join(", ")}`);
    }
    if (snap.block) {
      mapLines.push(snap.block);
    } else {
      const depGraph = buildDependencyGraph(localCwd);
      if (depGraph.topHubs.length > 0) {
        mapLines.push(
          `Key Architecture Hubs (most imported): ${depGraph.topHubs
            .slice(0, 8)
            .map((h) => `${h.file} (${h.importedByCount} importers)`)
            .join(", ")}`
        );
      }
    }

    if (mapLines.length > 0) {
      sections.push(`<repo_architecture_map>\n${mapLines.join("\n")}\n</repo_architecture_map>`);
    }
  }

  const requiresBlueprint = isMultiFileArchitectureTask(userMessage);
  sections.push(
    [
      "<production_code_quality_contract>",
      "DEEP ENGINEERING QUALITY STANDARD (ALWAYS ENFORCED):",
      "1. **Understand before editing (fast hypothesis-first pacing)**: On large repos, locate exact code with `search_code`, `semantic_code_search`, `lsp_query`/`find_callers`, and `read_symbol`/`read_file` (with `start_line`/`end_line`). NEVER run unbounded `git log -S/-G/-L` or `git blame` history walks (they stall on large/partial clones). Once you identify the primary suspect file and reproduce the bug, apply your first minimal surgical `edit_file` within ~6–8 steps and iterate directly against real test output instead of over-reading.",
      requiresBlueprint
        ? "2. **Mini-Blueprint first**: Because this is a multi-file or architectural task, map out Data Model -> State/Error Flow -> File Boundaries internally (and call `update_plan`) before editing."
        : "2. **Surgical precision**: Prefer `edit_file` using hash-anchored line ranges (`start_anchor`/`end_anchor`/`insert_after` from `read_file`/`read_symbol`) or atomic batch `edits` on existing files; keep functions cohesive, typed, and well-decomposed.",
      "3. **ZERO placeholders or AI slop**: NEVER leave `// TODO`, `// FIXME`, `// ... rest of code`, stub functions, `any` types in TypeScript, hardcoded fake arrays where real data belongs, or silent empty `catch {}` blocks.",
      "4. **Complete edge-case & error handling**: Handle loading, empty, error, boundary, and cancellation states cleanly across Web (Next.js/React/Tailwind/Supabase), Backend APIs, Python, Rust/Tauri, Go, and C#.",
      "5. **High-craft, Non-Generic Frontend / UI**: Commit to a distinctive visual direction with bold typographic scale contrast, generous negative space, asymmetric editorial composition, real imagery via `generate_image` when building landing pages, accessible `:focus-visible`, and zero horizontal overflow. STRICTLY BAN AI SaaS template tropes: NEVER use dot-eyebrow pills (`• ...`), fake 3-dot OS/browser window frames (`• • •`), fake live telemetry/node-matrix boxes, 4-stat metric strips, identical 3-column or 3x2 icon-title-paragraph feature card grids, or self-referential 'Design Studio / 4px grid / WCAG AA' boilerplate. Always verify rendered desktop (1440x900) and mobile (390x844) layouts via `preview_web(target=...)` and fix every visual/overflow defect in ONE atomic batch `edit_file(path, edits=[...])` pass.",
      "6. **Mandatory verification & self-healing**: After code edits, ALWAYS run `run_verification(kind='auto')` (and `preview_web` for HTML/web pages or `control_app(action='check_page_health')` for live CDP tabs) and self-fix EVERY error until exit code is 0 before reporting completion. On stubborn multi-file bugs in a Git repo where tests still fail after 2 attempts, escalate to `solve_with_tournament` to race 2 diverse models in isolated Git worktrees and auto-apply the verified cleanest fix.",
      "</production_code_quality_contract>",
    ].join("\n")
  );

  return "\n" + sections.join("\n\n");
}

export interface CodeQualityWarning {
  rule: string;
  message: string;
}

/**
 * Fast static quality gate executed immediately after `write_file` / `edit_file`
 * so Bitter AI catches placeholders, unsafe `any`, or empty catches and fixes them on the spot!
 */
export function scanProposedCodeQuality(
  filePath: string,
  content: string
): CodeQualityWarning[] {
  const warnings: CodeQualityWarning[] = [];
  const ext = path.extname(filePath).toLowerCase();
  const isCodeFile = [".ts", ".tsx", ".js", ".jsx", ".py", ".rs", ".go", ".cs"].includes(ext);
  if (!isCodeFile || !content.trim()) return warnings;

  if (/\/\/\s*(TODO|FIXME|implement later|placeholder|\.\.\.\s*rest of)/i.test(content)) {
    warnings.push({
      rule: "no-placeholders",
      message: "Detected TODO/FIXME/placeholder comment. Complete the real implementation instead of leaving placeholders.",
    });
  }

  if (/throw new Error\(["'](?:not implemented|todo)["']\)/i.test(content)) {
    warnings.push({
      rule: "no-stubs",
      message: "Detected unimplemented stub throwing 'not implemented'. Implement real logic.",
    });
  }

  if (ext === ".ts" || ext === ".tsx") {
    const anyMatches = content.match(/(?::\s*any\b|\bas\s+any\b)/g);
    if (anyMatches && anyMatches.length >= 2) {
      warnings.push({
        rule: "no-explicit-any",
        message: `Detected ${anyMatches.length} explicit 'any' types. Replace with proper interfaces, generics, or 'unknown' with narrowing.`,
      });
    }
  }

  if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(content)) {
    warnings.push({
      rule: "no-silent-empty-catch",
      message: "Detected an empty catch block without comment or error handling. Handle or surface errors cleanly.",
    });
  }

  return warnings;
}
