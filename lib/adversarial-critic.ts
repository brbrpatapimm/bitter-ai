import "server-only";

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getClientForModel, isModelOnCooldown } from "@/lib/llm";
import { getPersistentTsDiagnostics } from "@/lib/lsp-engine";
import { resolveModelChain, type AvailableModel } from "@/lib/models";
import { classifyModelFamily, type ModelFamily } from "@/lib/tournament-solver";

export interface CriticIssue {
  file: string;
  line?: number;
  severity: "critical" | "high" | "medium";
  issue: string;
  fix: string;
  evidence?: string;
}

export interface AdversarialCriticResult {
  ok: boolean;
  ran: boolean;
  verdict: "approve" | "issues_found" | "skipped";
  source: "deterministic-lsp" | "cross-family-llm" | "skipped";
  coderFamily: ModelFamily;
  criticModel: string | null;
  criticFamily: ModelFamily | null;
  criticalIssues: CriticIssue[];
  durationMs: number;
  summary: string;
}

export interface AutoCriticGateInput {
  editedFilesCount: number;
  totalDiffLines: number;
  alreadyRan: boolean;
  isPlanMode: boolean;
  isDesktopControlTurn: boolean;
  isLocalMode: boolean;
}

/**
 * Decides whether a completed multi-file / substantive local coding change
 * qualifies for an automatic cross-family adversarial audit before final reply.
 */
export function shouldRunAutoAdversarialCritic(input: AutoCriticGateInput): boolean {
  if (
    !input.isLocalMode ||
    input.isPlanMode ||
    input.isDesktopControlTurn ||
    input.alreadyRan
  ) {
    return false;
  }
  return input.editedFilesCount >= 2 || input.totalDiffLines >= 35;
}

export interface TournamentEscalationGateInput {
  consecutiveVerifyFailures: number;
  alreadyEscalated: boolean;
  isGitRepo: boolean;
  isLocalMode: boolean;
  isPlanMode: boolean;
  isDesktopControlTurn: boolean;
  hadFileEdits: boolean;
}

/**
 * Pure policy deciding when a struggling single-model coding loop should automatically
 * escalate to the Cross-Family Git-Worktree Tournament instead of repeating blind guesses.
 */
export function shouldAutoEscalateToTournament(input: TournamentEscalationGateInput): boolean {
  return (
    input.isLocalMode &&
    !input.isPlanMode &&
    !input.isDesktopControlTurn &&
    input.isGitRepo &&
    input.hadFileEdits &&
    !input.alreadyEscalated &&
    input.consecutiveVerifyFailures >= 2
  );
}

/**
 * Selects a fast, healthy critic model strictly from a DIFFERENT model family
 * than the coder model (e.g. Gemini coder -> Claude/DeepSeek/Qwen/OpenAI critic)
 * to eliminate correlated same-family blind spots.
 */
export function selectCrossFamilyCriticModel(
  coderModelId: string,
  liveModels: AvailableModel[],
  fallbackChain: string[] = []
): { modelId: string; family: ModelFamily } | null {
  const coderFamily = classifyModelFamily(coderModelId);
  const fastCandidates = resolveModelChain("fast", liveModels);
  const balancedCandidates = resolveModelChain("balanced", liveModels);
  const smartCandidates = resolveModelChain("smartest", liveModels);

  const ordered = Array.from(
    new Set([...fastCandidates, ...balancedCandidates, ...smartCandidates, ...fallbackChain])
  ).filter((id) => {
    const clean = id.trim();
    if (!clean || clean === coderModelId) return false;
    // Prefer direct fast HTTP API models (avoid spawning extra Antigravity CLI ACP sessions for a 1-shot audit)
    if (clean.startsWith("antigravity::")) return false;
    if (isModelOnCooldown(clean)) return false;
    return true;
  });

  // Pass 1: Strictly distinct model family (highest value for adversarial auditing)
  for (const id of ordered) {
    const fam = classifyModelFamily(id);
    if (fam !== coderFamily && fam !== "other") {
      return { modelId: id, family: fam };
    }
  }
  // Pass 2: Any distinct family (including 'other')
  for (const id of ordered) {
    const fam = classifyModelFamily(id);
    if (fam !== coderFamily) {
      return { modelId: id, family: fam };
    }
  }
  // Pass 3: Allow Antigravity sibling from a different family (e.g. Gemini coder -> Antigravity Claude)
  for (const id of [...smartCandidates, ...fallbackChain]) {
    const clean = id.trim();
    if (!clean || clean === coderModelId || isModelOnCooldown(clean)) continue;
    const fam = classifyModelFamily(clean);
    if (fam !== coderFamily) {
      return { modelId: clean, family: fam };
    }
  }
  return null;
}

