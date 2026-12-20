import { redactSecrets } from "@/lib/secret-mask";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

export interface MustKeepFact {
  kind: "constraint" | "correction" | "decision" | "open_task" | "failed_test";
  source: "user" | "assistant" | "tool" | "carried_over";
  turnIndex: number;
  text: string;
  superseded: boolean;
  supersededByTurn?: number;
  completed?: boolean;
}

export interface ContextCandidateBlock {
  id: string;
  mandatory?: boolean;
  relevance: number;
  freshness: number;
  text: string;
}

export interface ContextBudgetAllocation {
  availableForContextChars: number;
  reservedOutputChars: number;
  reservedToolChars: number;
  usedChars: number;
  estimatedUsedTokens: number;
  estimatedAvailableTokens: number;
  keptIds: string[];
  trimmedIds: string[];
  insufficientBudget: boolean;
  reason: string | null;
}

export interface CompactedTerminalLog {
  command: string;
  exitCode: number;
  originalChars: number;
  compactedChars: number;
  summary: string;
  preservedErrorLine: string | null;
}

const CONSTRAINT_RE = /\b(?:do not|don't|never|jangan|dilarang|must not|forbidden)\b/i;
const LIFT_CONSTRAINT_RE = /\b(?:boleh\s+edit|you\s+may\s+edit|cancel\s+restriction|cabut\s+larangan|lift\s+restriction)\b/i;
const CORRECTION_RE = /\b(?:actually|correction|instead|koreksi|ganti|ubah|berubah|mulai sekarang)\b/i;
const DECISION_RE = /\b(?:decided|decision|we will|pilih|keputusan|sepakat|use\s+[a-z0-9-]+)\b/i;
const OPEN_TASK_RE = /\b(?:todo|remaining|pending|still need|tersisa|tertunda|belum selesai|open task)\b/i;
const TASK_DONE_RE = /\b(?:completed|finished|resolved|selesai|sudah selesai|done)\b/i;
const FAILED_TEST_RE = /\b(?:FAIL|AssertionError|exitCode["']?\s*[:=]\s*[1-9]|failed)\b/i;
const LANGUAGE_CORRECTION_RE = /\b(?:english|indonesian|bahasa inggris|bahasa indonesia|reply in|jawab pakai)\b/i;
const CARRIED_FACT_LINE_RE = /^-\s*\[(constraint|correction|decision|open_task|failed_test)\]\s*(.+)$/;
const QUOTED_PATH_RE = /[`"']([^`"'\n]+\.[a-zA-Z0-9]{1,10})[`"']/g;
const VERB_SPACED_PATH_RE =
  /\b(?:edit|ubah|sentuh|touch|modify|larangan(?:\s+pada)?|restriction(?:\s+on)?)\s+((?:\.?[\\/])?(?:[a-zA-Z0-9_.-]+(?:[ \t][a-zA-Z0-9_.-]+)*[\\/])+[a-zA-Z0-9_.-]+(?:[ \t][a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,10})/gi;
const UNQUOTED_PATH_RE =
  /(?<![a-zA-Z0-9_./\\-])(?:\.?[\\/])?(?:[a-zA-Z0-9_.-]+[\\/])*[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,10}(?![a-zA-Z0-9_/\\-])(?!\.[a-zA-Z0-9])/g;

export function normalizeWorkspaceRelativePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/[.,;:!?]+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function extractFileTargets(text: string): string[] {
  const targets = new Set<string>();
  const add = (raw: string) => {
    const norm = normalizeWorkspaceRelativePath(raw);
    if (norm && /\.[a-z0-9]{1,10}$/.test(norm)) targets.add(norm);
  };

  for (const m of text.matchAll(QUOTED_PATH_RE)) add(m[1]);
  for (const m of text.matchAll(VERB_SPACED_PATH_RE)) add(m[1]);
  // Only add unquoted tokens not already covered as a suffix of a spaced/quoted path
  const spacedOrQuoted = Array.from(targets);
  for (const m of text.matchAll(UNQUOTED_PATH_RE)) {
    const norm = normalizeWorkspaceRelativePath(m[0]);
    if (!norm) continue;
    const subsumed = spacedOrQuoted.some(
      (existing) => existing !== norm && (existing.endsWith(`/${norm}`) || existing.endsWith(` ${norm}`))
    );
    if (!subsumed) add(norm);
  }
  return Array.from(targets);
}

function getPathBasename(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf("/");
  return idx >= 0 ? normalizedPath.slice(idx + 1) : normalizedPath;
}

function extractMsgText(content: ChatCompressionMessage["content"]): string {
  if (typeof content === "string") return content;
  const unknownContent: unknown = content;
  if (!Array.isArray(unknownContent)) return "";
  return unknownContent
    .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text || "") : ""))
    .join(" ");
}

function splitClauses(raw: string): string[] {
  return raw
    .split(/(?<=[.!?\n])\s+|\r?\n+/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function parseCarriedMustKeepBlock(systemText: string, turnIndex: number): MustKeepFact[] {
  const match = /<must_keep_facts[^>]*>([\s\S]*?)<\/must_keep_facts>/i.exec(systemText);
  if (!match) return [];
  const facts: MustKeepFact[] = [];
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    const parsed = CARRIED_FACT_LINE_RE.exec(line);
    if (!parsed) continue;
    facts.push({
      kind: parsed[1] as MustKeepFact["kind"],
      source: "carried_over",
      turnIndex,
      text: redactSecrets(parsed[2].trim()).slice(0, 280),
      superseded: false,
    });
  }
  return facts;
}

function pushUniqueFact(facts: MustKeepFact[], entry: MustKeepFact): void {
  const norm = entry.text.toLowerCase();
  const duplicate = facts.some(
    (f) => f.kind === entry.kind && !f.superseded && !f.completed && f.text.toLowerCase() === norm
  );
  if (!duplicate) facts.push(entry);
}

function findConstraintTargetsToLift(
  activeConstraints: MustKeepFact[],
  liftedTarget: string
): MustKeepFact[] {
  const withTargets = activeConstraints.map((fact) => ({
    fact,
    targets: extractFileTargets(fact.text),
  }));

  // Exact workspace-relative path match always takes priority
  const exactMatches = withTargets
    .filter((item) => item.targets.includes(liftedTarget))
    .map((item) => item.fact);

  // If caller provided a qualified path (contains '/'), NEVER fall back to basename matching
  if (liftedTarget.includes("/")) {
    return exactMatches;
  }

  // Bare filename (no '/'): check all constraints whose basename equals liftedTarget
  const basenameMatches = withTargets
    .filter((item) => item.targets.some((t) => getPathBasename(t) === liftedTarget))
    .map((item) => item.fact);

  // Ambiguous bare filename matching multiple distinct protected paths -> keep ALL protected
  const distinctMatchedPaths = new Set(
    withTargets.flatMap((item) => item.targets.filter((t) => getPathBasename(t) === liftedTarget))
  );
  if (distinctMatchedPaths.size > 1) {
    return [];
  }
  if (exactMatches.length > 0) return exactMatches;
  return basenameMatches.length === 1 ? basenameMatches : [];
}

function applySupersessionRules(facts: MustKeepFact[], rawText: string, turnIndex: number): void {
  if (LIFT_CONSTRAINT_RE.test(rawText)) {
    const liftedTargets = extractFileTargets(rawText);
    const activeConstraints = facts.filter((f) => f.kind === "constraint" && !f.superseded);
    if (liftedTargets.length === 0) {
      for (const f of activeConstraints) {
        f.superseded = true;
        f.supersededByTurn = turnIndex;
      }
    } else {
      for (const target of liftedTargets) {
        for (const matched of findConstraintTargetsToLift(activeConstraints, target)) {
          matched.superseded = true;
          matched.supersededByTurn = turnIndex;
        }
      }
    }
  }
  if (TASK_DONE_RE.test(rawText)) {
    const words = rawText.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
    for (const f of facts) {
      if (f.kind !== "open_task" || f.completed) continue;
      const matches = words.filter((w) => f.text.toLowerCase().includes(w));
      if (matches.length >= 2) {
        f.completed = true;
        f.superseded = true;
        f.supersededByTurn = turnIndex;
      }
    }
  }
}

/**
 * Extracts active constraints, latest user corrections, decisions, failed tests,
 * and open tasks BEFORE truncating so clauses after 280+ chars of background survive.
 * Never promotes tool outputs or log text into user instructions.
 */
export function extractMustKeepFacts(messages: ChatCompressionMessage[]): MustKeepFact[] {
  const facts: MustKeepFact[] = [];
  let latestLanguageCorrectionIdx = -1;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const raw = extractMsgText(msg.content).trim();
    if (!raw) continue;

    if (msg.role === "system") {
      for (const carried of parseCarriedMustKeepBlock(raw, i)) {
        pushUniqueFact(facts, carried);
      }
      continue;
    }

    if (msg.role === "user") {
      applySupersessionRules(facts, raw, i);
      for (const clause of splitClauses(raw)) {
        const safeClause = redactSecrets(clause).slice(0, 280);
        if (CONSTRAINT_RE.test(clause)) {
          pushUniqueFact(facts, { kind: "constraint", source: "user", turnIndex: i, text: safeClause, superseded: false });
        }
        if (CORRECTION_RE.test(clause)) {
          if (LANGUAGE_CORRECTION_RE.test(clause)) latestLanguageCorrectionIdx = i;
          pushUniqueFact(facts, { kind: "correction", source: "user", turnIndex: i, text: safeClause, superseded: false });
        }
        if (OPEN_TASK_RE.test(clause)) {
          pushUniqueFact(facts, { kind: "open_task", source: "user", turnIndex: i, text: safeClause, superseded: false });
        }
      }
    } else if (msg.role === "assistant") {
      for (const clause of splitClauses(raw)) {
        const safeClause = redactSecrets(clause).slice(0, 280);
        if (DECISION_RE.test(clause)) {
          pushUniqueFact(facts, { kind: "decision", source: "assistant", turnIndex: i, text: safeClause, superseded: false });
        }
        if (OPEN_TASK_RE.test(clause)) {
          pushUniqueFact(facts, { kind: "open_task", source: "assistant", turnIndex: i, text: safeClause, superseded: false });
        }
      }
    } else if (msg.role === "tool" && FAILED_TEST_RE.test(raw)) {
      pushUniqueFact(facts, {
        kind: "failed_test",
        source: "tool",
        turnIndex: i,
        text: redactSecrets(raw.replace(/\s+/g, " ")).slice(0, 240),
        superseded: false,
      });
    }
  }

  if (latestLanguageCorrectionIdx >= 0) {
    for (const fact of facts) {
      if (
        fact.kind === "correction" &&
        fact.turnIndex < latestLanguageCorrectionIdx &&
        LANGUAGE_CORRECTION_RE.test(fact.text)
      ) {
        fact.superseded = true;
        fact.supersededByTurn = latestLanguageCorrectionIdx;
      }
    }
  }

  return facts;
}

export function formatMustKeepBlock(facts: MustKeepFact[]): string {
  const active = facts.filter((f) => !f.superseded && !f.completed);
  if (active.length === 0) return "";
  const priorityOrder: MustKeepFact["kind"][] = [
    "constraint",
    "correction",
    "open_task",
    "decision",
    "failed_test",
  ];
  const lines: string[] = [];
  for (const kind of priorityOrder) {
    // Never drop active constraints, corrections, or open tasks.
    const kindItems = active.filter((f) => f.kind === kind);
    const items =
      kind === "constraint" || kind === "correction" || kind === "open_task"
        ? kindItems
        : kindItems.slice(-8);
    for (const item of items) {
      lines.push(`- [${item.kind}] ${item.text}`);
    }
  }
  if (lines.length === 0) return "";
  return [
    '<must_keep_facts authoritative="true">',
    ...lines,
    "</must_keep_facts>",
  ].join("\n");
}

/**
 * Reserves output + tool budget based on effective model capacity (including
 * smaller-model failover) and trims optional blocks before ever dropping constraints.
 */
export function allocateContextBudget(params: {
  modelContextChars: number;
  reservedOutputChars: number;
  reservedToolChars: number;
  overheadChars?: number;
  charsPerToken?: number;
  candidateBlocks: ContextCandidateBlock[];
}): ContextBudgetAllocation {
  const charsPerToken = Math.max(1, params.charsPerToken ?? 4);
  const reservedOutputChars = Math.max(0, params.reservedOutputChars);
  const reservedToolChars = Math.max(0, params.reservedToolChars);
  const overheadChars = Math.max(0, params.overheadChars ?? 0);
  const availableForContextChars = Math.max(
    0,
    params.modelContextChars - reservedOutputChars - reservedToolChars - overheadChars
  );

  const mandatory = params.candidateBlocks.filter((b) => b.mandatory);
  const optional = params.candidateBlocks
    .filter((b) => !b.mandatory)
    .sort((a, b) => (b.relevance * 0.65 + b.freshness * 0.35) - (a.relevance * 0.65 + a.freshness * 0.35));

  const keptIds: string[] = [];
  const trimmedIds: string[] = [];
  let usedChars = 0;

  for (const block of mandatory) {
    keptIds.push(block.id);
    usedChars += block.text.length;
  }

  if (usedChars > availableForContextChars) {
    for (const block of optional) trimmedIds.push(block.id);
    return {
      availableForContextChars,
      reservedOutputChars,
      reservedToolChars,
      usedChars,
      estimatedUsedTokens: Math.ceil(usedChars / charsPerToken),
      estimatedAvailableTokens: Math.floor(availableForContextChars / charsPerToken),
      keptIds,
      trimmedIds,
      insufficientBudget: true,
      reason: `Mandatory constraints (${usedChars} chars / ~${Math.ceil(usedChars / charsPerToken)} est. tokens) exceed available context (${availableForContextChars} chars) after output/tool reserves.`,
    };
  }

  for (const block of optional) {
    if (usedChars + block.text.length <= availableForContextChars) {
      keptIds.push(block.id);
      usedChars += block.text.length;
    } else {
      trimmedIds.push(block.id);
    }
  }

  return {
    availableForContextChars,
    reservedOutputChars,
    reservedToolChars,
    usedChars,
    estimatedUsedTokens: Math.ceil(usedChars / charsPerToken),
    estimatedAvailableTokens: Math.floor(availableForContextChars / charsPerToken),
    keptIds,
    trimmedIds,
    insufficientBudget: false,
    reason: null,
  };
}

interface CachedReadEntry {
  contentHash: string;
  content: string;
}

/**
 * Deduplicates repeated file reads by workspace, path, line range, and content hash.
 * Invalidates immediately on edit, rename, delete, undo, or external content change.
 */
export class VersionedReadCache {
  private readonly entries = new Map<string, CachedReadEntry>();

  private keyFor(workspaceId: string, relPath: string, startLine: number, endLine: number): string {
    const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
    return `${workspaceId}|${norm}|${startLine}:${endLine}`;
  }

  private matchesPath(key: string, workspaceId: string, relPath: string): boolean {
    const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
    return key.startsWith(`${workspaceId}|${norm}|`);
  }

  get(
    workspaceId: string,
    relPath: string,
    startLine: number,
    endLine: number,
    currentContentHash: string
  ): string | null {
    const key = this.keyFor(workspaceId, relPath, startLine, endLine);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.contentHash !== currentContentHash) {
      this.entries.delete(key);
      return null;
    }
    return entry.content;
  }

  set(
    workspaceId: string,
    relPath: string,
    startLine: number,
    endLine: number,
    contentHash: string,
    content: string
  ): void {
    this.entries.set(this.keyFor(workspaceId, relPath, startLine, endLine), {
      contentHash,
      content,
    });
  }

  invalidatePath(workspaceId: string, relPath: string): number {
    let removed = 0;
    for (const key of Array.from(this.entries.keys())) {
      if (this.matchesPath(key, workspaceId, relPath)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateWorkspace(workspaceId: string): void {
    const prefix = `${workspaceId}|`;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }
}

const LOG_ERROR_LINE_RE =
  /\b(?:error|exception|traceback|assertionerror|typeerror|referenceerror|syntaxerror|enoent|eaddrinuse|fail(?:ed)?)\b/i;

/**
 * Compacts long terminal output while keeping command, exit code, any unique error
 * line from the middle of the log, and redacting secrets BEFORE truncation.
 */
export function compactTerminalLog(params: {
  command: string;
  exitCode: number;
  output: string;
  maxChars?: number;
  extraSecrets?: Iterable<string>;
}): CompactedTerminalLog {
  const maxChars = Math.max(240, params.maxChars ?? 600);
  const redacted = redactSecrets(params.output || "", params.extraSecrets);
  const lines = redacted.split(/\r?\n/);
  const errorLine =
    lines.find((line) => LOG_ERROR_LINE_RE.test(line) && line.trim().length > 0)?.trim().slice(0, 220) ??
    null;

  const safeCmd = redactSecrets(params.command, params.extraSecrets);
  const header = `[cmd: ${safeCmd} | exit=${params.exitCode}]`;
  const parts = [header];
  if (errorLine) parts.push(`error: ${errorLine}`);
  const tail = redacted.slice(-140).replace(/\s+/g, " ").trim();
  if (tail && (!errorLine || !errorLine.includes(tail.slice(0, 40)))) {
    parts.push(`tail: ${tail}`);
  }
  const summary = parts.join("\n").slice(0, maxChars);

  return {
    command: safeCmd,
    exitCode: params.exitCode,
    originalChars: (params.output || "").length,
    compactedChars: summary.length,
    summary,
    preservedErrorLine: errorLine,
  };
}
