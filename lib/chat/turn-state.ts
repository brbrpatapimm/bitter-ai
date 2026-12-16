import "server-only";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { NON_DESKTOP_RESEARCH_OR_INFO_RE } from "@/lib/app-automation";
import { redactSecrets } from "@/lib/secret-mask";
import type { ChatTurnMode } from "@/lib/chat/intent-router";
import type { AgentToolProfile, ToolCatalogStrategy } from "@/lib/token-optimizer";

export type TurnPhase =
  | "route"
  | "execute_tools"
  | "verify"
  | "synthesize"
  | "persist"
  | "done"
  | "aborted"
  | "failed";

export interface TurnToolTraceEntry {
  name: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  target?: string;
}

export interface TurnFailoverTraceEntry {
  fromModel: string;
  toModel: string;
  reason: string;
}

export interface TurnTraceRecord {
  turnId: string;
  conversationId: string;
  workspaceScope: string;
  turnMode: ChatTurnMode;
  toolProfile?: AgentToolProfile;
  toolStrategy?: ToolCatalogStrategy;
  toolCount?: number;
  prunedFromCount?: number;
  lazyMcpCount?: number;
  toolSchemaChars?: number;
  toolSchemaCharsSaved?: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  userPrompt: string;
  modelPrimary: string;
  modelUsed: string;
  phaseReached: TurnPhase;
  outcome: "success" | "partial" | "error" | "aborted";
  stepsCount: number;
  assistantChars: number;
  skillsActivated: string[];
  memoriesRecalled: number;
  guardsTriggered: string[];
  failovers: TurnFailoverTraceEntry[];
  tools: TurnToolTraceEntry[];
  recoveredErrors: number;
  unrecoveredErrors: number;
  errorSummary?: string;
}

export interface NoToolHallucinationCheckInput {
  callsCount: number;
  hadActionToolCall: boolean;
  alreadyTriggered: boolean;
  isPlanMode: boolean;
  isDesktopControlTurn: boolean;
  userMessage: string;
  stepText: string;
}

export interface NoToolHallucinationCheckResult {
  trigger: boolean;
  reason?: "false_completion_claim" | "desktop_silent_skip";
}

const FALSE_COMPLETION_CLAIM_RE =
  /\b(selesai\.|terkirim|sudah dikirim|berhasil dikirim|sudah dibuka|sudah diputar|telah dikirim|masih ada \d+ kontak|sent successfully|has been sent)\b/i;

const HONEST_NEGATIVE_OR_CLARIFY_RE =
  /^(?:\*\*)?(?:tidak|belum|maaf|gambarnya belum|file(?:nya)? belum)/i;

/**
 * Pure, testable guardrail check preventing models from falsely claiming desktop/file
 * completion without running any tool, while never wiping legitimate honest negative
 * answers or informational Q&A replies.
 */
export function evaluateNoToolHallucinationGuard(
  input: NoToolHallucinationCheckInput
): NoToolHallucinationCheckResult {
  if (
    input.callsCount > 0 ||
    input.hadActionToolCall ||
    input.alreadyTriggered ||
    input.isPlanMode
  ) {
    return { trigger: false };
  }

  const trimmedStep = (input.stepText || "").trim();
  if (!trimmedStep) return { trigger: false };

  if (input.isDesktopControlTurn && FALSE_COMPLETION_CLAIM_RE.test(trimmedStep)) {
    return { trigger: true, reason: "false_completion_claim" };
  }

  const isHonestNegativeOrQuestion =
    /\?$/.test(trimmedStep) || HONEST_NEGATIVE_OR_CLARIFY_RE.test(trimmedStep);

  if (
    input.isDesktopControlTurn &&
    !NON_DESKTOP_RESEARCH_OR_INFO_RE.test(input.userMessage) &&
    !isHonestNegativeOrQuestion
  ) {
    return { trigger: true, reason: "desktop_silent_skip" };
  }

  return { trigger: false };
}

/**
 * Structured per-turn state & trace recorder. Captures tool timings, failovers,
 * active skills, and triggered guards cleanly so post-turn self-learning and
 * offline training evals have deterministic telemetry.
 */
export class TurnTraceRecorder {
  readonly turnId: string;
  readonly conversationId: string;
  readonly workspaceScope: string;
  readonly turnMode: ChatTurnMode;
  readonly userPrompt: string;
  readonly startedAtMs: number;

  modelPrimary: string;
  modelUsed: string;
  phase: TurnPhase = "route";
  stepsCount = 0;
  memoriesRecalled = 0;
  toolProfile?: AgentToolProfile;
  toolStrategy?: ToolCatalogStrategy;
  toolCount?: number;
  prunedFromCount?: number;
  lazyMcpCount?: number;
  toolSchemaChars?: number;
  toolSchemaCharsSaved?: number;

  private readonly skillsSet = new Set<string>();
  private readonly guards: string[] = [];
  private readonly failovers: TurnFailoverTraceEntry[] = [];
  private readonly tools: TurnToolTraceEntry[] = [];

  constructor(params: {
    turnId: string;
    conversationId: string;
    workspaceScope: string;
    turnMode: ChatTurnMode;
    userPrompt: string;
    modelPrimary: string;
  }) {
    this.turnId = params.turnId;
    this.conversationId = params.conversationId;
    this.workspaceScope = params.workspaceScope;
    this.turnMode = params.turnMode;
    this.userPrompt = params.userPrompt.slice(0, 600);
    this.modelPrimary = params.modelPrimary;
    this.modelUsed = params.modelPrimary;
    this.startedAtMs = Date.now();
  }

