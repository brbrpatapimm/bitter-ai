import {  looksLikePrematureManualTutorial } from "@/lib/mouse-control";
import { evaluateNoToolHallucinationGuard } from "@/lib/chat/turn-state";
import { looksLikePassiveDeferral, looksLikeUnfulfilledActionAnnouncement } from "@/lib/stream-guard";
import { verifyResponseFilePaths } from "@/lib/bitter-guards";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface EvaluateStepGuardsInput {
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  isPlanMode: PreparedChatTurn["isPlanMode"];
  isExplicitDesktopFastTurn: PreparedChatTurn["isExplicitDesktopFastTurn"];
  message: PreparedChatTurn["message"];
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  chatMessages: PreparedChatTurn["chatMessages"];
  isActiveDesktopContext: PreparedChatTurn["isActiveDesktopContext"];
  isFinalWrapUpStep: boolean;
  computerUseGuard: import("@/lib/mouse-control").ComputerUseActionGuard;
  assistantTextBeforeStep: string;
  step: number;
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  toolsUsed: string[];
}

export function evaluateStepGuards({
    calls,
    turnProgress,
    isPlanMode,
    isExplicitDesktopFastTurn,
    message,
    stepProgress,
    traceRecorder,
    toolTurn,
    send,
    chatMessages,
    isActiveDesktopContext,
    isFinalWrapUpStep,
    computerUseGuard,
    assistantTextBeforeStep,
    step,
    canUseLocalFs,
    toolsUsed,
   }: EvaluateStepGuardsInput) {
  const noToolGuard = evaluateNoToolHallucinationGuard({
    callsCount: calls.length,
    hadActionToolCall: turnProgress.hadActionToolCall,
    alreadyTriggered: turnProgress.noToolGuardTriggered,
    isPlanMode,
    isDesktopControlTurn: isExplicitDesktopFastTurn,
    userMessage: message,
    stepText: stepProgress.stepText,
  });
  const applyCompletionGuards = () => {
    const enforceToolUse = () => {
      if (noToolGuard.trigger) {
        const trimmedStep = stepProgress.stepText.trim();
        turnProgress.noToolGuardTriggered = true;
        traceRecorder.recordGuard(`no_tool_hallucination:${noToolGuard.reason || "triggered"}`);
        toolTurn.assistantText = "";
        send("replace_text", { text: "" });
        chatMessages.push({
          role: "assistant",
          content: trimmedStep,
        });
        chatMessages.push({
          role: "system",
          content:
            "<no_tool_hallucination_guard>\nYou did NOT invoke any real tool in this turn yet, so you MUST NOT claim the action was completed or repeat old conversation status. Invoke the appropriate tool (e.g. control_app, inspect_app_ui, scrape_url, edit_file) NOW with verified parameters.\n</no_tool_hallucination_guard>",
        });
        return { action: "returnValue" as const, value: { action: "returnValue" as const, value: "continue" as const } };
      }
    };
    const enforceToolUseResult = enforceToolUse();
    if (enforceToolUseResult !== undefined) return enforceToolUseResult;

    const retryDesktopTutorial = () => {
      if (
        calls.length === 0 &&
        isActiveDesktopContext &&
        !isFinalWrapUpStep &&
        !turnProgress.computerUseTutorialNudged &&
        !toolTurn.hadMouseOrTypeAction &&
        !computerUseGuard.isHalted().halted &&
        looksLikePrematureManualTutorial(stepProgress.stepText)
      ) {
        turnProgress.computerUseTutorialNudged = true;
        toolTurn.assistantText = assistantTextBeforeStep;
        send("replace_text", { text: toolTurn.assistantText });
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText.trim(),
        });
        chatMessages.push({
          role: "system",
          content:
            "EXECUTION REQUIRED: Do NOT give manual instructions to the user. You already have /control-device authorization — immediately invoke control_app(action='mouse_sequence' | 'mouse_click' | 'type_text') using the x_pct/y_pct coordinates you found, then verify and reply in the user's language.",
        });
        return { action: "returnValue" as const, value: { action: "returnValue" as const, value: "continue" as const } };
      }
    };
    const retryDesktopTutorialResult = retryDesktopTutorial();
    if (retryDesktopTutorialResult !== undefined) return retryDesktopTutorialResult;

    const retryPassiveDeferral = () => {
      if (
        calls.length === 0 &&
        !isPlanMode &&
        !isFinalWrapUpStep &&
        !turnProgress.passiveDeferralNudged &&
        step < 8 &&
        looksLikePassiveDeferral(stepProgress.stepText, message)
      ) {
        turnProgress.passiveDeferralNudged = true;
        toolTurn.assistantText = assistantTextBeforeStep;
        send("replace_text", { text: toolTurn.assistantText });
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText.trim(),
        });
        chatMessages.push({
          role: "system",
          content:
            "<proactive_follow_through>\nDo NOT stop early to offer 'Jika Anda mau, saya bisa mencari artikel aslinya...', list unopened domains under 'Domain yang perlu dicek' / 'Domains to check', or say 'saya belum membuka artikelnya'. The user ALREADY asked for this result/link in this turn. Immediately call `web_search` (e.g. `site:<domain> \"exact name\"` for each listed domain) or `scrape_url` right now to fetch the real direct article URLs and verify their contents, then present the final answer with clickable `[domain](https://...)` links.\n</proactive_follow_through>",
        });
        return { action: "returnValue" as const, value: { action: "returnValue" as const, value: "continue" as const } };
      }
    };
    const retryPassiveDeferralResult = retryPassiveDeferral();
    if (retryPassiveDeferralResult !== undefined) return retryPassiveDeferralResult;

    const retryUnfulfilledAction = () => {
      if (
        calls.length === 0 &&
        !isFinalWrapUpStep &&
        turnProgress.acpNativeToolRecoveries < 2 &&
        stepProgress.stepAcpNativeToolRejected
      ) {
        turnProgress.acpNativeToolRecoveries += 1;
        toolTurn.assistantText = assistantTextBeforeStep;
        send("replace_text", { text: toolTurn.assistantText });
        chatMessages.push({
          role: "system",
          content:
            "<acp_native_tool_recovery>\nCRITICAL: Your previous attempt streamed an intro sentence and then tried to call a native Antigravity/host tool, which was REJECTED in Bitter AI headless bridge mode and cancelled your turn!\nNEVER invoke native host tools and NEVER write an intro sentence before a tool call. Output ONLY raw Bitter AI XML starting immediately at character 1:\n<tool_call><function=TOOL_NAME><parameter=PARAM_NAME>VALUE</parameter></function></tool_call>\nFor example, to create a file, start immediately with `<tool_call><function=write_file><parameter=path>index.html</parameter><parameter=content>...</parameter></function></tool_call>` right now.\n</acp_native_tool_recovery>",
        });
        return { action: "returnValue" as const, value: { action: "returnValue" as const, value: "continue" as const } };
      }
    };
    const retryUnfulfilledActionResult = retryUnfulfilledAction();
    if (retryUnfulfilledActionResult !== undefined) return retryUnfulfilledActionResult;

    const verifyMentionedFiles = () => {
      if (
        calls.length === 0 &&
        canUseLocalFs &&
        !isPlanMode &&
        !isFinalWrapUpStep &&
        !turnProgress.unfulfilledAnnouncementNudged &&
        toolsUsed.length === 0 &&
        step < 4 &&
        looksLikeUnfulfilledActionAnnouncement(stepProgress.stepText, message)
      ) {
        turnProgress.unfulfilledAnnouncementNudged = true;
        toolTurn.assistantText = assistantTextBeforeStep;
        send("replace_text", { text: toolTurn.assistantText });
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText.trim(),
        });
        const isCliXmlBridgeModel =
          /^(?:antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(toolTurn.modelUsed || "");
        chatMessages.push({
          role: "system",
          content: isCliXmlBridgeModel
            ? "<proactive_follow_through>\nYou announced what you are about to create/do without emitting any Bitter AI XML `<tool_call>` block. Do NOT stop with narration alone and NEVER call native host tools — start your next output IMMEDIATELY at character 1 with `<tool_call><function=write_file><parameter=path>...</parameter><parameter=content>...</parameter></function></tool_call>` (or `generate_image`/`edit_file`/`preview_web`) to actually build and verify the files on disk in this SAME turn.\n</proactive_follow_through>"
            : "<proactive_follow_through>\nYou announced what you are about to create/do without executing any tool calls (`write_file`, `edit_file`, `generate_image`, `run_command`). Do NOT stop with narration alone — immediately invoke the required declared tools right now to actually write the files to disk and verify them via `preview_web` / `run_verification` in this SAME turn.\n</proactive_follow_through>",
        });
        return { action: "returnValue" as const, value: { action: "returnValue" as const, value: "continue" as const } };
      }
    };
    const verifyMentionedFilesResult = verifyMentionedFiles();
    if (verifyMentionedFilesResult !== undefined) return verifyMentionedFilesResult;

    // Empty-response zero-tool recovery: if the model returned an empty response with 0 tool calls
    // before producing any answer (common transient ACP/gateway hiccup), reset the ACP session and retry once.
    if (
      calls.length === 0 &&
      !isFinalWrapUpStep &&
      !stepProgress.stepText.trim() &&
      !toolTurn.assistantText.trim() &&
      turnProgress.emptyResponseRetries < 2
    ) {
      turnProgress.emptyResponseRetries += 1;
      turnProgress.forceFreshAcpSessionNextStep = true;
      traceRecorder.recordGuard(`empty_response_retry:${turnProgress.emptyResponseRetries}`);
      chatMessages.push({
        role: "system",
        content:
          "<empty_response_recovery>\nYour previous step produced empty output with no tool calls. Execute the user's request directly now — call the appropriate tools (e.g., write_file, edit_file, read_file, run_command) or provide the requested answer.\n</empty_response_recovery>",
      });
      return "continue" as const;
    }

    if (
      calls.length === 0 &&
      canUseLocalFs &&
      !turnProgress.groundingCheckTriggered &&
      !isPlanMode &&
      stepProgress.stepText.trim().length > 0
    ) {
      const verification = verifyResponseFilePaths(stepProgress.stepText, toolTurn.currentLocalCwd);
      if (verification.unverifiedPaths.length > 0) {
        turnProgress.groundingCheckTriggered = true;
        send("status", {
          message: "Verifying cited file paths before final reply...",
        });
        toolTurn.assistantText = assistantTextBeforeStep;
        send("replace_text", { text: toolTurn.assistantText });
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText,
        });
        chatMessages.push({
          role: "system",
          content: `<grounding_verification_failed>\nYour draft cited file paths that do NOT exist under ${toolTurn.currentLocalCwd}: ${verification.unverifiedPaths.join(", ")}. Never invent or guess file paths. Inspect real workspace files using list_files, find_by_name, grep_search, or read_file, or rewrite your answer without fabricated paths.\n</grounding_verification_failed>`,
        });
        return "continue" as const;
      }
    }
  };
  const applyCompletionGuardsResult = applyCompletionGuards();
  if (applyCompletionGuardsResult !== undefined) return applyCompletionGuardsResult;
  if (calls.length === 0) return "break" as const;
}