/**
 * Parses the critic model's strict JSON response cleanly (tolerating markdown fences).
 * Only retains `critical` and `high` severity findings to avoid nitpick false positives.
 * Fails closed (`verdict: "skipped"`, `reviewIncomplete: true`) on empty or invalid JSON
 * so unparseable reviewer output is never treated as approval.
 */
const SPECULATIVE_CRITIC_RE =
  /\b(?:could consider|might want to|consider adding|nice to have|for better readability|stylistic|optional improvement|prefer using)\b/i;
const HARD_BUG_SIGNAL_RE =
  /\b(?:crash|throws?|exception|race condition|deadlock|injection|xss|ssrf|csrf|overflow|null|undefined|nan|corrupt|leak|bypass|broken|mismatch|off-by-one|regress|wrong result|infinite loop|fail(?:s|ed|ing)?|data loss|path traversal)\b/i;
const ABSOLUTE_PATH_DEMAND_RE =
  /\b(?:absolute paths?|full paths?|fully qualified paths?|full file paths?)\b/i;
const FILENAME_ONLY_SPEC_RE = /\bfilenames?\b/i;

function shouldDropFalsePositiveFinding(
  finding: CriticIssue,
  userRequest?: string
): boolean {
  const combined = `${finding.issue} ${finding.fix}`;
  if (finding.file === "unknown" && !finding.line && !finding.evidence) {
    return true;
  }
  if (SPECULATIVE_CRITIC_RE.test(combined) && !HARD_BUG_SIGNAL_RE.test(combined)) {
    return true;
  }
  if (userRequest) {
    const reqAsksFilenames = FILENAME_ONLY_SPEC_RE.test(userRequest);
    const reqAsksAbsPaths = ABSOLUTE_PATH_DEMAND_RE.test(userRequest);
    if (reqAsksFilenames && !reqAsksAbsPaths && ABSOLUTE_PATH_DEMAND_RE.test(combined)) {
      return true;
    }
  }
  return false;
}

export function parseAdversarialCriticResponse(
  raw: string,
  opts?: { userRequest?: string }
): {
  verdict: "approve" | "issues_found" | "skipped";
  criticalIssues: CriticIssue[];
  reviewIncomplete: boolean;
  parseReason: string | null;
} {
  const text = (raw || "").trim();
  if (!text) {
    return {
      verdict: "skipped",
      criticalIssues: [],
      reviewIncomplete: true,
      parseReason: "empty_response",
    };
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenceMatch ? fenceMatch[1] : text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return {
      verdict: "skipped",
      criticalIssues: [],
      reviewIncomplete: true,
      parseReason: "missing_json_object",
    };
  }

  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
      verdict?: string;
      criticalIssues?: unknown[];
      issues?: unknown[];
    };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        verdict: "skipped",
        criticalIssues: [],
        reviewIncomplete: true,
        parseReason: "invalid_json_shape",
      };
    }
    const rawIssues = Array.isArray(parsed.criticalIssues)
      ? parsed.criticalIssues
      : Array.isArray(parsed.issues)
        ? parsed.issues
        : [];
    const criticalIssues: CriticIssue[] = [];
    for (const item of rawIssues) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const sevRaw = String(rec.severity || "high").toLowerCase();
      if (sevRaw !== "critical" && sevRaw !== "high") continue;
      const issue = String(rec.issue || rec.message || "").trim();
      const fix = String(rec.fix || rec.suggestion || "").trim();
      const file = String(rec.file || rec.path || "unknown").trim();
      const evidence = String(rec.evidence || rec.snippet || "").trim();
      if (!issue) continue;
      const entry: CriticIssue = {
        file: file.slice(0, 140),
        ...(typeof rec.line === "number" && rec.line > 0 ? { line: Math.round(rec.line) } : {}),
        severity: sevRaw,
        issue: issue.slice(0, 260),
        fix: (fix || "Fix this defect directly.").slice(0, 240),
        ...(evidence ? { evidence: evidence.slice(0, 200) } : {}),
      };
      if (shouldDropFalsePositiveFinding(entry, opts?.userRequest)) continue;
      criticalIssues.push(entry);
      if (criticalIssues.length >= 5) break;
    }

    return {
      verdict: criticalIssues.length > 0 ? "issues_found" : "approve",
      criticalIssues,
      reviewIncomplete: false,
      parseReason: null,
    };
  } catch {
    return {
      verdict: "skipped",
      criticalIssues: [],
      reviewIncomplete: true,
      parseReason: "corrupted_json",
    };
  }
}

