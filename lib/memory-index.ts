import "server-only";

export {
  closeMemoryIndexDb,
  normalizeMemoryTopicKey,
  type EpisodicMemoryCategory,
  type EpisodicMemoryRecord,
  type SkillTelemetryRecord,
  type TurnLessonRecord,
} from "@/lib/memory/db";
export {
  upsertEpisodicMemory,
  recallRelevantMemories,
  listScopedMemoriesByTopicPrefix,
  deleteEpisodicMemoryById,
  deleteScopedMemoryById,
  deleteMemoriesByWorkspaceScope,
  correctEpisodicMemory,
  exportScopedMemories,
  buildEpisodicMemoryPromptBlock,
  type UpsertEpisodicMemoryInput,
  type UpsertEpisodicMemoryResult,
} from "@/lib/memory/episodic";
export {
  recordSkillOutcome,
  getSuppressedSkillNames,
  recordTurnLesson,
  getMemoryAndSkillStats,
} from "@/lib/memory/telemetry";
