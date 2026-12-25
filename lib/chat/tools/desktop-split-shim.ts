import {
  validateSplitDesktopToolArgs,
  type SplitDesktopToolName,
} from "@/lib/chat/definitions/desktop-control-split";
import { handleControlApp } from "./control-app-tool";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

function makeSplitDesktopHandler(toolName: SplitDesktopToolName) {
  return async (context: ToolExecutionContext): Promise<ToolExecutionResult> => {
    const checked = validateSplitDesktopToolArgs(toolName, context.args);
    if (!checked.ok) {
      context.chatMessages.push({
        role: "tool",
        tool_call_id: context.call.id,
        content: JSON.stringify({
          ok: false,
          error: checked.error,
          fieldHints: checked.fieldHints,
          suggestedRecovery: `Fix these field(s) and retry ${toolName}: ${checked.fieldHints.join(", ")}`,
        }),
      });
      return;
    }
    return handleControlApp({ ...context, args: checked.legacyArgs });
  };
}

export const handleControlBrowser = makeSplitDesktopHandler("control_browser");
export const handleControlWindow = makeSplitDesktopHandler("control_window");
export const handleControlInput = makeSplitDesktopHandler("control_input");
export const handleControlMedia = makeSplitDesktopHandler("control_media");
