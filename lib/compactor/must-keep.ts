import { redactSecrets } from "@/lib/secret-mask";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

export interface MustKeepFact {
  kind: "constraint" | "correction" | "decision" | "open_task" | "failed_test";
  turnIndex: number;
  text: string;
  superseded: boolean;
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
const CORRECTION_RE = /\b(?:actually|correction|instead|koreksi|ganti|ubah|berubah|mulai sekarang)\b/i;
const DECISION_RE = /\b(?:decided|decision|we will|pilih|keputusan|sepakat|use\s+[a-z0-9-]+)\b/i;
const OPEN_TASK_RE = /\b(?:todo|remaining|pending|still need|tersisa|tertunda|belum selesai|open task)\b/i;
const FAILED_TEST_RE = /\b(?:FAIL|AssertionError|exitCode["']?\s*[:=]\s*[1-9]|failed)\b/i;

const LANGUAGE_CORRECTION_RE = /\b(?:english|indonesian|bahasa inggris|bahasa indonesia|reply in|jawab pakai)\b/i;

function extractMsgText(content: ChatCompressionMessage["content"]): string {
  if (typeof content === "string") return content;
  const unknownContent: unknown = content;
  if (!Array.isArray(unknownContent)) return "";
  return unknownContent
    .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text || "") : ""))
    .join(" ");
}

/**
 * Extracts active constraints, latest user corrections, decisions, failed tests,
 * and open tasks so compaction retains mandatory facts and marks superseded rules.
 */
export function extractMustKeepFacts(messages: ChatCompressionMessage[]): MustKeepFact[] {
  const facts: MustKeepFact[] = [];
  let latestLanguageCorrectionIdx = -1;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const raw = extractMsgText(msg.content).replace(/\s+/g, " ").trim();
    if (!raw) continue;
    const text = redactSecrets(raw).slice(0, 280);

    if (msg.role === "user") {
      if (CONSTRAINT_RE.test(raw)) {
        facts.push({ kind: "constraint", turnIndex: i, text, superseded: false });
      }
      if (CORRECTION_RE.test(raw)) {
        if (LANGUAGE_CORRECTION_RE.test(raw)) latestLanguageCorrectionIdx = i;
        facts.push({ kind: "correction", turnIndex: i, text, superseded: false });
      }
      if (OPEN_TASK_RE.test(raw)) {
        facts.push({ kind: "open_task", turnIndex: i, text, superseded: false });
      }
    } else if (msg.role === "assistant") {
      if (DECISION_RE.test(raw)) {
        facts.push({ kind: "decision", turnIndex: i, text, superseded: false });
      }
      if (OPEN_TASK_RE.test(raw)) {
        facts.push({ kind: "open_task", turnIndex: i, text, superseded: false });
      }
    } else if (msg.role === "tool" && FAILED_TEST_RE.test(raw)) {
      facts.push({ kind: "failed_test", turnIndex: i, text, superseded: false });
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
      }
    }
  }

  return facts;
}

/**
 * Reserves output + tool budget based on effective model capacity (including
 * smaller-model failover) and trims optional blocks before ever dropping constraints.
 */
export function allocateContextBudget(params: {
  modelContextChars: number;
  reservedOutputChars: number;
  reservedToolChars: number;
  candidateBlocks: ContextCandidateBlock[];
}): ContextBudgetAllocation {
  const reservedOutputChars = Math.max(0, params.reservedOutputChars);
  const reservedToolChars = Math.max(0, params.reservedToolChars);
  const availableForContextChars = Math.max(
    0,
    params.modelContextChars - reservedOutputChars - reservedToolChars
  );

  const mandatory = params.candidateBlocks.filter((b) => b.mandatory);
  const optional = params.candidateBlocks
    .filter((b) => !b.mandatory)
    .sort((a, b) => {
      const scoreA = a.relevance * 0.65 + a.freshness * 0.35;
      const scoreB = b.relevance * 0.65 + b.freshness * 0.35;
      return scoreB - scoreA;
    });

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
      keptIds,
      trimmedIds,
      insufficientBudget: true,
      reason: `Mandatory constraints (${usedChars} chars) exceed available context (${availableForContextChars} chars) after output/tool reserves.`,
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
 * line from the middle of the log, and redacting secrets.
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

  const header = `[cmd: ${redactSecrets(params.command, params.extraSecrets)} | exit=${params.exitCode}]`;
  const parts = [header];
  if (errorLine) parts.push(`error: ${errorLine}`);
  const tail = redacted.slice(-140).replace(/\s+/g, " ").trim();
  if (tail && (!errorLine || !errorLine.includes(tail.slice(0, 40)))) {
    parts.push(`tail: ${tail}`);
  }
  const summary = parts.join("\n").slice(0, maxChars);

  return {
    command: redactSecrets(params.command, params.extraSecrets),
    exitCode: params.exitCode,
    originalChars: (params.output || "").length,
    compactedChars: summary.length,
    summary,
    preservedErrorLine: errorLine,
  };
}
