import { resolveVisionModelChain } from "@/lib/models";
import { getClientForModel } from "@/lib/llm";
import { captureDesktopSnapshot } from "@/lib/screen-monitor";
import { captureWindowViaWorker } from "@/lib/app-automation";
import type { ImagePreviewItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleCaptureScreenshot(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    send,
    controlDeviceAuthorized,
    isActiveDesktopContext,
    chatMessages,
    call,
    collectedToolItems,
    turnDirectVisionImages,
    effectivePreset,
    liveIds,
    request,
    toolTurn,
   } = context;
  const targetApp =
    typeof args.app === "string" && args.app.trim() ? args.app.trim() : undefined;
  const question =
    String(args.question ?? "").trim() ||
    "Describe everything currently visible in this screenshot, including active app, text, errors, code, and UI layout.";
  send("tool_call", {
    name: "capture_screenshot",
    path: targetApp ? `Window: ${targetApp}` : "Desktop Screen",
  });
  const snap =
    controlDeviceAuthorized || process.platform === "win32"
      ? await captureWindowViaWorker({
          targetApp,
          annotateGrid: isActiveDesktopContext,
        })
      : await captureDesktopSnapshot({
          includeScreenshot: true,
          recordInHistory: true,
          targetApp,
          annotateGrid: isActiveDesktopContext,
        });
  if (!snap.screenshotDataUrl) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        activeApp: snap.activeApp,
        activeTitle: snap.activeTitle,
        openWindows: snap.openWindows,
        error:
          snap.error ||
          "Could not capture visual screenshot (screen may be locked).",
      }),
    });
  } else {
    // Immediately display & persist the clean screenshot photo directly inside chat
    const publishScreenshot = async (screenshotDataUrl: string) => {
      const previewItem: ImagePreviewItem = {
        id: `shot_${call.id}`,
        kind: "image_preview",
        title:
          snap.capturedTarget === "window"
            ? `${snap.activeApp} window`
            : "Desktop screenshot",
        subtitle: snap.activeTitle || undefined,
        dataUrl: screenshotDataUrl,
        width: snap.width,
        height: snap.height,
        capturedAt: snap.capturedAt,
      };
      collectedToolItems.push(previewItem);
      send("image_preview", previewItem);

      const analyzeScreenshot = async () => {
        const visionImageUrl = snap.annotatedDataUrl || screenshotDataUrl;
        const visionPrompt = isActiveDesktopContext
          ? `${question}\n\n[BITTER COORDINATE GRID]\nReply ONLY in 4-8 crisp bullet lines (<=120 words): 1 line for current app/screen state, then exact clickable targets as '- <Label>: x_pct=<0-100>, y_pct=<0-100>' using the red dashed X (0-100 top) and cyan dashed Y (0-100 left) grid. Do NOT output raw pixel numbers and write NO essays.`
          : question;

        // Fast path: Antigravity ACP models have native multimodal vision — attach screenshot
        // directly into the next turn instead of burning 4-12s on a separate Vision LLM sub-call!
        const isDirectAntigravityVision = Boolean(
          (toolTurn.modelUsed || "").startsWith("antigravity::") && visionImageUrl
        );

        let visualAnalysis = "";
        let visionErr = "";
        if (isDirectAntigravityVision && visionImageUrl) {
          turnDirectVisionImages.push({
            label: snap.capturedTarget || snap.activeApp || "desktop",
            dataUrl: visionImageUrl,
          });
          visualAnalysis =
            "Screenshot image with 0-100% red X / cyan Y coordinate grid is attached directly to this turn. Inspect it directly and proceed immediately.";
        } else {
          const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
          const tryScreenshotVisionModels = async (imageUrl: string) => {
            for (const vModel of visionCandidates) {
              try {
                const { client: visionClient, upstreamModel: visionUpstreamModel } =
                  getClientForModel(vModel);
                const vResp = await visionClient.chat.completions.create(
                  {
                    model: visionUpstreamModel,
                    max_tokens: isActiveDesktopContext ? 280 : 900,
                    messages: [
                      {
                        role: "user",
                        content: [
                          { type: "text", text: visionPrompt },
                          {
                            type: "image_url",
                            image_url: { url: imageUrl },
                          },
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
          await tryScreenshotVisionModels(visionImageUrl);
        }
        return { visualAnalysis, visionErr };
      };
      const { visualAnalysis, visionErr } = await analyzeScreenshot();
      const downscaled =
        Boolean(snap.originalWidth && snap.width && snap.originalWidth !== snap.width) ||
        Boolean(snap.originalHeight && snap.height && snap.originalHeight !== snap.height);
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          displayedInChat: true,
          capturedTarget: snap.capturedTarget,
          capturedAt: snap.capturedAt,
          activeApp: snap.activeApp,
          activeTitle: snap.activeTitle,
          dimensions:
            snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
          screenshotImageSize:
            snap.width && snap.height ? `${snap.width}x${snap.height}` : undefined,
          ...(snap.originalWidth && snap.originalHeight
            ? { realWindowSize: `${snap.originalWidth}x${snap.originalHeight}` }
            : {}),
          ...(downscaled
            ? {
                coordinateWarning: `IMPORTANT: This screenshot was downscaled from ${snap.originalWidth}x${snap.originalHeight} to ${snap.width}x${snap.height}. ALWAYS use x_pct (0-100) and y_pct (0-100) in control_app(action='mouse_click' | 'mouse_move' | 'mouse_drag') — NEVER pass raw x/y pixels from the resized image!`,
              }
            : {}),
          openWindows: snap.openWindows.slice(0, 8),
          ...(visualAnalysis
            ? { analysis: visualAnalysis }
            : { error: visionErr || "No vision model available" }),
        }),
      });
    };
    await publishScreenshot(snap.screenshotDataUrl);
  }
}
