import "server-only";
import type OpenAI from "openai";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "crypto";
import {
  getClientForModel,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import {
  executeLocalShellCommand,
  formatFileWithHashAnchors,
  listLocalEntries,
  readLocalFile,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import {
  compressConversationHistory,
  ToolLoopBreaker,
  validateDestructiveOverwrite,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import {
  extractFallbackToolCalls,
  normalizeToolCalls,
  sanitizeHistoryAssistantText,
} from "@/lib/stream-guard";
import { recordFileCheckpointSnapshot, type CheckpointOwner } from "@/lib/checkpoints";
import {
  buildDependencyGraph,
  editLocalFileBatch,
  editLocalFileSurgical,
  findSymbolInWorkspace,
  searchCodeInWorkspace,
} from "@/lib/code-intel";
import {
  findSymbolCallers,
  generateRepoMap,
  readSymbolSource,
  reindexFileInCodeGraph,
} from "@/lib/code-graph";
import {
  getFileDiagnostics,
  invalidateDiagnosticsCache,
} from "@/lib/lsp-diagnostics";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { semanticCodeSearch } from "@/lib/semantic-code-search";
import { runGitInspect, runProjectVerification } from "@/lib/project-intel";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { runDeepResearch } from "@/lib/deep-research";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { runWebSearch, scrapeWebUrl } from "@/lib/web-tools";
import {
  resolveDesktopFastModelChain,
  resolveModelChain,
  type AvailableModel,
} from "@/lib/models";
import type { SubagentRunResult } from "@/lib/types";

export type SubagentPreset =
  | "planner"
  | "verifier"
  | "reviewer"
  | "coder"
  | "researcher"
  | "custom";

export interface SubagentTaskSpec {
  role: string;
  prompt: string;
  allowWrite?: boolean;
  preset?: SubagentPreset;
  /** Optional workspace isolation mode: "worktree" isolates parallel writer sub-agents in a detached Git worktree and merges clean diffs back. */
  workspace?: "inherit" | "worktree";
  /** Optional explicit model chain override (used by Tiered Routing & Multi-Model Tournament). */
  modelChainOverride?: string[];
}

export interface AutoSubagentPlanInput {
  message: string;
  enabled: boolean;
  canUseLocalFs: boolean;
  hasWorkspaceFiles: boolean;
  hasImageAttachment?: boolean;
  hasSourceCodeFiles?: boolean;
  isDesktopControlTurn: boolean;
  autoDeepResearch: boolean;
  isPlanMode?: boolean;
  /** Optional tracked Git file count enabling automatic Fast-Scout on giant repos (>=500 files). */
  repoFileCount?: number;
  /** Whether the conversation already has prior turns (helps distinguish casual follow-up questions from fresh codebase audits). */
  hasPriorConversationTurns?: boolean;
}

export interface AutoSubagentPlan {
  reason: "audit_investigate" | "multi_module_build" | "explicit_parallel" | "giant_repo_fast_scout";
  tasks: SubagentTaskSpec[];
}

const trackedFileCountCache = new Map<string, { count: number; ts: number }>();

/**
 * Fast 60s-cached Git tracked-file counter (~25ms on 6,000+ file repos) used to trigger
 * automatic parallel Fast-Scout on giant repositories without scanning directories in JS.
 */
export function countTrackedRepoFiles(cwd: string): number {
  const clean = (cwd || "").trim();
  if (!clean) return 0;
  const cached = trackedFileCountCache.get(clean);
  if (cached && Date.now() - cached.ts < 60_000) {
    return cached.count;
  }
  try {
    const out = execFileSync("git", ["ls-files"], {
      cwd: clean,
      encoding: "utf8",
      timeout: 3_000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const count = out ? out.split(/\r?\n/).filter(Boolean).length : 0;
    trackedFileCountCache.set(clean, { count, ts: Date.now() });
    return count;
  } catch {
    trackedFileCountCache.set(clean, { count: 0, ts: Date.now() });
    return 0;
  }
}

/**
 * Enforces strict Context Firewall compression on sub-agent return payloads so parent
 * coordinator context stays crisp and high-signal.
 */
export function compressSubagentOutput(summary: string, maxChars = 2_800): string {
  const clean = (summary || "").trim();
  if (!clean || clean.length <= maxChars) return clean;
  const head = clean.slice(0, Math.floor(maxChars * 0.72)).trimEnd();
  const tail = clean.slice(-Math.floor(maxChars * 0.22)).trimStart();
  return `${head}\n... [compressed ${clean.length - head.length - tail.length} middle chars for parent context purity] ...\n${tail}`;
}

export interface PersistedSubagentSession {
  id: string;
  role: string;
  preset: SubagentPreset;
  allowWrite: boolean;
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  modelChain: string[];
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  lastUsedAt: number;
}

const SUBAGENT_SESSION_TTL_MS = 30 * 60_000;
const SUBAGENT_SESSION_MAX = 40;
const persistedSubagentSessions = new Map<string, PersistedSubagentSession>();

function pruneSubagentSessions(now = Date.now()): void {
  for (const [key, sess] of persistedSubagentSessions.entries()) {
    if (now - sess.lastUsedAt > SUBAGENT_SESSION_TTL_MS) {
      persistedSubagentSessions.delete(key);
    }
  }
  while (persistedSubagentSessions.size > SUBAGENT_SESSION_MAX) {
    const oldestKey = persistedSubagentSessions.keys().next().value;
    if (!oldestKey) break;
    persistedSubagentSessions.delete(oldestKey);
  }
}

export function saveSubagentSession(session: PersistedSubagentSession): void {
  persistedSubagentSessions.delete(session.id);
  persistedSubagentSessions.set(session.id, { ...session, lastUsedAt: Date.now() });
  pruneSubagentSessions();
}

export function getSubagentSession(subagentId: string): PersistedSubagentSession | null {
  pruneSubagentSessions();
  const sess = persistedSubagentSessions.get(subagentId.trim());
  if (!sess) return null;
  sess.lastUsedAt = Date.now();
  return sess;
}

export function listSubagentSessions(): Array<{ id: string; role: string; preset: SubagentPreset; messageCount: number }> {
  pruneSubagentSessions();
  return Array.from(persistedSubagentSessions.values()).map((s) => ({
    id: s.id,
    role: s.role,
    preset: s.preset,
    messageCount: s.messages.length,
  }));
}

const CLI_MODEL_PREFIX_RE = /^(antigravity|gemini-cli|claude-cli|codex-cli)::/i;

/**
 * Prioritizes fast, tool-capable non-CLI API models for parallel sub-agents so they run truly
 * concurrently without contending on single-session CLI daemons (like Antigravity ACP) or
 * draining CLI quotas, falling back cleanly if only CLI models exist.
 */
export function resolveSubagentModelChain(
  liveModels: AvailableModel[],
  fallbackChain: string[]
): string[] {
  const nonCliLive = liveModels.filter(
    (m) => !CLI_MODEL_PREFIX_RE.test(m.id) && m.supportsTools !== false
  );
  const nonCliFallback = fallbackChain.filter((id) => !CLI_MODEL_PREFIX_RE.test(id));
  const fastNonCli = resolveDesktopFastModelChain(nonCliLive, nonCliFallback).filter(
    (id) => !CLI_MODEL_PREFIX_RE.test(id)
  );

  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };

  for (const id of fastNonCli) pushUnique(id);
  for (const id of nonCliFallback) pushUnique(id);
  for (const id of fallbackChain) pushUnique(id);
  return ordered;
}

export type SubagentRoutingTier = "fast" | "smart";

/**
 * Tiered Fast/Smart Sub-Agent Router:
 * - Read-only exploration/scouting/verification (`researcher`, `reviewer`, `verifier`, `planner`)
 *   routes to the **fast** tier (low-latency non-CLI API models) to keep turn latency low and
 *   preserve frontier reasoning quota.
 * - Mutating code-authoring & hard-bug fixing (`coder` or `allowWrite === true`) routes to the
 *   **smart** tier (strongest reasoning/coding models in `smartest` order + primary fallback chain).
 */
export function resolveTieredSubagentModelChain(params: {
  preset: SubagentPreset;
  allowWrite: boolean;
  liveModels: AvailableModel[];
  fallbackChain: string[];
}): { tier: SubagentRoutingTier; modelChain: string[] } {
  const isSmartTier = params.preset === "coder" || params.allowWrite;
  if (!isSmartTier) {
    return {
      tier: "fast",
      modelChain: resolveSubagentModelChain(params.liveModels, params.fallbackChain),
    };
  }

  const smartest = resolveModelChain("smartest", params.liveModels);
  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of params.fallbackChain) pushUnique(id);
  for (const id of smartest) pushUnique(id);
  return { tier: "smart", modelChain: ordered };
}

export const MAX_PARALLEL_SUBAGENTS = 8;
export const SUBAGENT_CONCURRENCY_LIMIT = 4;

/**
 * Decides whether Bitter AI should auto-spawn lightweight parallel read-only specialist sub-agents
 * before the coordinator's Step 0. Returns `null` for trivial prompts, empty folders, desktop
 * control, external URLs/repos, explicit sub-agent requests, or deep research turns.
 */
export function planAutoSubagents(input: AutoSubagentPlanInput): AutoSubagentPlan | null {
  if (!input.enabled || !input.canUseLocalFs || !input.hasWorkspaceFiles) {
    return null;
  }
  if (input.isDesktopControlTurn || input.autoDeepResearch) {
    return null;
  }
  if (input.hasImageAttachment || input.hasSourceCodeFiles === false) {
    return null;
  }

  // Strip Select-to-Ask Markdown blockquote lines (`> ...`) before evaluating intent
  // so quoted filenames/snippets (e.g. `> python debug_world_audit.py`) never falsely trigger codebase scouts.
  const hadQuotedSnippet = /^\s*>/m.test(input.message);
  const stripped = input.message
    .replace(/^\s*>.*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const trimmed = stripped;
  if (trimmed.length < 22) {
    return null;
  }

  // Never spawn codebase scouts for visual screenshot / single-image / PDF / slide audits
  if (
    /\b(audit\s+visual|screenshot|tangkapan\s+layar|gambar\s+ini|foto\s+ini|pdf\s+ini|slide\s+ini|pptx)\b/i.test(
      trimmed
    )
  ) {
    return null;
  }

  // Never auto-spawn local codebase scouts when the user asks to inspect an external URL or remote Git repo
  // (also handles common typos like `ithub.com/owner/repo`) — let the coordinator spawn tailored web/repo sub-agents.
  if (
    /\b(?:https?:\/\/|www\.|(?:g?ithub|gitlab|bitbucket)\.com\/[\w.-]+\/[\w.-]+)/i.test(
      trimmed
    )
  ) {
    return null;
  }

  const lower = trimmed.toLowerCase();

  // Never auto-spawn on trivial confirmations, slash commands, or pure greetings
  if (
    /^(\/|halo|hai|hi|hello|oke|ok|lanjut|gas|siap|makasih|thanks|terima kasih)\b/.test(lower) &&
    trimmed.length < 48
  ) {
    return null;
  }

  const clippedRequest = trimmed.slice(0, 700);

  // If the user explicitly asks to spawn sub-agents or run parallel specialists, skip generic 2-scout
  // pre-flight so the coordinator itself immediately calls `spawn_subagents` with the exact count (2-8)
  // and custom specialist roles tailored to the prompt (no double-spawn or premature pre-flight timeout).
  const isExplicitParallel =
    /\b(sub-?agents?|paralel|parallel|spawn|bandingkan\s+modul|compare\s+(?:modules|files|implementations))\b/i.test(
      trimmed
    );
  if (isExplicitParallel) {
    return null;
  }

  // Casual conversational status/rating/opinion follow-up (e.g. "apakah sudah berjalan dan normal? gimana performa nya? dan rating dari keseluruhan")
  // must NOT auto-spawn heavy codebase scouts unless the user explicitly asks to audit/diagnose/optimize/refactor.
  const hasExplicitActionAuditIntent =
    /\b(audit|analisa\s+mendalam|analisis\s+mendalam|deep\s+(?:dive|analysis|audit)|investigate|investigasi|diagnos[ae]|root\s+cause|kenapa\s+(?:error|gagal|berat|lambat|lemot|crash|lag)|why\s+is\s+(?:it|this)\s+(?:slow|failing|crashing|heavy)|optimi[sz]e|optimasi|bottleneck|memory\s+leak|security\s+(?:audit|review)|review\s+(?:codebase|project|pr|diff)|cek\s+semua|perbaiki|fix\s+(?:bug|error|issue|perf|performance|leak))\b/i.test(
      trimmed
    );

  const isCasualStatusOrRatingQuestion =
    /\b(apakah\s+sudah|sudah\s+berjalan|gimana\s+(?:performa|hasil|status|menurutmu)|bagaimana\s+(?:performa|hasil|status)|rating|skor|kesimpulan|menurutmu|apakah\s+normal|sudah\s+normal|how\s+is\s+(?:the\s+)?performance|is\s+it\s+working)\b/i.test(
      trimmed
    );

  const isAuditOrInvestigate =
    hasExplicitActionAuditIntent ||
    (!isCasualStatusOrRatingQuestion &&
      !hadQuotedSnippet &&
      /\b(performa|performance|arsitektur|architecture)\b/i.test(trimmed) &&
      trimmed.length >= 45);

  const isMultiModuleBuild =
    /\b(refactor|migra(?:si|te|tion)|redesign|rombak|full-?stack|end-to-end|seluruh\s+(?:project|proyek|aplikasi|app|codebase)|semua\s+(?:halaman|komponen|modul|file)|multi-?file|across\s+the\s+(?:codebase|project|app))\b/i.test(
      trimmed
    );

  if (isAuditOrInvestigate) {
    return {
      reason: "audit_investigate",
      tasks: [
        {
          role: "Codebase Explorer",
          preset: "researcher",
          allowWrite: false,
          prompt: `Map the exact files, key functions, and dependency hubs involved in:\n"${clippedRequest}"\nUse search_code, find_symbol, and get_dependency_graph. Return a tight path:line map (max 10 bullets).`,
        },
        {
          role: "Diagnostics & Hotspots Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Inspect git_inspect and relevant code paths for root causes, performance/CPU/RAM bottlenecks, bugs, or regressions related to:\n"${clippedRequest}"\nReturn ranked evidence with exact path:line references.`,
        },
      ],
    };
  }

  if (isMultiModuleBuild) {
    return {
      reason: "multi_module_build",
      tasks: [
        {
          role: "Architecture Scout",
          preset: "planner",
          allowWrite: false,
          prompt: `Identify existing files, shared components, APIs, and project conventions relevant to:\n"${clippedRequest}"\nReturn exact file paths to reuse or update so edits stay consistent and minimal.`,
        },
        {
          role: "Impact & Regression Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Check callers, types, and verification scripts impacted by:\n"${clippedRequest}"\nReturn key risks, affected files, and the exact verification commands to run after edits.`,
        },
      ],
    };
  }

  // Giant-Repo Fast-Scout (>=500 tracked Git files):
  // Run 2 ultra-fast read-only scouts (<15s) to locate exact suspect path:line & test runner
  // BEFORE the primary reasoning model begins Step 0 so it skips broad blind exploration.
  if (
    typeof input.repoFileCount === "number" &&
    input.repoFileCount >= 500 &&
    trimmed.length >= 60 &&
    /\b(bug|fix|error|fail|failing|issue|exception|traceback|crash|patch|broken|incorrect|regression|implement|add\s+support|perbaiki|galat|rusak)\b/i.test(
      trimmed
    )
  ) {
    return {
      reason: "giant_repo_fast_scout",
      tasks: [
        {
          role: "Suspect File Locator",
          preset: "researcher",
          allowWrite: false,
          prompt: `Giant repo (${input.repoFileCount} files). Use search_code and find_symbol to locate the top 3-5 exact suspect source files and line numbers for:\n"${clippedRequest}"\nReturn ONLY a terse path:line bullet list (<= 650 chars) with zero prose.`,
        },
        {
          role: "Test & Repro Scout",
          preset: "verifier",
          allowWrite: false,
          prompt: `Giant repo (${input.repoFileCount} files). Locate the exact existing test file(s) and targeted test command covering:\n"${clippedRequest}"\nUse search_code/list_files. Return ONLY exact test path(s) and command (<= 550 chars).`,
        },
      ],
    };
  }

  return null;
}

interface RunSubagentOptions {
  spec: SubagentTaskSpec;
  modelChain: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  /** Optional real workspace cwd to persist for resumable sessions (e.g. when running inside an ephemeral Git worktree). */
  persistLocalCwd?: string;
  allowMutations: boolean;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  maxTokens?: number;
  /** Disable all tool definitions for pure 1-shot synthesis stages (prevents wasted tool loops & hallucinated file reads). */
  disableTools?: boolean;
  reuseId?: string;
  existingMessages?: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  onProgress?: (update: SubagentRunResult) => void;
  onStepLabel?: (label: string) => void;
}

const EXPLICIT_SUBAGENT_PRESETS = new Set<SubagentPreset>([
  "planner",
  "verifier",
  "reviewer",
  "coder",
  "researcher",
]);

/**
 * Maps an explicit preset or freeform role label to a specialized sub-agent preset.
 */
export function resolveSubagentPreset(role: string, explicitPreset?: string): SubagentPreset {
  if (explicitPreset && EXPLICIT_SUBAGENT_PRESETS.has(explicitPreset as SubagentPreset)) {
    return explicitPreset as SubagentPreset;
  }
  const lower = role.toLowerCase();
  if (/\b(plan|planner|architect|design)\b/.test(lower)) return "planner";
  if (/\b(verify|verifier|test|qa|check)\b/.test(lower)) return "verifier";
  if (/\b(review|reviewer|audit|security|lint)\b/.test(lower)) return "reviewer";
  if (/\b(code|coder|implement|fix|refactor|engineer|dev)\b/.test(lower)) return "coder";
  if (/\b(research|researcher|explore|investigate|docs|web)\b/.test(lower)) return "researcher";
  return "custom";
}

/**
 * Returns execution capabilities and role-specific instructions for a sub-agent preset.
 */
export function getSubagentCapabilities(
  preset: SubagentPreset,
  canUseLocalFs: boolean,
  allowWrite: boolean
): { canWrite: boolean; canVerify: boolean; systemGuidance: string } {
  switch (preset) {
    case "planner":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Focus exclusively on inspecting the codebase, symbols, and dependency graph without mutating files. Return an ordered implementation plan citing exact verified file paths, risks, and verification commands.",
      };
    case "verifier":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Run run_verification and inspect git diffs/errors without mutating files. Return exact exit codes and failing file:line evidence.",
      };
    case "reviewer":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Inspect git diffs and code for bugs, security issues, and regressions. Return severity-ranked findings citing exact path:line locations.",
      };
    case "coder":
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: canUseLocalFs,
        systemGuidance:
          "Read target files before editing, apply minimal surgical edits, and verify changes with run_verification.",
      };
    case "researcher":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Gather live web documentation or codebase facts and return a concise evidence pack with exact URL or file citations.",
      };
    case "custom":
    default:
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: Boolean(allowWrite && canUseLocalFs),
        systemGuidance:
          "Complete your assigned subtask carefully using only verified tool outputs.",
      };
  }
}

