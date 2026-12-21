import type OpenAI from "openai";
import { extractDocumentFromBuffer, saveAttachmentToLocalCache } from "@/lib/doc-extract";
import { extractVideoKeyframes, isVideoFileName } from "@/lib/visual-doc";
import { isReadmeInstallStubSkill } from "@/lib/skills-store";
import {
  formatInvokedSkillBlock,
  isInteractiveQuestionSkill,
} from "@/lib/skills/runtime-bridge";
import { listLocalEntries, readLocalFile } from "@/lib/local-fs";
import { QUEUED_PROMPT_INTERNAL_NOTE } from "@/lib/prompt-queue";

import type { ChatRequestPayload } from "@/lib/chat/request-schema";

function appendMentionedFolder(blocks: string[], rawRef: string, localCwd: string) {
  const result = listLocalEntries(rawRef, localCwd);
  if (result.error || result.entries.length === 0) return;
  const entries = result.entries.slice(0, 80).join("\n");
  blocks.push(`<mentioned_folder path="${rawRef}">\n${entries}\n</mentioned_folder>`);
}

interface PrepareUserContextInput {
  chatMessages: import("openai/resources/chat/completions/completions").ChatCompletionMessageParam[];
  message: string;
  directInvokedSkill: import("@/lib/skills-store").InstalledSkill | null;
  enabledSkills?: import("@/lib/skills-store").InstalledSkill[];
  canUseLocalFs: boolean;
  localCwd: string;
  fileMap: Map<string, string>;
  attachments: ChatRequestPayload["attachments"] extends infer T ? NonNullable<T> : never;
  tieredProjectDocs: { docs: import("@/lib/project-docs-index").IndexedProjectDoc[]; staticPrefixBlock: string; lazyDynamicBlock: string; loadedLazyKinds: import("@/lib/project-docs-index").ProjectDocKind[]; savedCharsEstimate: number; };
  relevantHabits: { promptBlock: string; activeCount: number; candidateCount: number; };
  dynamicSessionStateBlock: string;
  fromQueue: boolean;
}

