import { isOneOf, readOptionalNumber } from "@/lib/chat/tools/arguments";
import { resolveVisionModelChain } from "@/lib/models";
import { getClientForModel } from "@/lib/llm";
import { previewWebPage } from "@/lib/web-preview";
import type { ImagePreviewItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handlePreviewWeb(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    toolsUsed,
    send,
    collectedToolItems,
    turnDirectVisionImages,
    effectivePreset,
    liveIds,
    request,
    cleanPreviewCounts,
    toolTurn,
   } = context;
  const rawTarget = String(args.target ?? "").trim();
  const fullPage = Boolean(args.full_page);
  const desktopOnly = Boolean(args.desktop_only);
  const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 650;
  const parsePreviewInteractions = () => {
    let rawInteractions: unknown[] = Array.isArray(args.interactions) ? args.interactions : [];
    if (rawInteractions.length === 0 && typeof args.interactions === "string") {
      try {
        const parsedInt = JSON.parse(args.interactions);
        if (Array.isArray(parsedInt)) rawInteractions = parsedInt;
      } catch {
        // Ignore malformed JSON string
      }
    }
    const interactions = rawInteractions
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
      .map((it) => {
        const rawAct = String(it.action ?? it.type ?? it.kind ?? "wait")
          .trim()
          .toLowerCase();
        const normalizedAct:
          | "click"
          | "press"
          | "type"
          | "wait"
          | "assert_text"
          | "assert_selector"
          | "assert_absent" =
          isOneOf(rawAct, ["click", "press", "type", "wait", "assert_text", "assert_selector", "assert_absent"])
            ? rawAct
            : "wait";
        const rawWait =
          typeof it.wait_ms === "number"
            ? it.wait_ms
            : typeof it.waitMs === "number"
              ? it.waitMs
              : typeof it.ms === "number"
                ? it.ms
                : readOptionalNumber(it.duration);
        return {
          action: normalizedAct,
          ...(typeof it.selector === "string" ? { selector: it.selector } : {}),
          ...(typeof it.key === "string" ? { key: it.key } : {}),
          ...(typeof it.text === "string"
            ? { text: it.text }
            : typeof it.value === "string"
              ? { text: it.value }
              : {}),
          ...(typeof rawWait === "number" ? { waitMs: rawWait } : {}),
        };
      });
    return { interactions };
  };
  const { interactions } = parsePreviewInteractions();
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Local desktop mode is required to render headless browser previews.",
      }),
    });
  } else {
    const viewports = desktopOnly
      ? [{ name: "desktop", width: 1440, height: 900, mobile: false }]
      : [
          { name: "desktop", width: 1440, height: 900, mobile: false },
          { name: "mobile", width: 390, height: 844, mobile: true },
        ];
    const previewRes = await previewWebPage({
      target: rawTarget,
      cwd: toolTurn.currentLocalCwd,
      viewports,
      fullPage,
      waitMs,
      ...(interactions.length > 0 ? { interactions } : {}),
    });
    toolsUsed.push("preview_web");
    send("tool_call", {
      name: "preview_web",
      path: previewRes.targetUrl,
      count: previewRes.viewports.length,
    });
    if (!previewRes.ok) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          targetUrl: previewRes.targetUrl,
          error: previewRes.error || "Preview failed",
        }),
      });
    } else {
      const publishPreview = async () => {
        const isDirectAntigravityVision = (toolTurn.modelUsed || "").startsWith("antigravity::");
        for (const vp of previewRes.viewports) {
          const previewItem: ImagePreviewItem = {
            id: `web_${call.id}_${vp.name}`,
            kind: "image_preview",
            title: `${vp.name} (${vp.width}x${vp.height})`,
            subtitle: vp.screenshotPath,
            dataUrl: vp.dataUrl,
            width: vp.width,
            height: vp.height,
          };
          collectedToolItems.push(previewItem);
          send("image_preview", previewItem);
          if (isDirectAntigravityVision && vp.dataUrl) {
            turnDirectVisionImages.push({
              label: `web_preview_${vp.name}_${vp.width}x${vp.height}`,
              dataUrl: vp.dataUrl,
            });
          }
        }

        let visualCritique = "";
        if (isDirectAntigravityVision) {
          visualCritique =
            "Rendered desktop/mobile screenshots are attached directly to this turn. Inspect visual hierarchy, alignment, contrast, and typography directly, then apply fixes via batch edit_file(path, edits=[...]) if any issues remain.";
        } else if (previewRes.viewports.length > 0) {
          const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
          const tryPreviewVisionModels = async () => {
            for (const vModel of visionCandidates) {
              try {
                const { client: visionClient, upstreamModel: visionUpstreamModel } =
                  getClientForModel(vModel);
                const vResp = await visionClient.chat.completions.create(
                  {
                    model: visionUpstreamModel,
                    max_tokens: 700,
                    messages: [
                      {
                        role: "user",
                        content: [
                          {
                            type: "text",
                            text: "Critique these rendered desktop/mobile screenshots concisely: call out any visual defects (clipped text, overflow, weak contrast, empty wireframe boxes, poor hierarchy, awkward spacing) with exact actionable CSS fixes.",
                          },
                          ...previewRes.viewports.map((vp) => ({
                            type: "image_url" as const,
                            image_url: { url: vp.dataUrl },
                          })),
                        ],
                      },
                    ],
                  },
                  { signal: request.signal }
                );
                const txt = vResp.choices?.[0]?.message?.content?.trim() || "";
                if (txt) {
                  visualCritique = txt;
                  break;
                }
              } catch {
                // Try next vision candidate
              }
            }
          };
          await tryPreviewVisionModels();
        }

        const previewIsClean =
          previewRes.consoleErrors.length === 0 &&
          previewRes.pageErrors.length === 0 &&
          previewRes.viewports.every((vp) => vp.horizontalOverflowPx === 0 && vp.brokenImgCount === 0) &&
          (!previewRes.interactionAudit || previewRes.interactionAudit.anyStateChanged);
        const prevCleanCount = previewIsClean
          ? (cleanPreviewCounts.get(previewRes.targetUrl) ?? 0) + 1
          : 0;
        cleanPreviewCounts.set(previewRes.targetUrl, prevCleanCount);
        const repeatPreviewNudge =
          prevCleanCount >= 2
            ? `Verification already passed cleanly ${prevCleanCount} times on ${previewRes.targetUrl} with 0 errors and 0 overflow. Stop calling preview_web again and present your concise final summary now.`
            : undefined;

        chatMessages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: true,
            targetUrl: previewRes.targetUrl,
            browserUsed: previewRes.browserUsed,
            elapsedMs: previewRes.elapsedMs,
            summary: previewRes.summary,
            consoleErrors: previewRes.consoleErrors,
            pageErrors: previewRes.pageErrors,
            viewports: previewRes.viewports.map((vp) => ({
              name: vp.name,
              size: `${vp.width}x${vp.height}`,
              screenshotPath: vp.screenshotPath,
              scrollWidth: vp.scrollWidth,
              clientWidth: vp.clientWidth,
              scrollHeight: vp.scrollHeight,
              horizontalOverflowPx: vp.horizontalOverflowPx,
              overflowingElements: vp.overflowingElements,
              imgCount: vp.imgCount,
              brokenImgCount: vp.brokenImgCount,
              svgCount: vp.svgCount,
              fontsLoaded: vp.fontsLoaded,
              h1Text: vp.h1Text,
            })),
            ...(previewRes.interactionAudit
              ? { interactionAudit: previewRes.interactionAudit }
              : {}),
            ...(repeatPreviewNudge ? { nextStepHint: repeatPreviewNudge } : {}),
            ...(visualCritique ? { visualCritique } : {}),
          }),
        });
      };
      await publishPreview();
    }
  }
}
