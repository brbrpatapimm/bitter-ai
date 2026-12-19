import { convertPdfToVisualEditablePptx } from "@/lib/visual-doc";
import { resolveLocalPath } from "@/lib/local-fs";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleConvertPdfToEditablePptx(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    toolsUsed,
    send,
    toolTurn,
   } = context;
  const rawInput = String(args.input_pdf ?? "").trim();
  const rawOutput = String(args.output_pptx ?? "").trim();
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Local desktop mode is required to convert local PDF files to PPTX.",
      }),
    });
  } else {
    const resolvedIn = resolveLocalPath(rawInput, toolTurn.currentLocalCwd);
    const resolvedOut = resolveLocalPath(
      rawOutput.endsWith(".pptx") ? rawOutput : `${rawOutput}.pptx`,
      toolTurn.currentLocalCwd
    );
    const maxPages =
      typeof args.max_pages === "number" ? args.max_pages : 30;
    const cleanWatermark =
      typeof args.clean_watermark === "boolean" ? args.clean_watermark : true;
    const convRes = convertPdfToVisualEditablePptx(resolvedIn, resolvedOut, {
      maxPages,
      cleanCornerWatermark: cleanWatermark,
    });
    toolsUsed.push("convert_pdf_to_editable_pptx");
    send("tool_call", {
      name: "convert_pdf_to_editable_pptx",
      path: convRes.outputPptx || resolvedOut,
      count: convRes.slidesCount,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(convRes),
    });
  }
}
