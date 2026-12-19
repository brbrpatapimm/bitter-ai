import { randomUUID } from "crypto";
import { parseLenientJson } from "@/lib/stream-guard";
import type { UiReferenceOption, UiReferenceShowcaseItem, UserQuestionItem, UserQuestionSpec } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleAskUser(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    collectedToolItems,
    call,
    send,
    chatMessages,
    toolStep,
   } = context;
  const rawQs = Array.isArray(args.questions) ? args.questions : [];
  const normalizedQs: UserQuestionSpec[] = rawQs
    .slice(0, 4)
    .map((q) => {
      const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
      const question = String(rec.question ?? "").trim();
      const options = Array.isArray(rec.options)
        ? rec.options
            .map((o) => String(o ?? "").trim())
            .filter((o) => o.length > 0 && !/^other\b/i.test(o))
            .slice(0, 6)
        : [];
      const isMultiSelect = Boolean(rec.is_multi_select ?? rec.isMultiSelect);
      return { question, options, isMultiSelect };
    })
    .filter((q) => q.question.length > 0 && q.options.length >= 2);

  if (normalizedQs.length > 0) {
    const existingIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
    const qItem: UserQuestionItem = {
      id: `ask_${call.id}`,
      kind: "ask_user",
      questions: normalizedQs,
      status: "pending",
    };
    if (existingIdx >= 0) collectedToolItems[existingIdx] = qItem;
    else collectedToolItems.push(qItem);
    send("tool_call", {
      name: "ask_user",
      path: normalizedQs[0].question.slice(0, 52),
    });
    send("ask_user", qItem);
    toolStep.emittedInteractiveAskUser = true;
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: true,
        displayedInteractiveQuestionDock: true,
        instruction:
          "Interactive clickable question dock is now shown above the user's chat input. Give at most 1 short sentence if helpful, then stop and wait for the user to click an option.",
      }),
    });
  } else {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Provide 1-4 questions each with at least 2 options.",
      }),
    });
  }
}

export function handlePresentUiReferences(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    collectedToolItems,
    toolsUsed,
    send,
    chatMessages,
    call,
   } = context;
  let rawOpts: unknown = args.options;
  if (typeof rawOpts === "string") {
    const cleanedOpts = rawOpts
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/i, "");
    const parsed = parseLenientJson(cleanedOpts);
    rawOpts = parsed.ok ? parsed.value : [];
  }
  const optArr = Array.isArray(rawOpts) ? rawOpts : [];
  const normalizedOptions: UiReferenceOption[] = optArr
    .slice(0, 8)
    .map((item, idx) => {
      const rec = (item && typeof item === "object" ? item : {}) as Record<
        string,
        unknown
      >;
      const optTitle = String(rec.title ?? "").trim() || `Option ${idx + 1}`;
      const optSub =
        typeof rec.subtitle === "string" && rec.subtitle.trim()
          ? rec.subtitle.trim().slice(0, 140)
          : undefined;
      const optBadge =
        typeof rec.badge === "string" && rec.badge.trim()
          ? rec.badge.trim().slice(0, 32)
          : undefined;
      const rawHtml = String(rec.html ?? "").trim().slice(0, 48_000);
      return {
        id: `uiref_opt_${idx + 1}`,
        title: optTitle.slice(0, 80),
        ...(optSub ? { subtitle: optSub } : {}),
        ...(optBadge ? { badge: optBadge } : {}),
        html: rawHtml,
      };
    })
    .filter((o) => o.html.length >= 16);

  const showcaseTitle =
    String(args.title ?? "").trim().slice(0, 80) || "UI References";
  const showcaseSummary =
    typeof args.summary === "string" && args.summary.trim()
      ? args.summary.trim().slice(0, 200)
      : undefined;

  if (normalizedOptions.length > 0) {
    const uiItem: UiReferenceShowcaseItem = {
      id: `uiref_${randomUUID().slice(0, 8)}`,
      kind: "ui_references",
      title: showcaseTitle,
      ...(showcaseSummary ? { summary: showcaseSummary } : {}),
      options: normalizedOptions,
    };
    collectedToolItems.push(uiItem);
    toolsUsed.push("present_ui_references");
    send("tool_call", {
      name: "present_ui_references",
      path: showcaseTitle,
      count: normalizedOptions.length,
    });
    send("ui_references", uiItem);
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: true,
        id: uiItem.id,
        title: showcaseTitle,
        optionsCount: normalizedOptions.length,
        instruction:
          "Interactive live UI references are now displayed in Bitter AI's Preview Studio card. Reply concisely (2-4 lines max) listing the options and inviting the user to click Open Preview and pick their favorite.",
      }),
    });
  } else {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error:
          "Provide 2-6 options each containing a title and complete self-contained HTML+CSS string in `html`.",
      }),
    });
  }
}
