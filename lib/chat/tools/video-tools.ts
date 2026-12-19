import { resolveVisionModelChain } from "@/lib/models";
import { getClientForModel } from "@/lib/llm";
import { extractVideoKeyframes } from "@/lib/visual-doc";
import { resolveLocalPath } from "@/lib/local-fs";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleInspectVideo(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    toolsUsed,
    send,
    effectivePreset,
    liveIds,
    request,
    toolTurn,
   } = context;
  const rawPath = String(args.path ?? "").trim();
  const question =
    String(args.question ?? "").trim() ||
    "Describe the chronological sequence of events, UI states, text, animations, or issues visible across these video keyframes in detail.";
  const maxFrames = typeof args.max_frames === "number" ? args.max_frames : 6;
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Local desktop mode is required to inspect local video files.",
      }),
    });
  } else {
    const resolvedVideo = resolveLocalPath(rawPath, toolTurn.currentLocalCwd);
    const vRes = extractVideoKeyframes(resolvedVideo, { maxFrames });
    toolsUsed.push("inspect_video");
    send("tool_call", {
      name: "inspect_video",
      path: resolvedVideo,
      count: vRes.frames.length,
    });
    if (!vRes.ok || vRes.frames.length === 0) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          path: resolvedVideo,
          error: vRes.error || "Failed to extract frames from video",
        }),
      });
    } else {
      const tsSummary = vRes.frames
        .map((f) => `Frame ${f.index} (${f.timestampLabel})`)
        .join(", ");
      const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
      let visualAnalysis = "";
      let visionErr = "";
      const tryVideoVisionModels = async () => {
        for (const vModel of visionCandidates) {
          try {
            const { client: visionClient, upstreamModel: visionUpstreamModel } =
              getClientForModel(vModel);
            const vResp = await visionClient.chat.completions.create(
              {
                model: visionUpstreamModel,
                max_tokens: 1100,
                messages: [
                  {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: `${question}\n\nVideo metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. Chronological frames attached: ${tsSummary}.`,
                      },
                      ...vRes.frames.map((fr) => ({
                        type: "image_url" as const,
                        image_url: { url: fr.dataUrl },
                      })),
                    ],
                  },
                ],
              },
              { signal: request.signal }
            );
            const textOut = vResp.choices?.[0]?.message?.content?.trim() || "";
            if (textOut) {
              visualAnalysis = textOut;
              break;
            }
          } catch (ve) {
            visionErr = ve instanceof Error ? ve.message : "Vision request failed";
          }
        }
      };
      await tryVideoVisionModels();
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(
          visualAnalysis
            ? {
                ok: true,
                path: resolvedVideo,
                durationSec: vRes.durationSec,
                fps: vRes.fps,
                resolution: `${vRes.width ?? "?"}x${vRes.height ?? "?"}`,
                framesSampled: vRes.frames.map((f) => f.timestampLabel),
                analysis: visualAnalysis,
              }
            : {
                ok: false,
                path: resolvedVideo,
                error: visionErr || "No vision model available to analyze video frames",
              }
        ),
      });
    }
  }
}