  transition(next: TurnPhase): void {
    this.phase = next;
  }

  addSkills(names: string[]): void {
    for (const n of names) {
      if (n && n.trim()) this.skillsSet.add(n.trim());
    }
  }

  recordGuard(guardName: string): void {
    if (guardName) this.guards.push(guardName);
  }

  recordFailover(fromModel: string, toModel: string, reason: string): void {
    this.failovers.push({
      fromModel,
      toModel,
      reason: reason.slice(0, 200),
    });
  }

  recordTool(entry: TurnToolTraceEntry): void {
    this.tools.push({
      name: entry.name,
      ok: entry.ok,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      ...(entry.error ? { error: redactSecrets(entry.error).slice(0, 240) } : {}),
      ...(entry.target ? { target: redactSecrets(entry.target).slice(0, 260) } : {}),
    });
  }

  getToolCount(): number {
    return this.tools.length;
  }

  hadToolErrorSince(startIdx: number): boolean {
    for (let i = Math.max(0, startIdx); i < this.tools.length; i++) {
      if (!this.tools[i].ok) return true;
    }
    return false;
  }

  finalize(params: {
    outcome: TurnTraceRecord["outcome"];
    assistantChars: number;
    modelUsed?: string;
    errorSummary?: string;
  }): TurnTraceRecord {
    if (params.modelUsed) this.modelUsed = params.modelUsed;
    const finishedAtMs = Date.now();
    // Count errors that were followed by a successful call of the same tool (or clean overall turn)
    let recoveredErrors = 0;
    let unrecoveredErrors = 0;
    for (let i = 0; i < this.tools.length; i++) {
      const t = this.tools[i];
      if (t.ok) continue;
      const laterRecovered =
        params.outcome === "success" &&
        this.tools.slice(i + 1).some((later) => later.ok);
      if (laterRecovered) recoveredErrors++;
      else unrecoveredErrors++;
    }

    return {
      turnId: this.turnId,
      conversationId: this.conversationId,
      workspaceScope: this.workspaceScope,
      turnMode: this.turnMode,
      ...(this.toolProfile ? { toolProfile: this.toolProfile } : {}),
      ...(this.toolStrategy ? { toolStrategy: this.toolStrategy } : {}),
      ...(typeof this.toolCount === "number" ? { toolCount: this.toolCount } : {}),
      ...(typeof this.prunedFromCount === "number"
        ? { prunedFromCount: this.prunedFromCount }
        : {}),
      ...(typeof this.lazyMcpCount === "number" ? { lazyMcpCount: this.lazyMcpCount } : {}),
      ...(typeof this.toolSchemaChars === "number"
        ? { toolSchemaChars: this.toolSchemaChars }
        : {}),
      ...(typeof this.toolSchemaCharsSaved === "number"
        ? { toolSchemaCharsSaved: this.toolSchemaCharsSaved }
        : {}),
      startedAt: new Date(this.startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs: Math.max(0, finishedAtMs - this.startedAtMs),
      userPrompt: this.userPrompt,
      modelPrimary: this.modelPrimary,
      modelUsed: this.modelUsed,
      phaseReached: this.phase,
      outcome: params.outcome,
      stepsCount: this.stepsCount,
      assistantChars: params.assistantChars,
      skillsActivated: Array.from(this.skillsSet),
      memoriesRecalled: this.memoriesRecalled,
      guardsTriggered: [...this.guards],
      failovers: [...this.failovers],
      tools: [...this.tools],
      recoveredErrors,
      unrecoveredErrors,
      ...(params.errorSummary ? { errorSummary: params.errorSummary.slice(0, 260) } : {}),
    };
  }
}

const MAX_TRACE_FILE_BYTES = 5 * 1024 * 1024;

export function persistTurnTrace(
  trace: TurnTraceRecord,
  baseDataDir?: string
): string | null {
  try {
    const dir = path.join(baseDataDir ?? getBitterDataDir(), "traces");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const day = trace.finishedAt.slice(0, 10) || "unknown";
    const filePath = path.join(dir, `turns-${day}.jsonl`);
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_TRACE_FILE_BYTES) {
      // Rotate oversized daily trace file cleanly
      const rotated = path.join(dir, `turns-${day}.prev.jsonl`);
      try {
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(filePath, rotated);
      } catch {
        // Best-effort rotation
      }
    }
    fs.appendFileSync(filePath, `${JSON.stringify(trace)}\n`, "utf8");
    return filePath;
  } catch {
    return null;
  }
}

export function readRecentTurnTraces(
  limit = 30,
  baseDataDir?: string
): TurnTraceRecord[] {
  try {
    const dir = path.join(baseDataDir ?? getBitterDataDir(), "traces");
    if (!fs.existsSync(dir)) return [];
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("turns-") && f.endsWith(".jsonl"))
      .sort()
      .reverse();
    const out: TurnTraceRecord[] = [];
    for (const file of files) {
      if (out.length >= limit) break;
      const lines = fs
        .readFileSync(path.join(dir, file), "utf8")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .reverse();
      for (const line of lines) {
        if (out.length >= limit) break;
        try {
          out.push(JSON.parse(line) as TurnTraceRecord);
        } catch {
          // Skip malformed trace line
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}
