import "server-only";
import { fetchLiveModels, getClientForModel } from "@/lib/llm";
import {
  extractLessonWithSmallModel,
  stagePendingLesson,
} from "@/lib/learning/structured-lesson-extractor";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";

const FAST_MODEL_HINT_RE = /\b(flash|lite|mini|haiku|small|nano|low|instant)\b/i;

function pickSmallExtractorModel(
  models: Array<{ id: string; available?: boolean; executionStatus?: string | null }>
): string | null {
  const ready = models.filter((m) => m.available !== false && m.executionStatus === "ready");
  if (ready.length === 0) return null;
  const fast = ready.find((m) => FAST_MODEL_HINT_RE.test(m.id));
  return (fast ?? ready[0]).id;
}

/**
 * Runs post-turn small-model structured lesson extraction off the critical response path.
 * Extracted lessons are always staged as `pending_approval` until approved by the user.
 */
export async function runPostTurnStructuredLessonExtraction(params: {
  userMessage: string;
  assistantReply: string;
  workspaceScope: string;
  verificationPassed: boolean;
  verificationSummary?: string;
  baseDataDir?: string;
  timeoutMs?: number;
}): Promise<void> {
  if (!params.userMessage.trim() || !params.assistantReply.trim()) return;
  try {
    const catalog = await fetchLiveModels();
    const modelId = pickSmallExtractorModel(catalog.models);
    if (!modelId) return;

    const extracted = await extractLessonWithSmallModel({
      userMessage: params.userMessage,
      assistantReply: params.assistantReply,
      verificationPassed: params.verificationPassed,
      verificationSummary: params.verificationSummary,
      completer: async (prompt) => {
        const clientInfo = getClientForModel(modelId);
        if (!clientInfo?.client) return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 8000);
        try {
          const resp = await clientInfo.client.chat.completions.create(
            {
              model: clientInfo.upstreamModel,
              temperature: 0,
              max_tokens: 260,
              messages: [
                {
                  role: "system",
                  content:
                    "You extract at most one durable lesson as strict JSON matching the requested schema, or return null.",
                },
                { role: "user", content: prompt },
              ],
            },
            { signal: controller.signal }
          );
          return resp.choices?.[0]?.message?.content ?? null;
        } finally {
          clearTimeout(timer);
        }
      },
    });

    if (extracted.ok && extracted.lesson) {
      stagePendingLesson({
        lesson: extracted.lesson,
        workspaceScope: params.workspaceScope,
        verificationPassed: params.verificationPassed,
        baseDataDir: params.baseDataDir,
      });
    }
  } catch (err) {
    reportSwallowedError("self-learning", "runPostTurnStructuredLessonExtraction", err);
  }
}
