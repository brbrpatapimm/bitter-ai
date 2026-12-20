import "server-only";
import { scanMemorySafety } from "@/lib/bitter-memory";
import {
  type EpisodicMemoryRecord,
  type SkillTelemetryRecord,
  type TurnLessonRecord,
  mapEpisodicRow,
  openMemoryIndexDb,
} from "@/lib/memory/db";

const readNum = (row: Record<string, unknown> | undefined, key: string): number =>
  Number(row?.[key] ?? 0);

function computeNextSkillTelemetry(
  cur: Record<string, unknown> | undefined,
  outcome: "success" | "failure" | "correction",
  dur: number
) {
  const runs = readNum(cur, "runs") + 1;
  const successes = readNum(cur, "successes") + Number(outcome === "success");
  const failures = readNum(cur, "failures") + Number(outcome === "failure");
  const corrections = readNum(cur, "corrections") + Number(outcome === "correction");
  const consecutiveFailures = outcome === "success" ? 0 : readNum(cur, "consecutive_failures") + 1;
  const totalDurationMs = readNum(cur, "total_duration_ms") + dur;
  const successRate = runs > 0 ? successes / runs : 1;
  const shouldDisable = consecutiveFailures >= 3 || (runs >= 5 && successRate < 0.25);
  const autoDisabled = outcome === "success" ? 0 : shouldDisable ? 1 : readNum(cur, "auto_disabled");
  return {
    runs, successes, failures, corrections, consecutiveFailures, totalDurationMs, successRate, autoDisabled,
  };
}

export function recordSkillOutcome(input: {
  skillName: string;
  outcome: "success" | "failure" | "correction";
  durationMs?: number;
  error?: string;
  baseDataDir?: string;
}): SkillTelemetryRecord | null {
  const skillName = (input.skillName || "").trim();
  if (!skillName) return null;
  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) return null;

  const now = Date.now();
  const dur = Math.max(0, Math.round(input.durationMs ?? 0));
  const cur = db.prepare("SELECT * FROM skill_telemetry WHERE skill_name = ?").get(skillName);
  const next = computeNextSkillTelemetry(cur, input.outcome, dur);
  const lastError = input.error ? input.error.slice(0, 240) : null;

  db.prepare(
    `INSERT INTO skill_telemetry
      (skill_name, runs, successes, failures, corrections, consecutive_failures, total_duration_ms, last_outcome, last_error, last_used_at, auto_disabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(skill_name) DO UPDATE SET
      runs = excluded.runs,
      successes = excluded.successes,
      failures = excluded.failures,
      corrections = excluded.corrections,
      consecutive_failures = excluded.consecutive_failures,
      total_duration_ms = excluded.total_duration_ms,
      last_outcome = excluded.last_outcome,
      last_error = excluded.last_error,
      last_used_at = excluded.last_used_at,
      auto_disabled = excluded.auto_disabled`
  ).run(
    skillName, next.runs, next.successes, next.failures, next.corrections,
    next.consecutiveFailures, next.totalDurationMs, input.outcome, lastError, now, next.autoDisabled
  );

  return {
    skillName,
    runs: next.runs,
    successes: next.successes,
    failures: next.failures,
    corrections: next.corrections,
    consecutiveFailures: next.consecutiveFailures,
    avgDurationMs: Math.round(next.totalDurationMs / Math.max(1, next.runs)),
    successRate: next.successRate,
    lastOutcome: input.outcome,
    lastError,
    lastUsedAt: now,
    autoDisabled: next.autoDisabled === 1,
  };
}

export function getSuppressedSkillNames(baseDataDir?: string): Set<string> {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return new Set();
  const rows = db
    .prepare(`SELECT skill_name FROM skill_telemetry WHERE auto_disabled = 1`)
    .all();
  return new Set(rows.map((r) => String(r.skill_name || "")).filter(Boolean));
}

export function recordTurnLesson(input: {
  turnId: string;
  conversationId: string;
  workspaceScope: string;
  turnMode: string;
  summary: string;
  lesson: string;
  distilledSkill?: string | null;
  baseDataDir?: string;
}): boolean {
  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) return false;
  const safety = scanMemorySafety(`${input.summary}\n${input.lesson}`);
  if (!safety.safe) return false;
  try {
    db.prepare(
      `INSERT OR REPLACE INTO turn_lessons
        (turn_id, conversation_id, workspace_scope, turn_mode, summary, lesson, distilled_skill, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.turnId,
      input.conversationId,
      input.workspaceScope,
      input.turnMode,
      input.summary.slice(0, 260),
      input.lesson.slice(0, 1200),
      input.distilledSkill ?? null,
      Date.now()
    );
    return true;
  } catch {
    return false;
  }
}

export function getMemoryAndSkillStats(baseDataDir?: string): {
  activeMemories: number;
  supersededMemories: number;
  lessonsCount: number;
  recentMemories: EpisodicMemoryRecord[];
  skillTelemetry: SkillTelemetryRecord[];
  recentLessons: TurnLessonRecord[];
} {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) {
    return {
      activeMemories: 0,
      supersededMemories: 0,
      lessonsCount: 0,
      recentMemories: [],
      skillTelemetry: [],
      recentLessons: [],
    };
  }

  const now = Date.now();
  const activeRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM episodic_memories
       WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)`
    )
    .get(now);
  const supersededRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM episodic_memories WHERE status = 'superseded'`)
    .get();
  const lessonsRow = db.prepare(`SELECT COUNT(*) AS cnt FROM turn_lessons`).get();

  const recentMemories = db
    .prepare(
      `SELECT * FROM episodic_memories
       WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY last_used_at DESC LIMIT 20`
    )
    .all(now)
    .map(mapEpisodicRow);

  const skillTelemetry = db
    .prepare(`SELECT * FROM skill_telemetry ORDER BY runs DESC, last_used_at DESC LIMIT 30`)
    .all()
    .map((r) => {
      const runs = Number(r.runs ?? 0);
      const successes = Number(r.successes ?? 0);
      const totalDur = Number(r.total_duration_ms ?? 0);
      return {
        skillName: String(r.skill_name || ""),
        runs,
        successes,
        failures: Number(r.failures ?? 0),
        corrections: Number(r.corrections ?? 0),
        consecutiveFailures: Number(r.consecutive_failures ?? 0),
        avgDurationMs: Math.round(totalDur / Math.max(1, runs)),
        successRate: runs > 0 ? successes / runs : 1,
        lastOutcome: r.last_outcome == null ? null : String(r.last_outcome),
        lastError: r.last_error == null ? null : String(r.last_error),
        lastUsedAt: Number(r.last_used_at ?? 0),
        autoDisabled: Number(r.auto_disabled ?? 0) === 1,
      };
    });

  const recentLessons = db
    .prepare(`SELECT * FROM turn_lessons ORDER BY created_at DESC LIMIT 15`)
    .all()
    .map((r) => ({
      id: Number(r.id),
      turnId: String(r.turn_id || ""),
      conversationId: String(r.conversation_id || ""),
      workspaceScope: String(r.workspace_scope || "global"),
      turnMode: String(r.turn_mode || "general"),
      summary: String(r.summary || ""),
      lesson: String(r.lesson || ""),
      distilledSkill: r.distilled_skill == null ? null : String(r.distilled_skill),
      createdAt: Number(r.created_at ?? 0),
    }));

  return {
    activeMemories: Number(activeRow?.cnt ?? 0),
    supersededMemories: Number(supersededRow?.cnt ?? 0),
    lessonsCount: Number(lessonsRow?.cnt ?? 0),
    recentMemories,
    skillTelemetry,
    recentLessons,
  };
}
