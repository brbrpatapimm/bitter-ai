import { redactSecrets } from "@/lib/secret-mask";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import {
  type ConstraintOperation,
  compactLongClausePreservingImportant,
  detectConstraintOperation,
  expandConstraintClauseToUnits,
  extractFileTargets,
  extractScopedTargets,
  isExplicitRevokeAllClause,
  matchConstraintsForLift,
  normalizeWorkspaceRelativePath,
  splitConstraintClauses,
} from "@/lib/compactor/constraint-targets";

export { extractFileTargets, normalizeWorkspaceRelativePath };

export type CorrectionTopic = "language" | "format" | "scope" | "general";

export interface MustKeepFact {
  id?: string;
  kind: "constraint" | "correction" | "decision" | "open_task" | "failed_test";
  source: "user" | "assistant" | "tool" | "carried_over";
  topic?: CorrectionTopic;
  turnIndex: number;
  clauseIndex?: number;
  target?: string;
  targetKind?: "file" | "folder" | "global";
  operation?: ConstraintOperation;
  sourceText?: string;
  text: string;
  superseded: boolean;
  supersededByTurn?: number;
  completed?: boolean;
  needsClarification?: boolean;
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
const LIFT_CONSTRAINT_RE = /\b(?:boleh\s+(?:edit|ubah|sentuh|modify)|bebas\s+(?:edit|ubah)|you\s+may\s+(?:edit|modify)|allow\s+editing|cancel\s+(?:all\s+)?restriction|cabut\s+(?:semua\s+)?larangan|batalkan\s+(?:semua\s+)?larangan|hapus\s+(?:semua\s+)?larangan|lift\s+(?:all\s+)?restriction|revoke\s+(?:all\s+)?restriction|all\s+restrictions\s+(?:are\s+)?(?:lifted|cancelled|canceled|removed)|tidak\s+ada\s+larangan\s+lagi)\b/i;
const CORRECTION_RE = /\b(?:actually|correction|instead|koreksi|ganti|ubah|berubah|mulai sekarang|from now on|switch to)\b/i;
const DECISION_RE = /\b(?:decided|decision|we will|pilih|keputusan|sepakat|use\s+[a-z0-9-]+)\b/i;
const OPEN_TASK_RE = /\b(?:todo|remaining|pending|still need|tersisa|tertunda|belum selesai|open task|tambah(?:kan)?\s+(?:tugas|pekerjaan|task)|new\s+task)\b/i;
const TASK_DONE_RE = /\b(?:completed|finished|resolved|selesai|sudah selesai|done|tuntas)\b/i;
const FAILED_TEST_RE = /\b(?:FAIL|AssertionError|exitCode["']?\s*[:=]\s*[1-9]|failed)\b/i;
const LANGUAGE_CORRECTION_RE = /\b(?:english|indonesian|bahasa inggris|bahasa indonesia|reply in|jawab\s+(?:pakai|dalam|dengan)|use\s+(?:english|indonesian))\b/i;
const FORMAT_CORRECTION_RE = /\b(?:json|markdown|bullet|table|concise|ringkas|format|singkat)\b/i;
const SCOPE_CORRECTION_RE = /\b(?:scope|cakupan|focus\s+on|fokus\s+(?:ke|pada)|only\s+touch|hanya\s+(?:ubah|sentuh))\b/i;
const CARRIED_FACT_LINE_RE = /^-\s*\[(constraint|correction|decision|open_task|failed_test)\]\s*(.+)$/;

function detectCorrectionTopic(text: string): CorrectionTopic {
  if (LANGUAGE_CORRECTION_RE.test(text)) return "language";
  if (FORMAT_CORRECTION_RE.test(text)) return "format";
  if (SCOPE_CORRECTION_RE.test(text)) return "scope";
  return "general";
}

function extractMsgText(content: ChatCompressionMessage["content"]): string {
  if (typeof content === "string") return content;
  const unknownContent: unknown = content;
  if (!Array.isArray(unknownContent)) return "";
  return unknownContent
    .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text || "") : ""))
    .join(" ");
}

function parseCarriedMustKeepBlock(systemText: string, turnIndex: number): MustKeepFact[] {
  // Strip any model-authored <context_summary> prose before scanning carried facts
  // so LLM-written markup can never forge or reinstate permissions.
  const withoutSummary = systemText.replace(/<context_summary[\s\S]*?<\/context_summary>/gi, "");
  const match = /<must_keep_facts\s+authoritative="true"[^>]*>([\s\S]*?)<\/must_keep_facts>/i.exec(withoutSummary)
    ?? /<must_keep_facts[^>]*>([\s\S]*?)<\/must_keep_facts>/i.exec(withoutSummary);
  if (!match) return [];
  const facts: MustKeepFact[] = [];
  let clauseIdx = 0;
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    const parsed = CARRIED_FACT_LINE_RE.exec(line);
    if (!parsed) continue;
    const kind = parsed[1] as MustKeepFact["kind"];
    const text = compactLongClausePreservingImportant(parsed[2].trim(), 280);
    if (kind === "constraint") {
      for (const unit of expandConstraintClauseToUnits(text, clauseIdx++)) {
        facts.push({
          id: unit.id,
          kind: "constraint",
          source: "carried_over",
          turnIndex,
          clauseIndex: unit.clauseIndex,
          target: unit.target,
          targetKind: unit.targetKind,
          operation: unit.operation,
          sourceText: unit.sourceText,
          text: unit.text,
          superseded: false,
        });
      }
      continue;
    }
    facts.push({
      kind,
      source: "carried_over",
      topic: kind === "correction" ? detectCorrectionTopic(text) : undefined,
      turnIndex,
      clauseIndex: clauseIdx++,
      text,
      superseded: false,
    });
  }
  return facts;
}