function collectBoundedWorkspaceDiff(cwd: string, touchedPaths: string[]): {
  diffText: string;
  diffLines: number;
} {
  try {
    const raw = execFileSync("git", ["diff", "--unified=3"], {
      cwd,
      encoding: "utf8",
      timeout: 6_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    if (raw.trim()) {
      const lines = raw.split(/\r?\n/);
      const changedCount = lines.filter(
        (l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---"))
      ).length;
      return {
        diffText: raw.slice(0, 14_000),
        diffLines: changedCount,
      };
    }
  } catch {
    // Not a git repo or no tracked diffs — fall back to touched file snippets below
  }

  // Fallback for non-git workspaces: build compact excerpts of modified files
  const chunks: string[] = [];
  let totalLines = 0;
  for (const p of touchedPaths.slice(0, 6)) {
    try {
      const abs = path.isAbsolute(p) ? p : path.resolve(cwd, p);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const content = fs.readFileSync(abs, "utf8");
      const lines = content.split(/\r?\n/);
      totalLines += lines.length;
      chunks.push(
        `--- ${path.relative(cwd, abs).replace(/\\/g, "/")} (${lines.length}L) ---\n${content.slice(0, 2200)}`
      );
    } catch {
      // Skip unreadable file
    }
  }
  return {
    diffText: chunks.join("\n\n").slice(0, 14_000),
    diffLines: totalLines,
  };
}

/**
 * Runs a fast, zero-nitpick Cross-Family Adversarial Diff Audit:
 *  Phase 1 (<40ms deterministic): Runs Persistent TypeScript LSP cross-file diagnostics
 *    on touched `.ts/.tsx/.mts` files to catch any broken caller or type mismatch immediately.
 *  Phase 2 (<18s cross-family LLM): Sends the bounded diff to a fast model from a DIFFERENT
 *    model family than the coder to hunt for high/critical logic, race, boundary, or security bugs.
 */
export async function runAdversarialDiffCritic(opts: {
  cwd: string;
  userRequest: string;
  touchedPaths: string[];
  coderModelId: string;
  liveModels: AvailableModel[];
  fallbackChain?: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional override for deterministic unit testing without live LLM calls. */
  llmAuditOverride?: (prompt: string, criticModelId: string) => Promise<string>;
}): Promise<AdversarialCriticResult> {
  const startedAt = Date.now();
  const coderFamily = classifyModelFamily(opts.coderModelId);
  const uniquePaths = Array.from(new Set(opts.touchedPaths.filter(Boolean)));

  // Phase 1: Instant deterministic Persistent LSP Cross-File Check (<40ms)
  const lspIssues: CriticIssue[] = [];
  for (const fp of uniquePaths.slice(0, 10)) {
    if (!/\.(?:ts|tsx|mts|cts)$/i.test(fp)) continue;
    const lsp = getPersistentTsDiagnostics(fp, opts.cwd, { includeCrossFile: true });
    if (!lsp.available) continue;
    for (const d of [...lsp.sameFile, ...lsp.crossFile]) {
      if (d.severity !== "error") continue;
      const rel = path.relative(opts.cwd, d.file).replace(/\\/g, "/");
      const dup = lspIssues.some((x) => x.file === rel && x.line === d.line && x.issue.includes(d.message.slice(0, 40)));
      if (dup) continue;
      lspIssues.push({
        file: rel,
        line: d.line,
        severity: "critical",
        issue: `[${d.code || "TS"}] ${d.message}`,
        fix: `Resolve TypeScript compiler error in ${rel}:${d.line}.`,
      });
      if (lspIssues.length >= 6) break;
    }
    if (lspIssues.length >= 6) break;
  }

  if (lspIssues.length > 0) {
    return {
      ok: true,
      ran: true,
      verdict: "issues_found",
      source: "deterministic-lsp",
      coderFamily,
      criticModel: "persistent-ts-lsp",
      criticFamily: null,
      criticalIssues: lspIssues,
      durationMs: Date.now() - startedAt,
      summary: `Persistent LSP caught ${lspIssues.length} compiler/cross-file type error(s) before finalization.`,
    };
  }

  // Phase 2: Fast Cross-Family Adversarial LLM Audit
  const criticPick = selectCrossFamilyCriticModel(
    opts.coderModelId,
    opts.liveModels,
    opts.fallbackChain ?? []
  );
  if (!criticPick && !opts.llmAuditOverride) {
    return {
      ok: true,
      ran: false,
      verdict: "skipped",
      source: "skipped",
      coderFamily,
      criticModel: null,
      criticFamily: null,
      criticalIssues: [],
      durationMs: Date.now() - startedAt,
      summary: "No cross-family critic model available.",
    };
  }

  const { diffText } = collectBoundedWorkspaceDiff(opts.cwd, uniquePaths);
  if (!diffText.trim()) {
    return {
      ok: true,
      ran: false,
      verdict: "skipped",
      source: "skipped",
      coderFamily,
      criticModel: criticPick?.modelId ?? null,
      criticFamily: criticPick?.family ?? null,
      criticalIssues: [],
      durationMs: Date.now() - startedAt,
      summary: "No diff content to review.",
    };
  }

  const criticPrompt = [
    "You are a ruthless, precision-only adversarial code reviewer auditing another AI model's patch.",
    "Report ONLY genuine `critical` or `high` severity bugs: broken contracts, missing callers, race conditions, off-by-one/null/0 edge cases, security vulnerabilities, or accidental regressions.",
    "Respect the literal user specification — NEVER demand absolute paths when filenames were requested, and NEVER demand unrequested fields, abstractions, or extra validation beyond the stated task.",
    "NEVER report style nitpicks, comments, naming, or speculative issues. Every finding MUST include a verbatim `evidence` snippet from the patch proving the defect.",
    'Return STRICT JSON ONLY: {"verdict":"approve"|"issues_found","criticalIssues":[{"file":"...","line":1,"severity":"critical"|"high","evidence":"...","issue":"...","fix":"..."}]}',
    "",
    `User task: ${opts.userRequest.replace(/\s+/g, " ").trim().slice(0, 1200)}`,
    `Touched files: ${uniquePaths.slice(0, 12).join(", ")}`,
    "",
    "Patch / Code:",
    diffText,
  ].join("\n");

  const targetModelId = criticPick?.modelId ?? "override-critic";
  const targetFamily = criticPick?.family ?? "other";

  try {
    let rawReply = "";
    if (opts.llmAuditOverride) {
      rawReply = await opts.llmAuditOverride(criticPrompt, targetModelId);
    } else {
      const clientMeta = getClientForModel(targetModelId);
      const ac = new AbortController();
      const timeoutMs = Math.max(5_000, Math.min(opts.timeoutMs ?? 18_000, 30_000));
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      const onParentAbort = () => ac.abort();
      opts.signal?.addEventListener("abort", onParentAbort, { once: true });

      try {
        const res = await clientMeta.client.chat.completions.create(
          {
            model: clientMeta.upstreamModel,
            messages: [
              {
                role: "system",
                content:
                  "You are a strict JSON-only adversarial bug auditor. Output only valid JSON with zero prose.",
              },
              { role: "user", content: criticPrompt },
            ],
            temperature: 0.1,
            max_tokens: 700,
          },
          { signal: ac.signal }
        );
        rawReply = String(res.choices?.[0]?.message?.content || "");
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onParentAbort);
      }
    }

    const parsed = parseAdversarialCriticResponse(rawReply, {
      userRequest: opts.userRequest,
    });
    return {
      ok: true,
      ran: true,
      verdict: parsed.verdict,
      source: "cross-family-llm",
      coderFamily,
      criticModel: targetModelId,
      criticFamily: targetFamily,
      criticalIssues: parsed.criticalIssues,
      durationMs: Date.now() - startedAt,
      summary:
        parsed.verdict === "approve"
          ? `Cross-family critic (${targetModelId}) approved patch with 0 critical/high defects.`
          : parsed.verdict === "skipped"
            ? `Cross-family critic (${targetModelId}) response incomplete (${parsed.parseReason ?? "parse_failed"}); not treated as approved.`
            : `Cross-family critic (${targetModelId}) flagged ${parsed.criticalIssues.length} critical/high defect(s).`,
    };
  } catch {
    // Critic is strictly best-effort and must never crash or delay a passing turn
    return {
      ok: true,
      ran: false,
      verdict: "skipped",
      source: "skipped",
      coderFamily,
      criticModel: targetModelId,
      criticFamily: targetFamily,
      criticalIssues: [],
      durationMs: Date.now() - startedAt,
      summary: "Cross-family critic timed out or unavailable; skipped cleanly.",
    };
  }
}
