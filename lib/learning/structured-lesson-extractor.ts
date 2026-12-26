import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import {
  normalizeMemoryTopicKey,
  upsertEpisodicMemory,
  type EpisodicMemoryCategory,
} from "@/lib/memory-index";
import { redactSecrets } from "@/lib/secret-mask";

export const structuredLessonSchema = z.object({
  situation: z.string().trim().min(6).max(320),
  action: z.string().trim().min(6).max(320),
  evidence: z.string().trim().min(4).max(400),
  scope: z.enum(["global", "repo"]),
  kind: z.enum(["user_correction", "verified_fix"]),
  topicKey: z.string().trim().min(2).max(80).optional(),
  replacesTopicKey: z.string().trim().min(2).max(80).optional(),
  category: z.enum(["preference", "fact", "pitfall", "workflow", "decision"]).optional(),
});

export type StructuredLesson = z.infer<typeof structuredLessonSchema>;

export type PendingLessonStatus = "pending_approval" | "approved" | "rejected" | "superseded";

export interface PendingLessonRecord extends StructuredLesson {
  id: string;
  workspaceScope: string;
  topicKey: string;
  contentHash: string;
  status: PendingLessonStatus;
  createdAt: number;
  updatedAt: number;
  approvedMemoryId?: number;
  supersededById?: string;
  rejectReason?: string;
}

export type SmallModelCompleter = (prompt: string) => Promise<string | null>;

const PENDING_FILE_NAME = "pending-lessons.json";
const MAX_PENDING_RECORDS = 100;

function getPendingLessonsPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "learning");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, PENDING_FILE_NAME);
}

function readPendingStore(baseDataDir?: string): PendingLessonRecord[] {
  const fp = getPendingLessonsPath(baseDataDir);
  if (!fs.existsSync(fp)) return [];
  try {
    const parsed = readJsonFileSync<unknown>(fp);
    return Array.isArray(parsed) ? (parsed as PendingLessonRecord[]) : [];
  } catch {
    return [];
  }
}

function writePendingStore(records: PendingLessonRecord[], baseDataDir?: string): void {
  writeFileAtomicSync(
    getPendingLessonsPath(baseDataDir),
    JSON.stringify(records.slice(0, MAX_PENDING_RECORDS), null, 2)
  );
}

function computeLessonHash(lesson: Pick<StructuredLesson, "situation" | "action" | "scope">): string {
  const norm = `${lesson.scope}|${lesson.situation}|${lesson.action}`
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 24);
}

/** Strips optional ```json fences and validates the fixed Hermes lesson schema. */
export function parseStructuredLessonJson(raw: string | null | undefined): {
  ok: true;
  lesson: StructuredLesson | null;
} | {
  ok: false;
  reason: string;
} {
  const text = (raw || "").trim();
  if (!text || text.toLowerCase() === "null") {
    return { ok: true, lesson: null };
  }
  const unfenced = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!unfenced || unfenced.toLowerCase() === "null") {
    return { ok: true, lesson: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced);
  } catch {
    return { ok: false, reason: "Model did not return valid JSON." };
  }
  if (parsed === null) return { ok: true, lesson: null };
  const checked = structuredLessonSchema.safeParse(parsed);
  if (!checked.success) {
    return { ok: false, reason: "Structured lesson failed schema validation." };
  }
  return { ok: true, lesson: checked.data };
}

/** Enforces safety, evidence, and verification gates before any lesson is queued or persisted. */
export function evaluateHermesLessonSaveFilter(params: {
  lesson: StructuredLesson;
  verificationPassed?: boolean;
}): { ok: true; sanitized: StructuredLesson; topicKey: string; contentHash: string } | { ok: false; reason: string } {
  const { lesson, verificationPassed } = params;
  if (lesson.kind === "verified_fix" && verificationPassed !== true) {
    return { ok: false, reason: "verified_fix requires passing verification evidence." };
  }
  const combined = `${lesson.situation}\n${lesson.action}\n${lesson.evidence}`;
  if (!scanMemorySafety(combined).safe || redactSecrets(combined) !== combined) {
    return { ok: false, reason: "Lesson rejected due to secret or unsafe content." };
  }
  if (/^\s*(?:maybe|guess|probably|might|perhaps|possibly|unverified|hypothesis)\b/i.test(lesson.evidence)) {
    return { ok: false, reason: "Hypotheses and guesses cannot be saved as durable lessons." };
  }
  const topicKey = normalizeMemoryTopicKey(lesson.topicKey || `${lesson.situation} ${lesson.action}`);
  const sanitized: StructuredLesson = {
    ...lesson,
    topicKey,
    ...(lesson.replacesTopicKey
      ? { replacesTopicKey: normalizeMemoryTopicKey(lesson.replacesTopicKey) }
      : {}),
  };
  return {
    ok: true,
    sanitized,
    topicKey,
    contentHash: computeLessonHash(sanitized),
  };
}