function pushUniqueFact(facts: MustKeepFact[], entry: MustKeepFact): void {
  const norm = entry.text.toLowerCase();
  const duplicate = facts.some((f) => {
    if (f.kind !== entry.kind || f.superseded || f.completed) return false;
    if (entry.id && f.id && f.id === entry.id) return true;
    return f.text.toLowerCase() === norm;
  });
  if (!duplicate) facts.push(entry);
}

const TASK_STOPWORDS = new Set([
  "task", "tasks", "open", "pending", "todo", "done", "completed", "finished", "resolved",
  "selesai", "sudah", "tugas", "pekerjaan", "belum", "masih", "now", "sekarang", "that", "this",
  "with", "from", "have", "been", "were", "yang", "untuk", "pada", "dari",
]);

function applyClauseSupersession(facts: MustKeepFact[], clause: string, turnIndex: number): void {
  if (LIFT_CONSTRAINT_RE.test(clause)) {
    const activeConstraints = facts.filter((f) => f.kind === "constraint" && !f.superseded);
    const revokeAll = isExplicitRevokeAllClause(clause);
    if (revokeAll.revokeAll) {
      for (const f of activeConstraints) {
        if (revokeAll.operation === "all" || (f.operation ?? "general") === revokeAll.operation || (revokeAll.operation === "edit" && f.targetKind && f.targetKind !== "global")) {
          f.superseded = true;
          f.supersededByTurn = turnIndex;
        }
      }
    } else {
      const liftedTargets = extractScopedTargets(clause);
      const liftOp = detectConstraintOperation(clause);
      // Empty target NEVER means "lift all restrictions" — keep active constraints intact.
      for (const target of liftedTargets) {
        const { matched, ambiguous } = matchConstraintsForLift(activeConstraints, target, liftOp);
        for (const fact of matched) {
          fact.superseded = true;
          fact.supersededByTurn = turnIndex;
        }
        for (const amb of ambiguous) {
          amb.needsClarification = true;
        }
      }
    }
  }
  if (TASK_DONE_RE.test(clause)) {
    const rawTokens = clause.toLowerCase().match(/[a-z0-9][a-z0-9._/-]{2,}/g) ?? [];
    const tokens = rawTokens.filter((w) => !TASK_STOPWORDS.has(w));
    const distinctIds = tokens.filter((w) => /[-_/.\d]/.test(w) || w.length >= 8);
    for (const f of facts) {
      if (f.kind !== "open_task" || f.completed) continue;
      const lowerFact = f.text.toLowerCase();
      const matches = tokens.filter((w) => lowerFact.includes(w));
      const idMatch = distinctIds.some((id) => lowerFact.includes(id));
      if (matches.length >= 2 || idMatch) {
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
      const clauses = splitConstraintClauses(raw);
      for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex++) {
        const clause = clauses[clauseIndex];
        applyClauseSupersession(facts, clause, i);
        const scopedTargets = extractScopedTargets(clause).map((t) => t.raw);
        const safeClause = compactLongClausePreservingImportant(clause, 280, scopedTargets);
        if (CONSTRAINT_RE.test(clause)) {
          for (const unit of expandConstraintClauseToUnits(clause, clauseIndex)) {
            pushUniqueFact(facts, {
              id: unit.id,
              kind: "constraint",
              source: "user",
              turnIndex: i,
              clauseIndex,
              target: unit.target,
              targetKind: unit.targetKind,
              operation: unit.operation,
              sourceText: unit.sourceText,
              text: unit.text,
              superseded: false,
            });
          }
        }
        if (CORRECTION_RE.test(clause)) {
          const topic = detectCorrectionTopic(clause);
          if (topic === "language") latestLanguageCorrectionIdx = i;
          // Topic-scoped supersession: newer user correction on the same topic supersedes older ones
          if (topic !== "general") {
            for (const prev of facts) {
              if (
                prev.kind === "correction" &&
                !prev.superseded &&
                (prev.topic ?? detectCorrectionTopic(prev.text)) === topic &&
                prev.turnIndex < i
              ) {
                prev.superseded = true;
                prev.supersededByTurn = i;
              }
            }
          }
          pushUniqueFact(facts, {
            kind: "correction",
            source: "user",
            topic,
            turnIndex: i,
            clauseIndex,
            text: safeClause,
            superseded: false,
          });
        }
        if (OPEN_TASK_RE.test(clause) && !TASK_DONE_RE.test(clause)) {
          pushUniqueFact(facts, {
            kind: "open_task",
            source: "user",
            turnIndex: i,
            clauseIndex,
            text: safeClause,
            superseded: false,
          });
        }
      }
    } else if (msg.role === "assistant") {
      // Never parse <must_keep_facts> or permission lifts from assistant prose.
      const strippedAssistant = raw
        .replace(/<must_keep_facts[\s\S]*?<\/must_keep_facts>/gi, "")
        .replace(/<active_context_state[\s\S]*?<\/active_context_state>/gi, "")
        .replace(/<context_summary[\s\S]*?<\/context_summary>/gi, "");
      for (const clause of splitConstraintClauses(strippedAssistant)) {
        const safeClause = compactLongClausePreservingImportant(clause, 280);
        if (DECISION_RE.test(clause)) {
          pushUniqueFact(facts, { kind: "decision", source: "assistant", turnIndex: i, text: safeClause, superseded: false });
        }
        if (OPEN_TASK_RE.test(clause) && !TASK_DONE_RE.test(clause)) {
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

  private keyFor(
    workspaceId: string,
    relPath: string,
    startLine: number,
    endLine: number,
    format = "default"
  ): string {
    const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
    return `${workspaceId}|${norm}|${startLine}:${endLine}|${format}`;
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
    currentContentHash: string,
    format = "default"
  ): string | null {
    const key = this.keyFor(workspaceId, relPath, startLine, endLine, format);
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
    content: string,
    format = "default"
  ): void {
    this.entries.set(this.keyFor(workspaceId, relPath, startLine, endLine, format), {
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
const LOG_FRAME_LINE_RE =
  /(?:^\s*frame:\s*|(?:\bat\s+|\()[^\s()]*\.(?:[cm]?[jt]sx?|py|rs|go):\d+)/i;
const LOG_META_LINE_RE = /^(?:kind|test|error|frame|lines|spill):\s+/i;

/**
 * Compacts long terminal output while keeping command, exit code, failure kind,
 * test name, any unique error line & repo frame from the middle of the log, and
 * redacting secrets BEFORE truncation. Idempotent across multiple compactions.
 */
export function compactTerminalLog(params: {
  command: string;
  exitCode: number;
  output: string;
  maxChars?: number;
  extraSecrets?: Iterable<string>;
  failureKind?: string;
  failureSignature?: string | null;
  testName?: string | null;
  firstRepoFrame?: string | null;
  originalLines?: number;
  spillId?: string;
}): CompactedTerminalLog {
  const maxChars = Math.max(240, params.maxChars ?? 640);
  const redacted = redactSecrets(params.output || "", params.extraSecrets);
  const lines = redacted.split(/\r?\n/);

  const existingMeta = (prefix: string): string | null => {
    const hit = lines.find((l) => l.trim().toLowerCase().startsWith(prefix));
    return hit ? hit.trim().slice(prefix.length).trim() : null;
  };

  const isMarkerLine = (trimmed: string) =>
    trimmed.startsWith("... [distilled ") || trimmed.startsWith("... [Compaction ");

  const errorLine =
    (params.failureSignature ? redactSecrets(params.failureSignature, params.extraSecrets).slice(0, 220) : null) ??
    existingMeta("error:") ??
    lines
      .find((line) => {
        const t = line.trim();
        return t.length > 0 && !LOG_META_LINE_RE.test(t) && !isMarkerLine(t) && LOG_ERROR_LINE_RE.test(t);
      })
      ?.trim()
      .slice(0, 220) ??
    null;

  const frameLine =
    params.firstRepoFrame ??
    existingMeta("frame:") ??
    lines
      .find((line) => LOG_FRAME_LINE_RE.test(line) && !/node_modules|node:internal/i.test(line))
      ?.trim()
      .slice(0, 140) ??
    null;

  const testLine = params.testName ?? existingMeta("test:");
  const kindLine =
    params.failureKind ??
    existingMeta("kind:") ??
    (params.exitCode === 124 ? "timeout" : params.exitCode === 130 ? "aborted" : undefined);
  const spillLine = params.spillId ?? existingMeta("spill:");
  const linesCount = params.originalLines ?? (existingMeta("lines:") ? Number(existingMeta("lines:")) : lines.length);

  const safeCmd = redactSecrets(params.command, params.extraSecrets);
  const header = `[cmd: ${safeCmd} | exit=${params.exitCode}${kindLine ? ` | kind=${kindLine}` : ""}${Number.isFinite(linesCount) && linesCount > 0 ? ` | lines=${linesCount}` : ""}]`;
  const parts = [header];
  if (testLine) parts.push(`test: ${testLine.slice(0, 120)}`);
  if (errorLine) parts.push(`error: ${errorLine}`);
  if (frameLine) parts.push(`frame: ${frameLine}`);
  if (spillLine) parts.push(`spill: ${spillLine}`);

  const tail = redacted.slice(-140).replace(/\s+/g, " ").trim();
  if (
    tail &&
    !redacted.trimStart().startsWith("[cmd: ") &&
    (!errorLine || !errorLine.includes(tail.slice(0, 40)))
  ) {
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
