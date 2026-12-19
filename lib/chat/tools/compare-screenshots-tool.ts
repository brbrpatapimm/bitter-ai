import { resolveVisionModelChain } from "@/lib/models";
import { getClientForModel } from "@/lib/llm";
import { captureDesktopSnapshot, getMonitorSnapshotState } from "@/lib/screen-monitor";
import { readLocalImageAsDataUrl } from "@/lib/local-fs";
import type { ImagePreviewItem, VisualDiffItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleCompareScreenshots(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    send,
    canUseLocalFs,
    collectedToolItems,
    chatMessages,
    call,
    effectivePreset,
    liveIds,
    request,
    toolTurn,
   } = context;
  const targetApp =
    typeof args.target_app === "string" && args.target_app.trim()
      ? args.target_app.trim()
      : undefined;
  const beforePath =
    typeof args.before_path === "string" && args.before_path.trim()
      ? args.before_path.trim()
      : undefined;
  const afterPath =
    typeof args.after_path === "string" && args.after_path.trim()
      ? args.after_path.trim()
      : undefined;
  const question =
    String(args.question ?? "").trim() ||
    "Compare the Before and After screenshots and describe all visual, layout, text, and styling differences concisely.";

  send("tool_call", {
    name: "compare_screenshots",
    path: targetApp ? `Visual diff: ${targetApp}` : "Before vs After",
  });

  const loadComparisonImages = async () => {
    let beforeUrl = "";
    let beforeLabel = "Previous capture";
    if (beforePath && canUseLocalFs) {
      const imgA = readLocalImageAsDataUrl(beforePath, toolTurn.currentLocalCwd);
      if (imgA.dataUrl) {
        beforeUrl = imgA.dataUrl;
        beforeLabel = imgA.resolvedPath.split(/[\\/]/).pop() || beforePath;
      }
    } else {
      const prevShot = [...collectedToolItems]
        .reverse()
        .find((t): t is ImagePreviewItem => t.kind === "image_preview");
      if (prevShot?.dataUrl) {
        beforeUrl = prevShot.dataUrl;
        beforeLabel = prevShot.title;
      } else {
        const monState = getMonitorSnapshotState();
        if (monState.latestVisualSnapshot?.screenshotDataUrl) {
          beforeUrl = monState.latestVisualSnapshot.screenshotDataUrl;
          beforeLabel =
            monState.latestVisualSnapshot.activeApp || "Earlier monitor snapshot";
        }
      }
    }

    let afterUrl = "";
    let afterLabel = targetApp ? `${targetApp} (live)` : "Current capture";
    if (afterPath && canUseLocalFs) {
      const imgB = readLocalImageAsDataUrl(afterPath, toolTurn.currentLocalCwd);
      if (imgB.dataUrl) {
        afterUrl = imgB.dataUrl;
        afterLabel = imgB.resolvedPath.split(/[\\/]/).pop() || afterPath;
      }
    } else {
      const snap = await captureDesktopSnapshot({
        includeScreenshot: true,
        recordInHistory: true,
        targetApp,
      });
      if (snap.screenshotDataUrl) {
        afterUrl = snap.screenshotDataUrl;
        afterLabel =
          snap.capturedTarget === "window"
            ? `${snap.activeApp} (live)`
            : "Desktop (live)";
      }
    }
    return { beforeUrl, afterUrl, beforeLabel, afterLabel };
  };
  const { beforeUrl, afterUrl, beforeLabel, afterLabel } = await loadComparisonImages();
  if (!beforeUrl || !afterUrl) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: !beforeUrl
          ? "No previous screenshot found to compare against. Capture a baseline screenshot first or pass before_path."
          : "Could not capture the After screenshot.",
      }),
    });
  } else {
    const diffItem: VisualDiffItem = {
      id: `vdiff_${call.id}`,
      kind: "visual_diff",
      title: targetApp ? `Visual Diff · ${targetApp}` : "Visual Diff · Before vs After",
      beforeLabel,
      afterLabel,
      beforeDataUrl: beforeUrl,
      afterDataUrl: afterUrl,
      capturedAt: new Date().toISOString(),
    };
    collectedToolItems.push(diffItem);
    send("visual_diff", diffItem);

    const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
    let diffAnalysis = "";
    const tryComparisonModels = async () => {
      for (const vModel of visionCandidates) {
        try {
          const { client: visionClient, upstreamModel: visionUpstreamModel } =
            getClientForModel(vModel);
          const vResp = await visionClient.chat.completions.create(
            {
              model: visionUpstreamModel,
              max_tokens: 900,
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: `Image 1 is BEFORE (${beforeLabel}). Image 2 is AFTER (${afterLabel}). ${question}`,
                    },
                    { type: "image_url", image_url: { url: beforeUrl } },
                    { type: "image_url", image_url: { url: afterUrl } },
                  ],
                },
              ],
            },
            { signal: request.signal }
          );
          const out = vResp.choices?.[0]?.message?.content?.trim() || "";
          if (out) {
            diffAnalysis = out;
            break;
          }
        } catch {
          // Try next vision model
        }
      }
    };
    await tryComparisonModels();

    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        displayedInteractiveVisualDiff: true,
        beforeLabel,
        afterLabel,
        analysis:
          diffAnalysis ||
          "Interactive Before/After visual diff slider and pixel-diff map displayed in chat.",
      }),
    });
  }
}