function buildSubagentTools(
  canUseLocalFs: boolean,
  canWrite: boolean,
  canVerify: boolean,
  localCwd: string
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
    {
      type: "function",
      function: {
        name: "list_files",
        description: canUseLocalFs
          ? `List files and folders in ${localCwd} or a given path.`
          : "List workspace files.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Optional folder path" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description:
          "Read a file's contents with 1-based hash-anchored line prefixes (`42#a9f: ...`). Use those anchors directly in `edit_file` (`start_anchor`/`end_anchor`/`insert_after`).",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "File path to read" },
            start_line: { type: "number", description: "Optional 1-based start line" },
            end_line: { type: "number", description: "Optional 1-based end line" },
          },
          required: ["path"],
        },
      },
    },
    ...(canUseLocalFs
      ? [
          {
            type: "function" as const,
            function: {
              name: "repo_map",
              description:
                "Query the incremental SQLite AST symbol index (scales to 15k files) for a compact Repo Map of top modules, central files, and exported symbol spans.",
              parameters: {
                type: "object",
                properties: {
                  focus_query: { type: "string", description: "Optional keywords/symbol names to rank to top" },
                  subpath: { type: "string", description: "Optional subfolder prefix" },
                  max_tokens: { type: "number", description: "Optional token budget (default 900)" },
                },
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "find_callers",
              description:
                "Query SQLite AST symbol graph for exact symbol definitions, caller sites grouped by enclosing function, and importing files.",
              parameters: {
                type: "object",
                properties: {
                  symbol: { type: "string", description: "Symbol or Class.method name" },
                  file_hint: { type: "string", description: "Optional partial file path" },
                },
                required: ["symbol"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "read_symbol",
              description:
                "Read ONLY the exact line span of a function/class/method with `line#hash:` anchors ready for hash-anchored `edit_file`.",
              parameters: {
                type: "object",
                properties: {
                  symbol: { type: "string", description: "Exact symbol or Class.method name" },
                  file_hint: { type: "string", description: "Optional partial file path" },
                },
                required: ["symbol"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "lsp_query",
              description:
                "Compiler-grade persistent LSP query (TypeScript LanguageService <30ms + stdio LSP) for definition, references, hover type signature, or cross-file diagnostics.",
              parameters: {
                type: "object",
                properties: {
                  action: { type: "string", enum: ["definition", "references", "hover", "diagnostics"] },
                  path: { type: "string", description: "File path" },
                  line: { type: "number", description: "Optional 1-based line" },
                  column: { type: "number", description: "Optional 1-based column" },
                  symbol: { type: "string", description: "Optional symbol name" },
                },
                required: ["action", "path"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "semantic_code_search",
              description:
                "Hybrid Semantic Vector + BM25 + AST chunk search (RRF) for conceptual queries without knowing exact symbol names.",
              parameters: {
                type: "object",
                properties: {
                  query: { type: "string", description: "Conceptual or natural-language search query" },
                  subpath: { type: "string", description: "Optional subdirectory prefix" },
                  limit: { type: "number", description: "Optional max results (default 8)" },
                },
                required: ["query"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "search_code",
              description: "Fast ripgrep-style search across codebase files returning file:line matches.",
              parameters: {
                type: "object",
                properties: {
                  query: { type: "string", description: "Text or regex pattern to search" },
                  path: { type: "string", description: "Optional subfolder" },
                  extension: { type: "string", description: "Optional extension filter (e.g. ts, tsx, py, rs)" },
                },
                required: ["query"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "find_symbol",
              description: "Find symbol definitions and all callers/references across the codebase.",
              parameters: {
                type: "object",
                properties: {
                  symbol: { type: "string", description: "Function, class, type, or variable name" },
                },
                required: ["symbol"],
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "get_dependency_graph",
              description: "Analyze import/export dependency graph and reverse importers for a file or workspace.",
              parameters: {
                type: "object",
                properties: {
                  focus_file: { type: "string", description: "Optional relative file path to inspect" },
                },
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "git_inspect",
              description: "Inspect Git status, diff, staged changes, log, or blame in the workspace.",
              parameters: {
                type: "object",
                properties: {
                  mode: { type: "string", enum: ["status", "diff", "staged", "log", "blame"] },
                  target: { type: "string" },
                },
                required: ["mode"],
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "deep_research",
        description:
          "Run Bitter Deep Research multi-angle parallel web investigation across live sources and return a numbered evidence pack.",
        parameters: {
          type: "object",
          properties: {
            topic: { type: "string", description: "Research topic" },
            max_sources: { type: "number", description: "Max unique sources (3-6)" },
          },
          required: ["topic"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "web_search",
        description: "Search the live internet and return titles, URLs, and snippets.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            max_results: { type: "number", description: "Max results (1-8)" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "scrape_url",
        description: "Scrape a public URL into clean Markdown.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "Public http/https URL" },
          },
          required: ["url"],
        },
      },
    },
  ];

  if (canUseLocalFs && canVerify) {
    tools.push({
      type: "function",
      function: {
        name: "run_verification",
        description: "Run the project's typecheck, lint, test, or build verification automatically.",
        parameters: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["auto", "typecheck", "lint", "test", "build"] },
          },
        },
      },
    });
  }

  if (canUseLocalFs && canWrite) {
    tools.push(
      {
        type: "function",
        function: {
          name: "edit_file",
          description:
            "Surgically edit a local file via hash-anchored line ranges (`start_anchor`/`end_anchor`/`insert_after` from `read_file`/`read_symbol`), atomic batch `edits`, or exact `target`+`replacement`.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path" },
              start_anchor: { type: "string", description: "Start anchor e.g. '42#a9f'" },
              end_anchor: { type: "string", description: "Optional end anchor e.g. '58#c1d'" },
              insert_after: { type: "string", description: "Anchor to insert lines after" },
              target: { type: "string", description: "Exact existing text block" },
              replacement: { type: "string", description: "Replacement text block" },
              replace_all: { type: "boolean" },
              edits: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    start_anchor: { type: "string" },
                    end_anchor: { type: "string" },
                    insert_after: { type: "string" },
                    target: { type: "string" },
                    replacement: { type: "string" },
                    replace_all: { type: "boolean" },
                  },
                },
              },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "write_file",
          description: "Create or overwrite a local file on disk.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path" },
              content: { type: "string", description: "Full new file content" },
            },
            required: ["path", "content"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "run_command",
          description: "Run a safe shell command in the workspace directory.",
          parameters: {
            type: "object",
            properties: {
              command: { type: "string" },
            },
            required: ["command"],
          },
        },
      }
    );
  }

  return tools;
}

function stripRawToolMarkup(text: string): string {
  const cleaned = sanitizeHistoryAssistantText(text)
    .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*$/gi, "")
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, "");
  return cleaned.trim();
}

export async function runSingleSubagent(opts: RunSubagentOptions): Promise<SubagentRunResult> {
  const {
    spec,
    modelChain,
    canUseLocalFs,
    localCwd,
    allowMutations,
    fileMap,
    signal,
    maxSteps = 8,
    perStepTimeoutMs = 35_000,
    maxTokens,
    disableTools = false,
    onProgress,
    onStepLabel,
  } = opts;
  const effectiveMaxTokens = maxTokens ?? (disableTools ? 8192 : 4096);

  const id = opts.reuseId?.trim() || `sub_${randomUUID().slice(0, 8)}`;
  const t0 = Date.now();
  const preset = resolveSubagentPreset(spec.role, spec.preset);
  const caps = getSubagentCapabilities(
    preset,
    canUseLocalFs,
    Boolean(spec.allowWrite && allowMutations)
  );
  const canWrite = disableTools ? false : caps.canWrite;
  const canVerify = disableTools ? false : caps.canVerify;
  const tools = disableTools ? [] : buildSubagentTools(canUseLocalFs, canWrite, canVerify, localCwd);
  const loopBreaker = new ToolLoopBreaker(3, 5);
  const subCheckpointId = opts.checkpointId || `cp_sub_${Date.now()}_${id}`;

  const state: SubagentRunResult = {
    id,
    role: spec.role.trim() || "Sub-Agent",
    prompt: spec.prompt.trim(),
    status: "running",
    stepsCount: 0,
    summary: "",
  };
  onProgress?.({ ...state });

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] =
    opts.existingMessages && opts.existingMessages.length > 0
      ? [
          ...opts.existingMessages,
          {
            role: "user",
            content: state.prompt,
          },
        ]
      : [
          {
            role: "system",
            content: [
              `You are a focused Bitter AI Sub-Agent assigned the role: "${state.role}" (Preset: ${preset}).`,
              `Working directory: ${localCwd}`,
              `Permissions: ${canWrite ? "Read, Verify, Web Research, and Write Local Files" : canVerify ? "Read-Only, Project Verification, & Web Research" : "Read-Only & Web Research"}.`,
              caps.systemGuidance,
              "Complete your assigned subtask thoroughly using your tools, then return a concise, high-signal, factual report (file paths, findings, code details, or changes made) for the coordinator agent.",
            ].join("\n"),
          },
          {
            role: "user",
            content: state.prompt,
          },
        ];

  const callModelWithTimeout = async (
    withTools: boolean
  ): Promise<OpenAI.Chat.Completions.ChatCompletionMessage> => {
    let lastErr: unknown = null;
    for (const candidate of modelChain.slice(0, 6)) {
      const { client, upstreamModel } = getClientForModel(candidate);
      const attemptAbort = new AbortController();
      let timedOut = false;
      const onParentAbort = () => attemptAbort.abort(signal.reason);
      signal.addEventListener("abort", onParentAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        attemptAbort.abort(new Error(`Sub-agent step timed out after ${Math.round(perStepTimeoutMs / 1000)}s`));
      }, perStepTimeoutMs);

      try {
        const resp = await client.chat.completions.create(
          {
            model: upstreamModel,
            messages,
            ...(withTools ? { tools } : {}),
            max_tokens: effectiveMaxTokens,
          },
          { signal: attemptAbort.signal }
        );
        const msg = resp.choices?.[0]?.message;
        if (msg) {
          state.modelUsed = candidate;
          return msg;
        }
      } catch (err) {
        if (signal.aborted) {
          throw signal.reason instanceof Error
            ? signal.reason
            : typeof signal.reason === "string" && signal.reason.trim()
              ? new Error(signal.reason)
              : new Error("Aborted");
        }
        lastErr = timedOut
          ? new Error(`Sub-agent model ${candidate} timed out`)
          : err;
        const info = isRateLimitOrRetryableError(lastErr);
        if (timedOut || info.retryable) {
          markModelTemporarilyUnavailable(candidate);
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onParentAbort);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Sub-agent model failed");
  };

  try {
    let finalSummary = "";
    let endedOnToolCalls = false;
    let editedAnyFile = false;
    let verifiedProject = false;
    let autoVerifyRan = false;
    const boundedMaxSteps = disableTools ? 1 : Math.max(4, Math.min(18, maxSteps));

    for (let step = 0; step < boundedMaxSteps; step++) {
      if (signal.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : typeof signal.reason === "string" && signal.reason.trim()
            ? new Error(signal.reason)
            : new Error("Aborted");
      }

      if (step > 0) {
        const compressed = compressConversationHistory(
          messages as unknown as ChatCompressionMessage[],
          32_000
        );
        messages.splice(
          0,
          messages.length,
          ...(compressed as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
        );
      }

      const responseMsg = await callModelWithTimeout(!disableTools && tools.length > 0);
      const contentText = (responseMsg.content || "").trim();
      let toolCalls = disableTools ? [] : (responseMsg.tool_calls ?? []);

      if (!disableTools && toolCalls.length === 0 && contentText) {
        const fallback = normalizeToolCalls(extractFallbackToolCalls(contentText));
        if (fallback.length > 0) {
          toolCalls = fallback.map((fc) => ({
            id: fc.id,
            type: "function" as const,
            function: {
              name: fc.name,
              arguments: fc.arguments,
            },
          }));
        }
      }

      const cleanedText = stripRawToolMarkup(contentText);
      if (cleanedText) {
        finalSummary = cleanedText;
      }

      if (toolCalls.length === 0) {
        // Autonomous self-heal verification for background coding agents
        if (canWrite && editedAnyFile && !verifiedProject && !autoVerifyRan && step < boundedMaxSteps - 1) {
          autoVerifyRan = true;
          onStepLabel?.("Running automatic verification...");
          const ver = await runProjectVerification(localCwd, "auto");
          if (ver.exitCode === 0) {
            verifiedProject = true;
            endedOnToolCalls = false;
            break;
          }
          messages.push({
            role: "assistant",
            content: contentText || "Applied edits.",
          });
          messages.push({
            role: "user",
            content: `Verification failed (${ver.command}, exit ${ver.exitCode}). Fix ALL errors below with edit_file and re-run run_verification:\n${(ver.output || "").slice(0, 4000)}`,
          });
          continue;
        }
        endedOnToolCalls = false;
        break;
      }

      endedOnToolCalls = true;
      messages.push({
        role: "assistant",
        content: responseMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        state.stepsCount += 1;
        onProgress?.({ ...state });
        onStepLabel?.(`${tc.function.name}`);

        let args: Record<string, unknown> = {};
        try {
          args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          args = {};
        }

        const resolvedLoopPath =
          canUseLocalFs && typeof args.path === "string" && args.path.trim()
            ? resolveLocalPath(args.path, localCwd)
            : typeof args.path === "string"
              ? args.path
              : undefined;
        const loopCheck = loopBreaker.checkAndRecord(
          tc.function.name,
          tc.function.arguments || "{}",
          resolvedLoopPath
        );
        if (!loopCheck.allowed) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              blocked: true,
              reason: loopCheck.reason,
              error: loopCheck.message,
            }),
          });
          continue;
        }

        let toolOut = "";
        if (tc.function.name === "list_files") {
          if (canUseLocalFs) {
            const listed = listLocalEntries(
              typeof args.path === "string" ? args.path : undefined,
              localCwd
            );
            toolOut = JSON.stringify(listed);
          } else {
            toolOut = JSON.stringify({ entries: Array.from(fileMap.keys()) });
          }
        } else if (tc.function.name === "read_file") {
          const p = String(args.path ?? "");
          const startLine = typeof args.start_line === "number" ? args.start_line : undefined;
          const endLine = typeof args.end_line === "number" ? args.end_line : undefined;
          onStepLabel?.(`Read ${p.split(/[\\/]/).pop() || p}`);
          if (canUseLocalFs) {
            const res = readLocalFile(p, localCwd);
            const numberedContent = res.content
              ? formatFileWithHashAnchors(res.content, startLine, endLine).slice(0, 32_000)
              : undefined;
            toolOut = JSON.stringify({
              path: res.resolvedPath,
              content: numberedContent,
              error: res.error,
            });
          } else {
            const rawContent = fileMap.get(p);
            const numberedContent =
              rawContent !== undefined
                ? formatFileWithHashAnchors(rawContent, startLine, endLine).slice(0, 32_000)
                : null;
            toolOut = JSON.stringify({
              path: p,
              content: numberedContent,
              error: fileMap.has(p) ? undefined : "File not found",
            });
          }
        } else if (tc.function.name === "repo_map" && canUseLocalFs) {
          const res = generateRepoMap(localCwd, {
            focusQuery: typeof args.focus_query === "string" ? args.focus_query : undefined,
            subpath: typeof args.subpath === "string" ? args.subpath : undefined,
            maxTokens: typeof args.max_tokens === "number" ? args.max_tokens : 900,
          });
          toolOut = res.ok ? res.formattedMap : JSON.stringify(res);
        } else if (tc.function.name === "find_callers" && canUseLocalFs) {
          const res = findSymbolCallers(localCwd, String(args.symbol ?? ""), {
            fileHint: typeof args.file_hint === "string" ? args.file_hint : undefined,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "read_symbol" && canUseLocalFs) {
          const res = readSymbolSource(localCwd, String(args.symbol ?? ""), {
            fileHint: typeof args.file_hint === "string" ? args.file_hint : undefined,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "lsp_query" && canUseLocalFs) {
          const rawAct = String(args.action ?? "definition");
          const action =
            rawAct === "references" || rawAct === "hover" || rawAct === "diagnostics"
              ? rawAct
              : "definition";
          const res = await queryLspSymbol({
            cwd: localCwd,
            action,
            filePath: String(args.path ?? ""),
            line: typeof args.line === "number" ? args.line : undefined,
            column: typeof args.column === "number" ? args.column : undefined,
            symbol: typeof args.symbol === "string" ? args.symbol : undefined,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "semantic_code_search" && canUseLocalFs) {
          const res = semanticCodeSearch(localCwd, String(args.query ?? ""), {
            subpath: typeof args.subpath === "string" ? args.subpath : undefined,
            limit: typeof args.limit === "number" ? args.limit : 8,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "search_code" && canUseLocalFs) {
          const res = searchCodeInWorkspace(localCwd, String(args.query ?? ""), {
            subpath: typeof args.path === "string" ? args.path : undefined,
            extension: typeof args.extension === "string" ? args.extension : undefined,
            maxMatches: 40,
          });
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "find_symbol" && canUseLocalFs) {
          const res = findSymbolInWorkspace(localCwd, String(args.symbol ?? ""));
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "get_dependency_graph" && canUseLocalFs) {
          const res = buildDependencyGraph(
            localCwd,
            typeof args.focus_file === "string" ? args.focus_file : undefined
          );
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "git_inspect" && canUseLocalFs) {
          const modeRaw = String(args.mode ?? "status");
          const mode =
            modeRaw === "diff" ||
            modeRaw === "staged" ||
            modeRaw === "log" ||
            modeRaw === "blame"
              ? modeRaw
              : "status";
          const res = await runGitInspect(
            localCwd,
            mode,
            typeof args.target === "string" ? args.target : undefined
          );
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "edit_file" && canWrite) {
          const p = String(args.path ?? "");
          onStepLabel?.(`Edit ${p.split(/[\\/]/).pop() || p}`);
          await recordFileCheckpointSnapshot({
            checkpointId: subCheckpointId,
            owner: opts.checkpointOwner,
            cwd: localCwd,
            targetPath: resolveLocalPath(p, localCwd),
            label: `Sub-agent (${state.role}) snapshot`,
          });
          const rawEdits = Array.isArray(args.edits) ? args.edits : null;
          const startAnchor = String(args.start_anchor ?? args.startAnchor ?? "").trim();
          const endAnchor = String(args.end_anchor ?? args.endAnchor ?? "").trim();
          const insertAfter = String(args.insert_after ?? args.insertAfter ?? "").trim();
          const res =
            rawEdits && rawEdits.length > 0
              ? editLocalFileBatch(
                  p,
                  rawEdits.map((item: unknown) => {
                    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
                    const sAnc = String(rec.start_anchor ?? rec.startAnchor ?? "").trim();
                    const eAnc = String(rec.end_anchor ?? rec.endAnchor ?? "").trim();
                    const insAnc = String(rec.insert_after ?? rec.insertAfter ?? "").trim();
                    return {
                      ...(sAnc ? { start_anchor: sAnc } : {}),
                      ...(eAnc ? { end_anchor: eAnc } : {}),
                      ...(insAnc ? { insert_after: insAnc } : {}),
                      target: String(rec.target ?? rec.old_string ?? ""),
                      replacement: String(rec.replacement ?? rec.new_string ?? ""),
                      replaceAll: Boolean(rec.replace_all ?? rec.replaceAll),
                    };
                  }),
                  localCwd
                )
              : startAnchor || insertAfter
                ? editLocalFileBatch(
                    p,
                    [
                      {
                        ...(startAnchor ? { start_anchor: startAnchor } : {}),
                        ...(endAnchor ? { end_anchor: endAnchor } : {}),
                        ...(insertAfter ? { insert_after: insertAfter } : {}),
                        replacement: String(args.replacement ?? ""),
                      },
                    ],
                    localCwd
                  )
                : editLocalFileSurgical(
                    p,
                    String(args.target ?? ""),
                    String(args.replacement ?? ""),
                    localCwd,
                    Boolean(args.replace_all)
                  );
          if (res.ok) {
            editedAnyFile = true;
            invalidateDiagnosticsCache(res.resolvedPath, localCwd);
            reindexFileInCodeGraph(localCwd, res.resolvedPath);
          }
          const qualityWarnings = res.ok
            ? scanProposedCodeQuality(res.resolvedPath, res.proposedContent)
            : [];
          const editDiagnostics = res.ok
            ? await getFileDiagnostics(res.resolvedPath, localCwd)
            : null;
          toolOut = JSON.stringify({
            applied: res.ok,
            path: res.resolvedPath,
            replacementsCount: res.replacementsCount,
            error: res.error,
            ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
            ...(editDiagnostics && editDiagnostics.diagnostics.length > 0
              ? { diagnostics: editDiagnostics.diagnostics, diagnosticsSummary: editDiagnostics.summary }
              : {}),
          });
        } else if (tc.function.name === "write_file" && canWrite) {
          try {
            const p = String(args.path ?? "");
            const content = String(args.content ?? "");
            onStepLabel?.(`Write ${p.split(/[\\/]/).pop() || p}`);
            const resolvedTarget = resolveLocalPath(p, localCwd);
            const existing = readLocalFile(resolvedTarget, localCwd);
            const overwriteCheck = validateDestructiveOverwrite({
              targetPath: resolvedTarget,
              existingContent: existing.content ?? "",
              proposedContent: content,
            });
            if (!overwriteCheck.allowed) {
              toolOut = JSON.stringify({
                ok: false,
                blocked: true,
                error: overwriteCheck.reason,
              });
            } else {
              await recordFileCheckpointSnapshot({
                checkpointId: subCheckpointId,
                owner: opts.checkpointOwner,
                cwd: localCwd,
                targetPath: resolvedTarget,
                label: `Sub-agent (${state.role}) snapshot`,
              });
              const written = writeLocalFile(p, content, localCwd);
              editedAnyFile = true;
              invalidateDiagnosticsCache(written, localCwd);
              reindexFileInCodeGraph(localCwd, written);
              const qualityWarnings = scanProposedCodeQuality(written, content);
              const writeDiagnostics = await getFileDiagnostics(written, localCwd);
              toolOut = JSON.stringify({
                ok: true,
                path: written,
                ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
                ...(writeDiagnostics.diagnostics.length > 0
                  ? { diagnostics: writeDiagnostics.diagnostics, diagnosticsSummary: writeDiagnostics.summary }
                  : {}),
              });
            }
          } catch (err) {
            toolOut = JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : "Failed to write file",
            });
          }
        } else if (tc.function.name === "run_verification" && canVerify) {
          const rawKind = String(args.kind ?? "auto");
          const kind =
            rawKind === "typecheck" ||
            rawKind === "lint" ||
            rawKind === "test" ||
            rawKind === "build"
              ? rawKind
              : "auto";
          onStepLabel?.(`Verify (${kind})`);
          const res = await runProjectVerification(localCwd, kind);
          if (res.exitCode === 0) verifiedProject = true;
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "run_command" && canWrite) {
          const cmd = String(args.command ?? "");
          const policy = evaluateLocalCommandPolicy(cmd);
          if (!policy.allowed) {
            toolOut = JSON.stringify({ ok: false, blocked: true, reason: policy.reason });
          } else {
            onStepLabel?.(`Run ${cmd.slice(0, 32)}`);
            const res = await executeLocalShellCommand(cmd, localCwd);
            toolOut = JSON.stringify(res);
          }
        } else if (tc.function.name === "deep_research") {
          const topic = String(args.topic ?? "");
          onStepLabel?.(`Deep research: ${topic.slice(0, 28)}`);
          const res = await runDeepResearch(topic, {
            maxSources: typeof args.max_sources === "number" ? args.max_sources : 5,
          });
          toolOut = JSON.stringify(
            res.ok
              ? { ok: true, sources: res.sources, evidence: res.evidenceBlock.slice(0, 12_000) }
              : { ok: false, error: res.error }
          );
        } else if (tc.function.name === "web_search") {
          const q = String(args.query ?? "");
          const res = await runWebSearch(q, typeof args.max_results === "number" ? args.max_results : 6);
          toolOut = JSON.stringify(res);
        } else if (tc.function.name === "scrape_url") {
          const res = await scrapeWebUrl(String(args.url ?? ""), "markdown");
          toolOut = JSON.stringify({
            ...res,
            content: res.content?.slice(0, 12_000),
          });
        } else {
          toolOut = JSON.stringify({ error: `Tool ${tc.function.name} not permitted in sub-agent.` });
        }

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: toolOut,
        });
      }
    }

    // If the sub-agent used all tool steps or produced empty visible summary, run one synthesis pass without tools
    // so gathered findings are NEVER silently discarded.
    if ((endedOnToolCalls || !finalSummary) && !signal.aborted) {
      messages.push({
        role: "user",
        content:
          "You have reached your tool budget. Synthesize everything you gathered above into a concise, high-signal factual report for the coordinator agent.",
      });
      const synthesisMsg = await callModelWithTimeout(false);
      const synthText = stripRawToolMarkup(synthesisMsg.content || "");
      if (synthText) {
        finalSummary = synthText;
      }
    }

    state.status = "done";
    state.summary = compressSubagentOutput(
      finalSummary || "Sub-agent completed its inspection."
    );
    state.durationMs = Date.now() - t0;
    saveSubagentSession({
      id: state.id,
      role: state.role,
      preset,
      allowWrite: canWrite,
      canUseLocalFs,
      localCwd: opts.persistLocalCwd || localCwd,
      allowMutations,
      modelChain,
      messages: trimSubagentMessagesAtomically(messages, 28),
      lastUsedAt: Date.now(),
    });
    onProgress?.({ ...state });
    return state;
  } catch (err) {
    state.status = "failed";
    state.durationMs = Date.now() - t0;
    state.error = err instanceof Error ? err.message : "Sub-agent failed";
    state.summary = `Failed: ${state.error}`;
    onProgress?.({ ...state });
    return state;
  }
}

/**
 * Resumes an existing stateful sub-agent by `subagentId`, preserving its prior tool history
 * and findings so the coordinator can ask targeted follow-ups without paying cold-start cost.
 */
export async function resumeSubagentSession(params: {
  subagentId: string;
  message: string;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  onProgress?: (update: SubagentRunResult) => void;
  /** Optional deterministic override for Arena testing without live network calls. */
  runnerOverride?: (session: PersistedSubagentSession, message: string) => Promise<string>;
}): Promise<SubagentRunResult> {
  const sess = getSubagentSession(params.subagentId);
  if (!sess) {
    return {
      id: params.subagentId,
      role: "Unknown Sub-Agent",
      prompt: params.message,
      status: "failed",
      stepsCount: 0,
      summary: `Sub-agent session "${params.subagentId}" not found or expired.`,
      error: "Session not found",
    };
  }
  if (params.runnerOverride) {
    const t0 = Date.now();
    const reply = compressSubagentOutput(await params.runnerOverride(sess, params.message));
    sess.messages.push({ role: "user", content: params.message });
    sess.messages.push({ role: "assistant", content: reply });
    saveSubagentSession(sess);
    return {
      id: sess.id,
      role: sess.role,
      prompt: params.message,
      status: "done",
      stepsCount: 1,
      summary: reply,
      durationMs: Date.now() - t0,
    };
  }

  return runSingleSubagent({
    spec: {
      role: sess.role,
      preset: sess.preset,
      allowWrite: sess.allowWrite,
      prompt: params.message,
    },
    modelChain: sess.modelChain,
    canUseLocalFs: sess.canUseLocalFs,
    localCwd: sess.localCwd,
    allowMutations: sess.allowMutations,
    fileMap: params.fileMap,
    signal: params.signal,
    checkpointId: params.checkpointId,
    checkpointOwner: params.checkpointOwner,
    maxSteps: params.maxSteps ?? 6,
    perStepTimeoutMs: params.perStepTimeoutMs,
    reuseId: sess.id,
    existingMessages: sess.messages,
    onProgress: params.onProgress,
  });
}

function runGitSafe(cwd: string, args: string[], timeoutMs = 20_000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, stdout: stdout || "", stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout || ""),
      stderr: String(e.stderr || e.message || "git error"),
    };
  }
}

/**
 * Runs a writer sub-agent inside an isolated detached Git worktree so parallel coders
 * NEVER collide on disk, extracts its clean unified diff, merges it back into `localCwd`,
 * and guarantees 0 leaked worktrees in `finally`.
 */
const worktreeGitLocks = new Map<string, Promise<unknown>>();

async function withRepoGitLock<T>(repoRoot: string, fn: () => Promise<T> | T): Promise<T> {
  const key = path.resolve(repoRoot).toLowerCase();
  const prev = worktreeGitLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  worktreeGitLocks.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (worktreeGitLocks.get(key) === tail) {
      worktreeGitLocks.delete(key);
    }
  }
}

/**
 * Trims subagent history to at most `maxCount` messages while preserving `messages[0]`
 * (system prompt) and never splitting an `assistant(tool_calls)` from its `tool` replies.
 */
function trimSubagentMessagesAtomically(
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
  maxCount = 28
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  if (messages.length <= maxCount) return messages;
  const hasLeadingSystem = messages[0]?.role === "system";
  const head = hasLeadingSystem ? [messages[0]] : [];
  const rest = hasLeadingSystem ? messages.slice(1) : messages;

  // Group rest into atomic units (assistant+tool_calls + subsequent tool messages)
  const groups: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  for (let i = 0; i < rest.length; i++) {
    const msg = rest[i];
    if (
      msg.role === "assistant" &&
      "tool_calls" in msg &&
      Array.isArray(msg.tool_calls) &&
      msg.tool_calls.length > 0
    ) {
      const grp: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [msg];
      while (i + 1 < rest.length && rest[i + 1].role === "tool") {
        grp.push(rest[++i]);
      }
      groups.push(grp);
    } else if (msg.role === "tool") {
      // Skip orphaned leading tool message if any
      if (groups.length > 0) {
        groups[groups.length - 1].push(msg);
      }
    } else {
      groups.push([msg]);
    }
  }

  const budget = Math.max(2, maxCount - head.length);
  const kept: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  let count = 0;
  for (let g = groups.length - 1; g >= 0; g--) {
    const grp = groups[g];
    if (count + grp.length > budget && kept.length > 0) break;
    kept.push(grp);
    count += grp.length;
  }
  kept.reverse();
  return [...head, ...kept.flat()];
}

export async function runWorktreeIsolatedSubagent(
  opts: RunSubagentOptions & {
    /** Optional deterministic runner for live-Git Arena testing without live LLM calls. */
    worktreeRunnerOverride?: (worktreeDir: string) => Promise<{ status: "done" | "failed"; summary: string }>;
  }
): Promise<SubagentRunResult & { mergedBack?: boolean; patchBytes?: number; mergeConflict?: string }> {
  const t0 = Date.now();
  const topRes = runGitSafe(opts.localCwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok || !topRes.stdout.trim()) {
    // Non-git folder: fall back cleanly to inherited workspace
    return runSingleSubagent(opts);
  }
  const repoRoot = topRes.stdout.trim();
  const wtId = `subwt_${randomUUID().slice(0, 8)}`;
  const wtDir = path.join(os.tmpdir(), `bitter-${wtId}`);

  const addRes = await withRepoGitLock(repoRoot, () =>
    runGitSafe(repoRoot, ["worktree", "add", "--detach", wtDir, "HEAD"])
  );
  if (!addRes.ok) {
    return runSingleSubagent(opts);
  }

  // Preserve monorepo subfolder offset inside the worktree
  const relSub = path.relative(repoRoot, path.resolve(opts.localCwd));
  const wtEffectiveCwd =
    relSub && !relSub.startsWith("..") && !path.isAbsolute(relSub)
      ? path.join(wtDir, relSub)
      : wtDir;

  let subRes: SubagentRunResult;
  let patchText = "";
  try {
    if (opts.worktreeRunnerOverride) {
      const ov = await opts.worktreeRunnerOverride(wtDir);
      subRes = {
        id: opts.reuseId || wtId,
        role: opts.spec.role.trim() || "Worktree Coder",
        prompt: opts.spec.prompt.trim(),
        status: ov.status,
        stepsCount: 1,
        summary: compressSubagentOutput(ov.summary),
        durationMs: Date.now() - t0,
      };
    } else {
      subRes = await runSingleSubagent({
        ...opts,
        localCwd: wtEffectiveCwd,
        persistLocalCwd: opts.localCwd,
      });
    }

    // Stage intent-to-add for untracked files so `git diff HEAD` captures new files cleanly too
    runGitSafe(wtDir, ["add", "-N", "."]);
    const diffRes = runGitSafe(wtDir, ["diff", "--binary", "HEAD"]);
    if (diffRes.ok && diffRes.stdout.trim()) {
      patchText = diffRes.stdout;
    }
  } finally {
    await withRepoGitLock(repoRoot, () => {
      runGitSafe(repoRoot, ["worktree", "remove", "--force", wtDir]);
      runGitSafe(repoRoot, ["worktree", "prune"]);
    });
    try {
      if (fs.existsSync(wtDir)) {
        fs.rmSync(wtDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup race
    }
  }

  if (!patchText || subRes.status !== "done") {
    return { ...subRes, mergedBack: false, patchBytes: 0 };
  }

  const patchFile = path.join(os.tmpdir(), `bitter-${wtId}.patch`);
  try {
    fs.writeFileSync(patchFile, patchText, "utf8");
    const applyOutcome = await withRepoGitLock(repoRoot, () => {
      const applyRes = runGitSafe(repoRoot, ["apply", "--3way", "--whitespace=nowarn", patchFile]);
      if (applyRes.ok) return { ok: true as const, stderr: "" };
      const fallbackApply = runGitSafe(repoRoot, ["apply", "--whitespace=nowarn", patchFile]);
      if (fallbackApply.ok) return { ok: true as const, stderr: "" };
      return { ok: false as const, stderr: fallbackApply.stderr };
    });
    if (applyOutcome.ok) {
      return {
        ...subRes,
        summary: compressSubagentOutput(
          `${subRes.summary}\n[Worktree patch merged cleanly into main repo (${patchText.length} bytes)]`
        ),
        mergedBack: true,
        patchBytes: patchText.length,
      };
    }
    return {
      ...subRes,
      mergedBack: false,
      patchBytes: patchText.length,
      mergeConflict: applyOutcome.stderr.slice(0, 300),
      summary: compressSubagentOutput(
        `${subRes.summary}\n[Worktree merge conflict — apply manually or re-run sequentially: ${applyOutcome.stderr.slice(0, 220)}]`
      ),
    };
  } finally {
    try {
      fs.rmSync(patchFile, { force: true });
    } catch {
      // Ignore
    }
  }
}

export async function runParallelSubagents(params: {
  tasks: SubagentTaskSpec[];
  modelChain: string[];
  /** Optional live model catalog enabling automatic Tiered Fast/Smart routing per preset. */
  liveModels?: AvailableModel[];
  /** Optional primary frontier chain used for `coder` / mutating sub-agents. */
  smartModelChain?: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  maxConcurrency?: number;
  onGroupUpdate?: (agents: SubagentRunResult[]) => void;
}): Promise<SubagentRunResult[]> {
  const bounded = params.tasks.slice(0, MAX_PARALLEL_SUBAGENTS);
  const snapshots: SubagentRunResult[] = bounded.map((t, i) => ({
    id: `pending_${i}`,
    role: t.role.trim() || `Sub-Agent ${i + 1}`,
    prompt: t.prompt.trim(),
    status: "running",
    stepsCount: 0,
    summary: "",
  }));

  params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));

  const results: SubagentRunResult[] = new Array(bounded.length);
  const concurrency = Math.max(
    1,
    Math.min(
      bounded.length || 1,
      params.maxConcurrency ?? SUBAGENT_CONCURRENCY_LIMIT
    )
  );
  let nextIdx = 0;

  const runWorker = async () => {
    while (nextIdx < bounded.length) {
      const idx = nextIdx++;
      const spec = bounded[idx];
      const preset = resolveSubagentPreset(spec.role, spec.preset);
      const wantsWrite = Boolean(spec.allowWrite && params.allowMutations);
      const effectiveChain =
        spec.modelChainOverride && spec.modelChainOverride.length > 0
          ? spec.modelChainOverride
          : params.liveModels && params.liveModels.length > 0
            ? resolveTieredSubagentModelChain({
                preset,
                allowWrite: wantsWrite,
                liveModels: params.liveModels,
                fallbackChain:
                  preset === "coder" || wantsWrite
                    ? (params.smartModelChain ?? params.modelChain)
                    : params.modelChain,
              }).modelChain
            : params.modelChain;

      const commonOpts: RunSubagentOptions = {
        spec,
        modelChain: effectiveChain,
        canUseLocalFs: params.canUseLocalFs,
        localCwd: params.localCwd,
        allowMutations: params.allowMutations,
        fileMap: params.fileMap,
        signal: params.signal,
        checkpointId: params.checkpointId,
        checkpointOwner: params.checkpointOwner,
        maxSteps: params.maxSteps,
        perStepTimeoutMs: params.perStepTimeoutMs,
        onProgress: (update) => {
          snapshots[idx] = update;
          params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));
        },
      };

      const res =
        spec.workspace === "worktree" && wantsWrite && params.canUseLocalFs
          ? await runWorktreeIsolatedSubagent(commonOpts)
          : await runSingleSubagent(commonOpts);
      snapshots[idx] = res;
      results[idx] = res;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
