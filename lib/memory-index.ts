import "server-only";

export {
  closeMemoryIndexDb,
  shrinkMemoryIndexMemory,
  normalizeMemoryTopicKey,
  type EpisodicMemoryCategory,
  type EpisodicMemoryKind,
  type EpisodicMemoryRecord,
  type EpisodicMemorySource,
  type SkillTelemetryRecord,
  type TurnLessonRecord,
} from "@/lib/memory/db";
export {
  MEMORY_DELETION_SCOPE_NOTICE,
  MEMORY_TTL_MS,
  computeMemoryVersionHash,
  getMemoryScopeGeneration,
  upsertEpisodicMemory,
  recallRelevantMemories,
  countScopedActiveMemories,
  listScopedEpisodicMemories,
  listScopedEpisodicMemoriesPage,
  listScopedMemoriesByTopicPrefix,
  deleteEpisodicMemoryById,
  deleteScopedMemoryById,
  deleteMemoriesByWorkspaceScope,
  deleteMemoriesByWorkspaceScopeConfirmed,
  correctEpisodicMemory,
  exportScopedMemories,
  invalidateStaleCodeFacts,
  rebuildMemoryFtsIndex,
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
export {
  migrateLegacySqliteWorkspaceScope,
  listReviewableLegacyGlobalMemories,
  type LegacySqliteMigrationResult,
} from "@/lib/memory/legacy-migration";
