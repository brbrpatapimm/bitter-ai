import "server-only";
import { scanMemorySafety } from "@/lib/bitter-memory";
import {
  listScopedMemoriesByTopicPrefix,
  normalizeMemoryTopicKey,
  upsertEpisodicMemory,
  type EpisodicMemoryRecord,
} from "@/lib/memory-index";
import type { TurnToolTraceEntry, TurnTraceRecord } from "@/lib/chat/turn-state";

export const REPO_RULE_TOPIC_PREFIX = "repo-rule-";
export const DEFAULT_REPO_BRIEF_MAX_CHARS = 750; // Strictly <200 tokens

export type RepoOperationalRuleKind = "test_cmd" | "verify_cmd" | "build_cmd" | "pitfall";

export interface ExtractedRepoOperationalRule {
  kind: RepoOperationalRuleKind;
  topicKey: string;
  title: string;
  content: string;
  confidence: number;
}

const TEST_CMD_RE =
  /^(?:npx\s+|pnpm\s+|yarn\s+|bun\s+|uv\s+run\s+)?(?:node\s+--test\b|npm\s+(?:run\s+)?test(?::\S+)?\b|pnpm\s+test\b|yarn\s+test\b|bun\s+test\b|vitest\b|jest\b|mocha\b|ava\b|pytest\b|python(?:3)?\s+-m\s+(?:unittest|pytest)\b|cargo\s+test\b|go\s+test\b|dotnet\s+test\b|mvn\s+test\b|gradle\s+test\b)/i;

const VERIFY_CMD_RE =
  /^(?:npx\s+|pnpm\s+|yarn\s+|bun\s+|uv\s+run\s+)?(?:tsc\b|eslint\b|biome\b|ruff\b|mypy\b|flake8\b|pyright\b|cargo\s+(?:check|clippy)\b|go\s+vet\b|npm\s+run\s+(?:lint|typecheck|check|eval(?::\S+)?)\b|pnpm\s+(?:lint|typecheck)\b)/i;

const BUILD_CMD_RE =
  /^(?:npx\s+|pnpm\s+|yarn\s+|bun\s+)?(?:npm\s+run\s+build(?::\S+)?\b|pnpm\s+build\b|yarn\s+build\b|cargo\s+build\b|go\s+build\b|dotnet\s+build\b|vite\s+build\b|next\s+build\b)/i;