/** Builds a compact fixed-schema extraction prompt for a small fast model. */
export function buildStructuredLessonExtractorPrompt(params: {
  userMessage: string;
  assistantReply: string;
  verificationPassed: boolean;
  verificationSummary?: string;
}): string {
  return [
    "Extract AT MOST ONE durable lesson from this turn, or return literal `null` if none applies.",
    "Rules:",
    "- ONLY extract explicit user corrections/preferences (`user_correction`) OR fixes verified by passing tests (`verified_fix`).",
    "- NEVER extract guesses, hypotheses, general trivia, or unverified attempts.",
    "- Never include secrets, tokens, or personal credentials.",
    "- Return STRICT JSON matching this exact schema (no prose):",
    '{"situation":"...","action":"...","evidence":"...","scope":"global|repo","kind":"user_correction|verified_fix","topicKey":"short-kebab-key","replacesTopicKey":"optional-old-key","category":"preference|fact|pitfall|workflow|decision"}',
    "",
    `verificationPassed: ${params.verificationPassed ? "true" : "false"}`,
    params.verificationSummary ? `verificationSummary: ${params.verificationSummary.slice(0, 240)}` : "",
    `userMessage: ${params.userMessage.replace(/\s+/g, " ").trim().slice(0, 600)}`,
    `assistantReply: ${params.assistantReply.replace(/\s+/g, " ").trim().slice(0, 600)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Calls a small fast model to extract a structured lesson instead of brittle regex heuristics. */
export async function extractLessonWithSmallModel(params: {
  userMessage: string;
  assistantReply: string;
  verificationPassed: boolean;
  verificationSummary?: string;
  completer: SmallModelCompleter;
}): Promise<{ ok: true; lesson: StructuredLesson | null } | { ok: false; reason: string }> {
  const prompt = buildStructuredLessonExtractorPrompt(params);
  let raw: string | null = null;
  try {
    raw = await params.completer(prompt);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Extractor call failed." };
  }
  const parsed = parseStructuredLessonJson(raw);
  if (!parsed.ok || !parsed.lesson) return parsed;
  const filtered = evaluateHermesLessonSaveFilter({
    lesson: parsed.lesson,
    verificationPassed: params.verificationPassed,
  });
  if (!filtered.ok) return filtered;
  return { ok: true, lesson: filtered.sanitized };
}

/** Stages a filtered lesson into `pending_approval`, deduping matches and superseding conflicts. */
export function stagePendingLesson(params: {
  lesson: StructuredLesson;
  workspaceScope: string;
  verificationPassed?: boolean;
  baseDataDir?: string;
  nowMs?: number;
}): {
  ok: boolean;
  action: "staged" | "deduped" | "rejected";
  record?: PendingLessonRecord;
  supersededIds?: string[];
  reason?: string;
} {
  const filtered = evaluateHermesLessonSaveFilter({
    lesson: params.lesson,
    verificationPassed: params.verificationPassed,
  });
  if (!filtered.ok) return { ok: false, action: "rejected", reason: filtered.reason };

  const effectiveScope =
    filtered.sanitized.scope === "global" ? "global" : (params.workspaceScope || "global").trim();
  const records = readPendingStore(params.baseDataDir);
  const now = params.nowMs ?? Date.now();

  const dup = records.find(
    (r) =>
      r.status === "pending_approval" &&
      r.workspaceScope === effectiveScope &&
      r.contentHash === filtered.contentHash
  );
  if (dup) {
    dup.evidence = filtered.sanitized.evidence;
    dup.updatedAt = now;
    writePendingStore(records, params.baseDataDir);
    return { ok: true, action: "deduped", record: dup, supersededIds: [] };
  }

  const newId = `pl_${crypto.randomBytes(6).toString("hex")}`;
  const conflictKeys = new Set(
    [filtered.topicKey, filtered.sanitized.replacesTopicKey].filter(
      (k): k is string => Boolean(k)
    )
  );
  const supersededIds: string[] = [];
  for (const r of records) {
    if (
      r.status === "pending_approval" &&
      r.workspaceScope === effectiveScope &&
      conflictKeys.has(r.topicKey)
    ) {
      r.status = "superseded";
      r.supersededById = newId;
      r.updatedAt = now;
      supersededIds.push(r.id);
    }
  }

  const record: PendingLessonRecord = {
    ...filtered.sanitized,
    id: newId,
    workspaceScope: effectiveScope,
    topicKey: filtered.topicKey,
    contentHash: filtered.contentHash,
    status: "pending_approval",
    createdAt: now,
    updatedAt: now,
  };
  records.unshift(record);
  writePendingStore(records, params.baseDataDir);
  return { ok: true, action: "staged", record, supersededIds };
}

export function listPendingLessons(params?: {
  status?: PendingLessonStatus | "all";
  workspaceScope?: string;
  baseDataDir?: string;
}): PendingLessonRecord[] {
  const statusFilter = params?.status ?? "pending_approval";
  const scopeFilter = params?.workspaceScope?.trim();
  return readPendingStore(params?.baseDataDir).filter((r) => {
    if (statusFilter !== "all" && r.status !== statusFilter) return false;
    if (scopeFilter && r.workspaceScope !== scopeFilter && r.workspaceScope !== "global") return false;
    return true;
  });
}

/** Approves a pending lesson and commits it into SQLite FTS5 episodic memory (superseding conflicts). */
export function approvePendingLesson(params: {
  id: string;
  baseDataDir?: string;
  nowMs?: number;
}): { ok: boolean; record?: PendingLessonRecord; memoryId?: number; reason?: string } {
  const records = readPendingStore(params.baseDataDir);
  const rec = records.find((r) => r.id === params.id.trim());
  if (!rec) return { ok: false, reason: "Pending lesson not found." };
  if (rec.status !== "pending_approval") {
    return { ok: false, reason: `Lesson is already ${rec.status}.` };
  }
  const category: EpisodicMemoryCategory =
    rec.category ?? (rec.kind === "user_correction" ? "preference" : "workflow");
  const topicKey = rec.replacesTopicKey || rec.topicKey;
  const content = `Situation: ${rec.situation} | Action: ${rec.action} | Evidence: ${rec.evidence}`;
  const up = upsertEpisodicMemory({
    scope: rec.workspaceScope,
    category,
    topicKey,
    title: rec.action.slice(0, 80),
    content,
    confidence: rec.kind === "user_correction" ? 0.96 : 0.92,
    memoryKind: rec.kind === "user_correction" ? "preference" : "fact",
    sourceKind: rec.kind === "user_correction" ? "user_confirmed" : "code_verified",
    baseDataDir: params.baseDataDir,
    nowMs: params.nowMs,
  });
  if (!up.ok) {
    return { ok: false, reason: up.reason || "Failed to save approved lesson." };
  }
  rec.status = "approved";
  rec.approvedMemoryId = up.id;
  rec.updatedAt = params.nowMs ?? Date.now();
  writePendingStore(records, params.baseDataDir);
  return { ok: true, record: rec, memoryId: up.id };
}

export function rejectPendingLesson(params: {
  id: string;
  reason?: string;
  baseDataDir?: string;
  nowMs?: number;
}): { ok: boolean; record?: PendingLessonRecord; reason?: string } {
  const records = readPendingStore(params.baseDataDir);
  const rec = records.find((r) => r.id === params.id.trim());
  if (!rec) return { ok: false, reason: "Pending lesson not found." };
  if (rec.status !== "pending_approval") {
    return { ok: false, reason: `Lesson is already ${rec.status}.` };
  }
  rec.status = "rejected";
  if (params.reason) rec.rejectReason = params.reason.slice(0, 240);
  rec.updatedAt = params.nowMs ?? Date.now();
  writePendingStore(records, params.baseDataDir);
  return { ok: true, record: rec };
}