export function prepareUserContext({
    chatMessages,
    message,
    directInvokedSkill,
    enabledSkills = [],
    canUseLocalFs,
    localCwd,
    fileMap,
    attachments,
    tieredProjectDocs,
    relevantHabits,
    dynamicSessionStateBlock,
    fromQueue,
   }: PrepareUserContextInput) {
  let isManualCompactTurn = false;
  let manualCompactRestPrompt = "";

  // Resolve `/review`, `/plan`, `/<skill-slug>`, `@file/@folder` mentions, and file/image attachments on the current user turn
  if (chatMessages.length > 1) {
    let effectiveUserText = message;
    const extraContextBlocks: string[] = [];

    const applySlashCommand = () => {
      // 1. Slash command & direct `/<skill>` invocation
      const slashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
      if (slashMatch) {
        const cmdName = slashMatch[1].toLowerCase();
        const restPrompt = (slashMatch[2] || "").trim();

        if (cmdName === "compact") {
          isManualCompactTurn = true;
          manualCompactRestPrompt = restPrompt;
          effectiveUserText =
            restPrompt ||
            "Context compacted cleanly. Acknowledge the compacted session state concisely and confirm the next step.";
        } else if (cmdName === "review") {
          effectiveUserText = restPrompt
            ? `Perform a thorough code review (${restPrompt}). Check git status / git diff in the active workspace, inspect modified files, and report bugs, edge cases, security issues, and concrete improvements.`
            : "Perform a thorough code review of recent changes in this workspace. Run git status and git diff (or inspect key project files), identify bugs, type/security issues, and suggest concrete fixes.";
        } else if (cmdName === "research") {
          effectiveUserText =
            restPrompt || "Run a comprehensive deep research report on the current topic.";
        } else if (cmdName === "control-device") {
          effectiveUserText =
            restPrompt ||
            "Computer Use session authorized via /control-device. Inspect active screen/cursor telemetry and report readiness or ask what Windows action to perform.";
        } else {
          const invokedSkill = directInvokedSkill;
          if (invokedSkill) {
            const isStubReadme = isReadmeInstallStubSkill(invokedSkill);
            const stubNotice = isStubReadme
              ? `[NOTE: The installed file for "/${invokedSkill.slug}" is a repository README/CLI install guide rather than an active design/workflow skill. Do NOT get stuck running \`npx ... install\` unless the user explicitly asked to install that CLI package — directly build the requested workspace files with high-craft non-generic UI and verify via \`preview_web\`.]\n\n`
              : "";
            const { block, delegatedSkills } = formatInvokedSkillBlock(
              invokedSkill,
              enabledSkills,
              { stubNotice }
            );
            extraContextBlocks.push(block);
            const isInteractive =
              isInteractiveQuestionSkill(invokedSkill) ||
              delegatedSkills.some((s) => isInteractiveQuestionSkill(s));
            effectiveUserText =
              restPrompt ||
              (isInteractive
                ? `User invoked "/${invokedSkill.slug}" without giving a specific topic or plan yet. Ask ONLY ONE short opening question via \`ask_user\` to clarify what they want to work on, then continue 1 focused question at a time.`
                : `Apply the "${invokedSkill.name}" skill instructions to help with this workspace.`);
          }
        }
      }
    };
    applySlashCommand();
    const appendWorkspaceMentions = () => {
      // 2. Auto-resolve `@file` and `@folder/` mentions (preceded by start-of-line or whitespace, ignoring emails)
      const mentionMatches = [
        ...message.matchAll(/(?:^|\s)@([a-zA-Z0-9_./\\-]+)(?=\s|$|[.,;:!?])/g),
      ];
      const seenMentions = new Set<string>();
      for (const m of mentionMatches) {
        if (seenMentions.size >= 6) break;
        const rawRef = m[1].trim().replace(/^[/\\]+/, "");
        if (!rawRef || seenMentions.has(rawRef.toLowerCase())) continue;
        seenMentions.add(rawRef.toLowerCase());

        if (canUseLocalFs) {
          if (rawRef.endsWith("/") || rawRef.endsWith("\\")) {
            appendMentionedFolder(extraContextBlocks, rawRef, localCwd);
          } else {
            const readRes = readLocalFile(rawRef, localCwd);
            if (!readRes.error && typeof readRes.content === "string") {
              extraContextBlocks.push(
                `<mentioned_file path="${rawRef}">\n${readRes.content.slice(0, 60_000)}\n</mentioned_file>`
              );
            } else {
              // Maybe user wrote `@src` without trailing slash for a folder
              appendMentionedFolder(extraContextBlocks, rawRef, localCwd);
            }
          }
        } else if (fileMap.has(rawRef)) {
          extraContextBlocks.push(
            `<mentioned_file path="${rawRef}">\n${(fileMap.get(rawRef) || "").slice(0, 60_000)}\n</mentioned_file>`
          );
        }
      }

      // 3. Attached files, videos & images
    };
    appendWorkspaceMentions();
    const collectAttachmentContext = () => {
      const isDirectPdfToPptxRequest = /\b(ppt|pptx|powerpoint|slide|presentasi)\b/i.test(message);
      const videoKeyframeDataUrls: string[] = [];
      const fileContextBlocks = attachments
        .filter((a) => a.kind === "file")
        .map((a) => {
          let extractedText = a.textContent;
          let savedPath = "";
          const extractAttachmentText = () => {
            if (a.dataUrl && a.dataUrl.includes(",")) {
              const extractCachedAttachment = (dataUrl: string) => {
                try {
                  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
                  const buf = Buffer.from(b64, "base64");
                  if (canUseLocalFs && buf.length > 0) {
                    savedPath = saveAttachmentToLocalCache(a.name, buf);
                  }
                  if (isVideoFileName(a.name, a.mimeType) && savedPath) {
                    const vRes = extractVideoKeyframes(savedPath, { maxFrames: 6 });
                    const extractVideoContext = () => {
                      if (vRes.ok && vRes.frames.length > 0) {
                        for (const fr of vRes.frames) {
                          videoKeyframeDataUrls.push(fr.dataUrl);
                        }
                        const tsList = vRes.frames
                          .map((f) => `#${f.index}@${f.timestampLabel}`)
                          .join(", ");
                        extractedText = `Video metadata: ${vRes.width ?? "?"}x${vRes.height ?? "?"}, duration ${vRes.durationSec ?? 0}s, ${vRes.fps ?? 0} fps. ${vRes.frames.length} chronological keyframes are attached visually below (${tsList}). Analyze motion progression, UI states, and content across frames.`;
                      }
                    };
                    extractVideoContext();
                  } else if (
                    !extractedText &&
                    isDirectPdfToPptxRequest &&
                    /\.pdf$/i.test(a.name) &&
                    savedPath
                  ) {
                    // Skip slow pre-stream OCR when user directly asks for PDF -> PPTX:
                    // `convert_pdf_to_editable_pptx` runs full-box OCR + inpainting once inside the stream.
                    extractedText = `(PDF saved locally at "${savedPath}" — call convert_pdf_to_editable_pptx directly to convert with original visuals preserved and 100% editable text boxes.)`;
                  } else if (!extractedText) {
                    const docText = extractDocumentFromBuffer(a.name, buf);
                    if (docText) {
                      extractedText =
                        docText.length > 120_000
                          ? docText.slice(0, 120_000) + "\n... (truncated)"
                          : docText;
                    }
                  }
                } catch {
                  // Keep metadata fallback
                }
              };
              extractCachedAttachment(a.dataUrl);
            }
          };
          extractAttachmentText();
          const pathAttr = savedPath ? ` saved_path="${savedPath}"` : "";
          return extractedText
            ? `<attached_file name="${a.name}" mime="${a.mimeType}"${pathAttr}>\n${extractedText}\n</attached_file>`
            : `<attached_file name="${a.name}" mime="${a.mimeType}" size="${a.size}"${pathAttr}>(binary file attached without extractable text)</attached_file>`;
        });

      const imageAttachments = attachments.filter(
        (a) =>
          a.kind === "image" &&
          typeof a.dataUrl === "string" &&
          a.dataUrl.startsWith("data:image/")
      );
      const allVisualDataUrls = [
        ...imageAttachments.map((img) => img.dataUrl!),
        ...videoKeyframeDataUrls,
      ];
      return { fileContextBlocks, allVisualDataUrls };
    };
    const { fileContextBlocks, allVisualDataUrls } = collectAttachmentContext();
    // Dynamic per-turn context (lazy DESIGN/ARCHITECTURE sections, scope-filtered global HABITS,
    // and rolling SESSION.md) placed right before the current user turn to keep the static prefix KV-cache hot.
    const dynamicContextParts = [
      tieredProjectDocs.lazyDynamicBlock.trim(),
      relevantHabits.promptBlock.trim(),
      dynamicSessionStateBlock.trim(),
    ].filter(Boolean);
    if (dynamicContextParts.length > 0) {
      const insertAt = Math.max(0, chatMessages.length - 1);
      chatMessages.splice(insertAt, 0, {
        role: "system",
        content: dynamicContextParts.join("\n\n"),
      });
    }

    if (fromQueue) {
      const insertAt = Math.max(0, chatMessages.length - 1);
      chatMessages.splice(insertAt, 0, {
        role: "system",
        content: `<queued_prompt_context>\n${QUEUED_PROMPT_INTERNAL_NOTE}\n</queued_prompt_context>`,
      });
    }

    if (
      attachments.length > 0 ||
      extraContextBlocks.length > 0 ||
      effectiveUserText !== message
    ) {
      const baseText = [
        effectiveUserText ||
          (allVisualDataUrls.length > 0
            ? "Describe and analyze the attached image(s)/video keyframes in detail."
            : "Read and analyze the attached file(s)."),
        ...extraContextBlocks,
        ...fileContextBlocks,
      ].join("\n\n");

      const lastIdx = chatMessages.length - 1;
      if (chatMessages[lastIdx]?.role === "user") {
        if (allVisualDataUrls.length > 0) {
          const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
            { type: "text", text: baseText },
            ...allVisualDataUrls.slice(0, 10).map((url) => ({
              type: "image_url" as const,
              image_url: { url },
            })),
          ];
          chatMessages[lastIdx] = { role: "user", content: parts };
        } else {
          chatMessages[lastIdx] = { role: "user", content: baseText };
        }
      }
    }
  }

  return { isManualCompactTurn, manualCompactRestPrompt };
}