const UNSAFE_OR_EPHEMERAL_CMD_RE =
  /(?:rm\s+-rf|del\s+\/[fq]|remove-item|git\s+push|git\s+reset\s+--hard|curl\s+|wget\s+|invoke-webrequest|node\s+-e\b|python(?:3)?\s+-c\b|@['"]|<<\s*\w|password|token|secret|api[_-]?key|bearer\s+)/i;

const NON_ACTIONABLE_ERR_RE =
  /(?:rate\s*limit|429|econnreset|etimedout|timeout|aborted|socket hang up|network error)/i;

/**
 * Normalizes a workspace/repo scope into an isolated namespace (`repo:<normalized>`)
 * so repo-specific operational rules never collide with global episodic recall
 * and remain case-/slash-insensitive on Windows paths.
 */
export function normalizeRepoRuleScope(workspaceScope?: string, cwd?: string): string | null {
  // Prefer the canonical local directory (`cwd`) when present so operational rules stay
  // attached to the actual git repo across conversations even if workspaceId varies.
  const raw = (cwd || "").trim() || (workspaceScope || "").trim();
  if (!raw || raw.toLowerCase() === "global" || raw.toLowerCase() === "default") {
    return null;
  }
  const withoutPrefix = raw.replace(/^repo:/i, "").trim();
  if (!withoutPrefix) return null;

  const looksLikePath = /^[a-zA-Z]:[\\/]/.test(withoutPrefix) || withoutPrefix.startsWith("/");
  const normalized = looksLikePath
    ? withoutPrefix.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
    : withoutPrefix;

  return `repo:${normalized}`;
}

function sanitizeReusableCommand(raw: string): string | null {
  const singleLine = (raw || "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!singleLine || singleLine.length < 4 || singleLine.length > 240) return null;

  // Reject unsafe shell constructs across the full line
  if (UNSAFE_OR_EPHEMERAL_CMD_RE.test(singleLine)) return null;

  // Split PowerShell `;` chains (e.g. `cd "C:\repo"; node --test foo.test.mjs; git status -s`)
  // and pick the clean reusable segment matching a test/verify/build runner (or first clean cmd).
  const rawSegments = singleLine
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length >= 4 && !/^(?:cd|set-location|pushd|popd)\b/i.test(s));

  const candidates = rawSegments.length > 0 ? rawSegments : [singleLine];
  const cleanSegments: string[] = [];
  for (const seg of candidates) {
    if (seg.length < 4 || seg.length > 110) continue;
    if (/[&|]{1,2}|`|\$\(/.test(seg)) continue;
    if (UNSAFE_OR_EPHEMERAL_CMD_RE.test(seg)) continue;
    if (!scanMemorySafety(seg).safe) continue;
    cleanSegments.push(seg);
  }
  if (cleanSegments.length === 0) return null;

  // Prefer a segment recognized as a test/verify/build command over trailing `git status`
  const operational = cleanSegments.find((s) => classifyCommand(s) !== null);
  return operational ?? cleanSegments[0];
}

function formatDurationBadge(durationMs: number): string {
  const ms = Math.max(0, Math.round(durationMs));
  if (ms < 1000) return `~${Math.max(10, ms)}ms`;
  return `~${(ms / 1000).toFixed(1)}s`;
}

function extractPrimaryCommandToken(cmd: string): string {
  return cmd.trim().split(/\s+/)[0]?.toLowerCase() || "";
}

function classifyCommand(cmd: string): "test_cmd" | "verify_cmd" | "build_cmd" | null {
  if (TEST_CMD_RE.test(cmd)) return "test_cmd";
  if (VERIFY_CMD_RE.test(cmd)) return "verify_cmd";
  if (BUILD_CMD_RE.test(cmd)) return "build_cmd";
  return null;
}

function buildPitfallRule(
  failed: TurnToolTraceEntry,
  laterTools: TurnToolTraceEntry[]
): ExtractedRepoOperationalRule | null {
  const errText = (failed.error || "").replace(/\s+/g, " ").trim();
  if (!errText || NON_ACTIONABLE_ERR_RE.test(errText)) return null;

  // Pattern 1: Failed `run_command` recovered by a later passing `run_command`
  if (failed.name === "run_command" && failed.target) {
    const failedRaw = failed.target.replace(/\s+/g, " ").trim();
    if (!failedRaw || UNSAFE_OR_EPHEMERAL_CMD_RE.test(failedRaw)) return null;

    // PowerShell `&&` chaining failure recovered by `;` or clean single command
    if (
      /&&|\|\|/.test(failedRaw) &&
      /token|not a valid statement separator|unexpected/i.test(errText)
    ) {
      return {
        kind: "pitfall",
        topicKey: "repo-rule-pitfall-ps-chaining",
        title: "Pitfall: PowerShell chaining",
        content: "Avoid `&&`/`||` in Windows PowerShell 5.1; use `;` and check `$LASTEXITCODE`.",
        confidence: 0.92,
      };
    }

    const failedCmd = sanitizeReusableCommand(failedRaw);
    const failedClass = failedCmd ? classifyCommand(failedCmd) : null;
    const failedBin = extractPrimaryCommandToken(failedCmd || failedRaw);

    const recoveredCmdEntry = laterTools.find((t) => {
      if (t.name !== "run_command" || !t.ok || !t.target) return false;
      const cand = sanitizeReusableCommand(t.target);
      if (!cand) return false;
      if (failedCmd && cand.toLowerCase() === failedCmd.toLowerCase()) return false;
      const candClass = classifyCommand(cand);
      if (failedClass && candClass === failedClass) return true;
      const candBin = extractPrimaryCommandToken(cand);
      // e.g. `python3` failed -> `python` succeeded, or `pytest` failed -> `python -m unittest` succeeded
      return Boolean(failedBin && candBin && failedBin !== candBin && candClass !== null);
    });

    if (recoveredCmdEntry?.target) {
      const goodCmd = sanitizeReusableCommand(recoveredCmdEntry.target);
      if (goodCmd) {
        const badLabel = (failedCmd || failedRaw).slice(0, 42);
        const slug = normalizeMemoryTopicKey(`${badLabel} ${goodCmd}`).slice(0, 34);
        const ruleText = `Use \`${goodCmd}\` instead of \`${badLabel}\` (${errText.slice(0, 55)}).`;
        if (!scanMemorySafety(ruleText).safe) return null;
        return {
          kind: "pitfall",
          topicKey: `${REPO_RULE_TOPIC_PREFIX}pitfall-${slug}`,
          title: `Pitfall: ${badLabel}`,
          content: ruleText.slice(0, 170),
          confidence: 0.88,
        };
      }
    }

    // Command missing binary / script error even without direct same-class swap
    if (/(?:not recognized|command not found|missing script|enoent|cannot find module)/i.test(errText)) {
      const badLabel = (failedCmd || failedRaw).slice(0, 44);
      const slug = normalizeMemoryTopicKey(`cmd ${badLabel}`).slice(0, 34);
      const ruleText = `Avoid \`${badLabel}\` here (${errText.slice(0, 75)}).`;
      if (!scanMemorySafety(ruleText).safe) return null;
      return {
        kind: "pitfall",
        topicKey: `${REPO_RULE_TOPIC_PREFIX}pitfall-${slug}`,
        title: `Pitfall: ${badLabel}`,
        content: ruleText.slice(0, 170),
        confidence: 0.82,
      };
    }
  }

  // Pattern 2: Repeated edit/anchor failure in a specific file that later succeeded
  if (failed.name === "edit_file" && failed.target) {
    const recoveredEdit = laterTools.some(
      (t) => t.name === "edit_file" && t.ok && t.target === failed.target
    );
    if (recoveredEdit && /stale hash|anchor|crlf|encoding|not found/i.test(errText)) {
      const base = failed.target.split(/[\\/]/).pop() || failed.target;
      const slug = normalizeMemoryTopicKey(`edit ${base}`).slice(0, 34);
      const ruleText = `Re-read \`${base.slice(0, 40)}\` with fresh \`line#hash\` anchors before multi-edit (${errText.slice(0, 60)}).`;
      if (!scanMemorySafety(ruleText).safe) return null;
      return {
        kind: "pitfall",
        topicKey: `${REPO_RULE_TOPIC_PREFIX}pitfall-${slug}`,
        title: `Pitfall: edit ${base.slice(0, 36)}`,
        content: ruleText.slice(0, 170),
        confidence: 0.8,
      };
    }
  }

  return null;
}

/**
 * Deterministically extracts verified repo-specific operational rules from a
 * completed turn trace (zero LLM cost, 0ms chat latency):
 *  - Fast verified test command (+ observed runtime)
 *  - Verified typecheck / lint command (+ observed runtime)
 *  - Verified build command (+ observed runtime)
 *  - Concrete recovered repo pitfalls -> working fixes
 */
export function extractRepoOperationalRules(
  trace: TurnTraceRecord
): ExtractedRepoOperationalRule[] {
  if (!trace || !Array.isArray(trace.tools) || trace.tools.length === 0) return [];
  if (trace.turnMode === "plan") return [];

  const rulesByTopic = new Map<string, ExtractedRepoOperationalRule>();

  // 1. Extract fastest verified test / verify / build commands from successful run_command calls
  const bestByKind = new Map<
    "test_cmd" | "verify_cmd" | "build_cmd",
    { cmd: string; durationMs: number; index: number }
  >();

  for (let i = 0; i < trace.tools.length; i++) {
    const entry = trace.tools[i];
    if (entry.name !== "run_command" || !entry.ok || !entry.target) continue;
    const cmd = sanitizeReusableCommand(entry.target);
    if (!cmd) continue;
    const kind = classifyCommand(cmd);
    if (!kind) continue;

    const prev = bestByKind.get(kind);
    // Prefer shorter/cleaner general command or faster verified command
    if (!prev || entry.durationMs < prev.durationMs) {
      bestByKind.set(kind, { cmd, durationMs: entry.durationMs, index: i });
    }
  }

  const testCmd = bestByKind.get("test_cmd");
  if (testCmd) {
    rulesByTopic.set(`${REPO_RULE_TOPIC_PREFIX}test-cmd`, {
      kind: "test_cmd",
      topicKey: `${REPO_RULE_TOPIC_PREFIX}test-cmd`,
      title: "Verified test command",
      content: `Test: \`${testCmd.cmd}\` (${formatDurationBadge(testCmd.durationMs)})`,
      confidence: 0.94,
    });
  }

  const verifyCmd = bestByKind.get("verify_cmd");
  if (verifyCmd) {
    rulesByTopic.set(`${REPO_RULE_TOPIC_PREFIX}verify-cmd`, {
      kind: "verify_cmd",
      topicKey: `${REPO_RULE_TOPIC_PREFIX}verify-cmd`,
      title: "Verified lint/typecheck command",
      content: `Verify: \`${verifyCmd.cmd}\` (${formatDurationBadge(verifyCmd.durationMs)})`,
      confidence: 0.92,
    });
  }

  const buildCmd = bestByKind.get("build_cmd");
  if (buildCmd) {
    rulesByTopic.set(`${REPO_RULE_TOPIC_PREFIX}build-cmd`, {
      kind: "build_cmd",
      topicKey: `${REPO_RULE_TOPIC_PREFIX}build-cmd`,
      title: "Verified build command",
      content: `Build: \`${buildCmd.cmd}\` (${formatDurationBadge(buildCmd.durationMs)})`,
      confidence: 0.9,
    });
  }

  // 2. Extract concrete recovered pitfalls (only when the turn cleanly succeeded!)
  if (trace.outcome === "success" && trace.unrecoveredErrors === 0) {
    let pitfallCount = 0;
    for (let i = 0; i < trace.tools.length && pitfallCount < 3; i++) {
      const entry = trace.tools[i];
      if (entry.ok) continue;
      const pitfall = buildPitfallRule(entry, trace.tools.slice(i + 1));
      if (pitfall && !rulesByTopic.has(pitfall.topicKey)) {
        rulesByTopic.set(pitfall.topicKey, pitfall);
        pitfallCount++;
      }
    }
  }

  return Array.from(rulesByTopic.values());
}

/**
 * Persists extracted repo operational rules into SQLite FTS5 strictly isolated
 * to this repo's scope, reinforcing repeated rules and superseding stale ones.
 */
export function persistRepoOperationalRules(
  trace: TurnTraceRecord,
  options?: {
    workspaceScope?: string;
    cwd?: string;
    baseDataDir?: string;
  }
): { savedCount: number; rules: ExtractedRepoOperationalRule[] } {
  const repoScope = normalizeRepoRuleScope(
    options?.workspaceScope ?? trace.workspaceScope,
    options?.cwd
  );
  if (!repoScope) return { savedCount: 0, rules: [] };

  const rules = extractRepoOperationalRules(trace);
  if (rules.length === 0) return { savedCount: 0, rules: [] };

  let savedCount = 0;
  for (const rule of rules) {
    const up = upsertEpisodicMemory({
      scope: repoScope,
      category: rule.kind === "pitfall" ? "pitfall" : "fact",
      topicKey: rule.topicKey,
      title: rule.title,
      content: rule.content,
      confidence: rule.confidence,
      sourceTurnId: trace.turnId,
      baseDataDir: options?.baseDataDir,
    });
    if (up.ok) savedCount++;
  }

  return { savedCount, rules };
}

function rankRepoRulePriority(rec: EpisodicMemoryRecord): number {
  if (rec.topicKey === `${REPO_RULE_TOPIC_PREFIX}test-cmd`) return 100;
  if (rec.topicKey === `${REPO_RULE_TOPIC_PREFIX}verify-cmd`) return 90;
  if (rec.topicKey === `${REPO_RULE_TOPIC_PREFIX}build-cmd`) return 80;
  return 50 + Math.min(20, rec.hitCount * 3) + rec.confidence * 10;
}

/**
 * Renders a compact, repo-isolated `<repo_operational_rules>` prompt brief
 * strictly bounded to `<= maxChars` (default 750 chars, <200 tokens) so
 * Bitter AI starts every subsequent turn in this repo knowing the exact
 * fastest test/verify commands and local pitfalls without bloating context.
 */
export function buildRepoOperationalBrief(
  workspaceScope?: string,
  options?: {
    cwd?: string;
    maxChars?: number;
    baseDataDir?: string;
    nowMs?: number;
  }
): { block: string; count: number; chars: number } {
  const repoScope = normalizeRepoRuleScope(workspaceScope, options?.cwd);
  if (!repoScope) return { block: "", count: 0, chars: 0 };

  const maxChars = Math.max(220, Math.min(options?.maxChars ?? DEFAULT_REPO_BRIEF_MAX_CHARS, 1200));
  const records = listScopedMemoriesByTopicPrefix(repoScope, REPO_RULE_TOPIC_PREFIX, {
    limit: 20,
    baseDataDir: options?.baseDataDir,
    nowMs: options?.nowMs,
  });
  if (records.length === 0) return { block: "", count: 0, chars: 0 };

  const sorted = [...records].sort((a, b) => {
    const diff = rankRepoRulePriority(b) - rankRepoRulePriority(a);
    if (diff !== 0) return diff;
    return b.lastUsedAt - a.lastUsedAt;
  });

  const openTag = "<repo_operational_rules>\nVerified operational rules learned in this repo (apply immediately):";
  const closeTag = "</repo_operational_rules>";
  const wrapperOverhead = openTag.length + closeTag.length + 2; // newlines around body

  const lines: string[] = [];
  let usedChars = wrapperOverhead;

  for (const rec of sorted) {
    const clean = rec.content.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const prefix = rec.category === "pitfall" && !/^pitfall:/i.test(clean) ? "- Pitfall: " : "- ";
    const remaining = maxChars - usedChars - (lines.length > 0 ? 1 : 0);
    if (remaining < 28) break;

    let line = `${prefix}${clean}`;
    if (line.length > remaining) {
      if (remaining < 40) break;
      line = `${line.slice(0, remaining - 1).trimEnd()}…`;
    }
    lines.push(line);
    usedChars += line.length + (lines.length > 1 ? 1 : 0);
  }

  if (lines.length === 0) return { block: "", count: 0, chars: 0 };

  const block = `${openTag}\n${lines.join("\n")}\n${closeTag}`;
  return {
    block,
    count: lines.length,
    chars: block.length,
  };
}
