import { readOptionalString, isOneOf } from "@/lib/chat/tools/arguments";
import fs from "node:fs";
import path from "node:path";
import { resolveVisionModelChain } from "@/lib/models";
import { getClientForModel } from "@/lib/llm";
import { generateVisualAsset } from "@/lib/web-preview";
import { readLocalImageAsDataUrl } from "@/lib/local-fs";
import type { ImagePreviewItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleInspectImage(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    send,
    collectedToolItems,
    effectivePreset,
    liveIds,
    request,
    toolTurn,
   } = context;
  const rawPath = String(args.path ?? "").trim();
  const question =
    String(args.question ?? "").trim() ||
    "Describe everything visible in this image in detail, including any text, logos, colors, layout, or errors.";
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        error: "Local filesystem mode is required to read local image files.",
      }),
    });
  } else {
    const imgRes = readLocalImageAsDataUrl(rawPath, toolTurn.currentLocalCwd);
    send("tool_call", {
      name: "inspect_image",
      path: imgRes.resolvedPath,
    });
    if (imgRes.error || !imgRes.dataUrl) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          path: imgRes.resolvedPath,
          error: imgRes.error || "Failed to load image",
        }),
      });
    } else {
      // Also display the local image directly inside the chat UI when reasonable size
      if (imgRes.dataUrl.length <= 2_500_000) {
        const previewItem: ImagePreviewItem = {
          id: `img_${call.id}`,
          kind: "image_preview",
          title: imgRes.resolvedPath.split(/[\\/]/).pop() || rawPath,
          subtitle: imgRes.resolvedPath,
          dataUrl: imgRes.dataUrl,
        };
        collectedToolItems.push(previewItem);
        send("image_preview", previewItem);
      }
      // Analyze the local image with the verified Vision model chain
      const visionCandidates = resolveVisionModelChain(effectivePreset, liveIds);
      let visualAnalysis = "";
      let visionErr = "";
      const tryImageVisionModels = async (imageUrl: string) => {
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
                      { type: "text", text: question },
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
      await tryImageVisionModels(imgRes.dataUrl);
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(
          visualAnalysis
            ? {
                path: imgRes.resolvedPath,
                mimeType: imgRes.mimeType,
                size: imgRes.size,
                analysis: visualAnalysis,
              }
            : {
                path: imgRes.resolvedPath,
                error: visionErr || "No vision model available to analyze image",
              }
        ),
      });
    }
  }
}

export async function handleGenerateImage(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    preExecutedGenerateImage,
    toolsUsed,
    send,
    collectedToolItems,
    toolTurn,
   } = context;
  const prompt = String(args.prompt ?? "").trim();
  const savePath = readOptionalString(args.save_path);
  const aspectRatio =
    isOneOf(args.aspect_ratio, ["16:9", "4:3", "1:1", "3:4", "9:16"])
      ? args.aspect_ratio
      : "16:9";
  const style =
    isOneOf(args.style, ["editorial", "monochrome", "minimal", "photorealistic", "illustration"])
      ? args.style
      : undefined;
  const embedDataUrl = Boolean(args.embed_data_url);
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Local desktop mode is required to generate and save visual assets.",
      }),
    });
  } else {
    const imgOut =
      preExecutedGenerateImage.get(call.id) ??
      (await generateVisualAsset({
        prompt,
        cwd: toolTurn.currentLocalCwd,
        savePath,
        aspectRatio,
        style,
        embedDataUrl,
      }));
    toolsUsed.push("generate_image");
    send("tool_call", {
      name: "generate_image",
      path: imgOut.savedPath || savePath || prompt.slice(0, 60),
    });
    if (imgOut.ok && imgOut.savedPath) {
      try {
        const previewDataUrl =
          imgOut.dataUrl ||
          `data:${imgOut.mimeType || "image/jpeg"};base64,${fs.readFileSync(imgOut.savedPath).toString("base64")}`;
        if (previewDataUrl.length < 1_400_000) {
          const previewItem: ImagePreviewItem = {
            id: `gen_${call.id}`,
            kind: "image_preview",
            title: imgOut.relativePath || path.basename(imgOut.savedPath),
            subtitle: `${imgOut.provider}${imgOut.attribution ? ` · ${imgOut.attribution}` : ""}`,
            dataUrl: previewDataUrl,
          };
          collectedToolItems.push(previewItem);
          send("image_preview", previewItem);
        }
      } catch {
        // Skip preview emit on huge image
      }
    }
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(imgOut),
    });
  }
}
