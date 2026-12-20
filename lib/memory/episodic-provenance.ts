import type {
  EpisodicMemoryCategory,
  EpisodicMemoryKind,
  EpisodicMemoryRecord,
  EpisodicMemorySource,
} from "@/lib/memory/db";
import { inferDefaultMemoryKind } from "@/lib/memory/db";

const DAY_MS = 24 * 60 * 60 * 1000;

export const MEMORY_TTL_MS: Record<EpisodicMemoryKind, number | null> = {
  preference: null,
  fact: 90 * DAY_MS,
  hypothesis: 14 * DAY_MS,
};

export const MEMORY_DELETION_SCOPE_NOTICE =
  "Deleting episodic memories removes them immediately from active recall and the local search index. Existing conversation history and legacy migration backups are not deleted.";

export function resolveMemoryKind(
  category: EpisodicMemoryCategory,
  explicit?: EpisodicMemoryKind
): EpisodicMemoryKind {
  if (explicit === "preference" || explicit === "fact" || explicit === "hypothesis") {
    return explicit;
  }
  return inferDefaultMemoryKind(category);
}

export function resolveMemorySource(explicit?: EpisodicMemorySource): EpisodicMemorySource {
  if (explicit === "user_confirmed" || explicit === "code_verified" || explicit === "inferred") {
    return explicit;
  }
  return "inferred";
}

export function computeMemoryExpiry(params: {
  memoryKind: EpisodicMemoryKind;
  nowMs: number;
  ttlMs?: number | null;
  expiresAt?: number | null;
}): number | null {
  if (params.expiresAt !== undefined) {
    return params.expiresAt;
  }
  if (params.ttlMs !== undefined) {
    return params.ttlMs === null ? null : params.nowMs + Math.max(0, params.ttlMs);
  }
  const defaultTtl = MEMORY_TTL_MS[params.memoryKind];
  return defaultTtl === null ? null : params.nowMs + defaultTtl;
}

export function normalizeMemoryFilePath(filePath?: string | null): string | null {
  const clean = (filePath || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  return clean.length > 0 ? clean : null;
}

export function buildRecallReason(rec: EpisodicMemoryRecord, activeScope?: string): string {
  const scopeLabel =
    rec.scope === "global"
      ? "global scope"
      : activeScope && rec.scope === activeScope
        ? "current workspace"
        : "workspace scope";

  if (rec.memoryKind === "preference" && rec.sourceKind === "user_confirmed") {
    return `Matched ${scopeLabel}: user-confirmed preference.`;
  }
  if (rec.memoryKind === "hypothesis") {
    return `Matched ${scopeLabel}: unconfirmed hypothesis (${rec.sourceKind}) — verify before relying on it.`;
  }
  if (rec.sourceKind === "code_verified") {
    return `Matched ${scopeLabel}: code-verified project fact${rec.filePath ? ` (${rec.filePath})` : ""} — confirm against latest files.`;
  }
  if (rec.sourceKind === "user_confirmed") {
    return `Matched ${scopeLabel}: user-confirmed project note.`;
  }
  return `Matched ${scopeLabel}: inferred ${rec.memoryKind} — verify against current project state.`;
}

export function formatPromptMemoryTag(rec: EpisodicMemoryRecord): string {
  const scopeTag = rec.scope === "global" ? "global" : "workspace";
  if (rec.memoryKind === "preference" && rec.sourceKind === "user_confirmed") {
    return `confirmed-preference/${scopeTag}`;
  }
  if (rec.memoryKind === "hypothesis") {
    return `unconfirmed-hypothesis/${scopeTag}`;
  }
  if (rec.sourceKind === "code_verified") {
    return `project-fact/code-verified/${scopeTag}`;
  }
  if (rec.sourceKind === "user_confirmed") {
    return `project-fact/user-confirmed/${scopeTag}`;
  }
  return `project-fact/inferred/${scopeTag}`;
}
