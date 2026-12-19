import { randomUUID } from "crypto";
import { ACP_NATIVE_TOOL_REJECTED_MARKER, detectMonologueLoop, extractFallbackToolCalls } from "@/lib/stream-guard";
import { computeDraftSignature, isSubstantiveReplyWithPlanOnly } from "@/lib/bitter-guards";

interface FinishCandidateOutputInput {
  attempt: import("@/lib/chat/model-stream-types").ModelAttemptState;
  request: Request;
  toolCallMap: Map<number, { id: string; name: string; arguments: string; }>;
  sanitizer: import("@/lib/stream-guard").StreamSanitizer;
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  isFinalWrapUpStep: boolean;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  emitLiveUpdate: (rawText: string) => void;
  hasMoreFallbacks: boolean;
}

export function finishCandidateOutput({
  attempt,
  request,
  toolCallMap,
  sanitizer,
  stepProgress,
  toolTurn,
  send,
  isFinalWrapUpStep,
  turnProgress,
  emitLiveUpdate,
  hasMoreFallbacks,
}: FinishCandidateOutputInput) {
  const recoverUnstructuredToolCalls = () => {
    if (!attempt.monologueLoopReason && !request.signal.aborted && toolCallMap.size === 0) {
      const flushed = sanitizer.flush();
      if (flushed) {
        if (!stepProgress.stepText && toolTurn.assistantText.trim()) {
          toolTurn.assistantText = "";
          send("replace_text", { text: "" });
        }
        stepProgress.stepText += flushed;
        toolTurn.assistantText += flushed;
        send("delta", { text: flushed });
      }
    }
  };
  recoverUnstructuredToolCalls();
  stepProgress.stepAcpNativeToolRejected = sanitizer.rawText.includes(
    ACP_NATIVE_TOOL_REJECTED_MARKER
  );

  // Fallback XML / JSON tool-call recovery:
  // Never run XML tool recovery on final wrap-up step or tool-disabled retries.
  const recoverSerializedToolCalls = () => {
    if (!isFinalWrapUpStep && !stepProgress.omitToolsForRetry && !attempt.monologueLoopReason && toolCallMap.size === 0 && sanitizer.rawText) {
      const recoveredCalls = extractFallbackToolCalls(
        sanitizer.rawText,
        (i) => `xml_${randomUUID().slice(0, 8)}_${i}`
      );
      for (let rIdx = 0; rIdx < recoveredCalls.length; rIdx++) {
        toolCallMap.set(rIdx, recoveredCalls[rIdx]);
      }
      const recoveredDraftSig = computeDraftSignature(sanitizer.visibleText);
      const preserveRecoveredText =
        recoveredCalls.every((c) => c.name === "ask_user") ||
        isSubstantiveReplyWithPlanOnly(recoveredCalls, sanitizer.visibleText) ||
        Boolean(recoveredDraftSig && recoveredDraftSig === turnProgress.lastDraftSignature);
      if (recoveredCalls.length > 0 && !preserveRecoveredText) {
        if (sanitizer.visibleText.trim()) {
          emitLiveUpdate(sanitizer.visibleText);
        }
        if (toolTurn.assistantText !== "") {
          toolTurn.assistantText = "";
          stepProgress.stepText = "";
          send("replace_text", { text: "" });
        }
      }
    }

    // Post-stream check for monologue loop or safety-classifier output if no tool calls were produced
  };
  recoverSerializedToolCalls();
  if (!attempt.monologueLoopReason && toolCallMap.size === 0) {
    const finalLoop = detectMonologueLoop(sanitizer.visibleText);
    if (finalLoop.isLoop) {
      attempt.monologueLoopReason = finalLoop.reason || "monologue_loop";
    }
  }
  if (
    !attempt.nonAgentModelReason &&
    toolCallMap.size === 0 &&
    /^\s*Safety:\s*(?:Safe|Unsafe)\b/i.test(stepProgress.stepText.trim())
  ) {
    attempt.nonAgentModelReason = "guard_classifier_output";
  }

  if (attempt.monologueLoopReason) {
    throw new Error(`Model monologue loop detected (${attempt.monologueLoopReason})`);
  }
  if (attempt.nonAgentModelReason) {
    throw new Error(`Non-agent classifier model rejected (${attempt.nonAgentModelReason})`);
  }

  if (
    !request.signal.aborted &&
    !stepProgress.stepText.trim() &&
    toolCallMap.size === 0 &&
    hasMoreFallbacks
  ) {
    throw new Error("Empty response from model");
  }
}
