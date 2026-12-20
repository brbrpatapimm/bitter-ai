/**
 * Bitter AI Stream Guard & Tool-Call Recovery Engine
 *
 * Thin compatibility facade over `lib/stream-guard/*`.
 */

export {
  ACP_NATIVE_TOOL_REJECTED_MARKER,
  type ParsedToolCall,
  type NormalizedPlanStep,
  type DetectedUserQuestion,
} from "./stream-guard/types";

export {
  StreamSanitizer,
  sanitizeHistoryAssistantText,
  stripMetaSelfTalk,
  extractCleanLiveUpdateText,
} from "./stream-guard/sanitizer";

export { parseLenientJson, extractFallbackToolCalls } from "./stream-guard/xml-parser";

export { normalizeToolCalls } from "./stream-guard/tool-normalizer";

export {
  normalizeCommittedPlanSteps,
  formatAutoStepForTool,
} from "./stream-guard/step-labels";

export {
  detectMonologueLoop,
  isSubstantiveTaskPrompt,
  extractImplicitUserQuestion,
  shouldInjectResumeCheckpoint,
  looksLikePassiveDeferral,
  looksLikeUnfulfilledActionAnnouncement,
} from "./stream-guard/turn-detectors";
