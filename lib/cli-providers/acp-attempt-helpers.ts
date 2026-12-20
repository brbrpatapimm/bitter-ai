import "server-only";

import type OpenAI from "openai";
import { QUOTA_TEXT_RE } from "./types";

export interface PostPromptCheckInput {
  quotaErrorText: string | null;
  promptErr: Error | null;
  nativePermissionRejected: boolean;
  emittedAny: boolean;
  emittedText: string;
}

export function extractDeclaredToolNames(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined
): Set<string> {
  return new Set<string>(
    (tools ?? [])
      .filter(
        (t): t is OpenAI.Chat.Completions.ChatCompletionTool & { type: "function" } =>
          t.type === "function"
      )
      .map((t) => t.function.name)
  );
}

export function buildAcpRecoveryNotice(attempt: number): string | undefined {
  if (attempt === 0) return undefined;
  if (attempt === 1) {
    return "[AUTOMATIC RECOVERY — DO NOT CALL NATIVE TOOLS] Your previous attempt tried to call a native Antigravity tool or MCP tool directly, which is blocked in headless mode and cancelled the turn. Do NOT call any native tool! Emit ONLY plain Markdown text OR Bitter AI XML <tool_call><function=TOOL_NAME><parameter=PARAM>VALUE</parameter></function></tool_call> blocks right now.";
  }
  return "[FINAL RECOVERY — PLAIN TEXT ANSWER REQUIRED] Do NOT invoke any native tools. Synthesize your verified findings from the conversation above directly as a concise Markdown answer in the user's language NOW.";
}

export function resolvePostPromptOutcome(
  input: PostPromptCheckInput
): "ok" | "emit_rejected_marker" {
  const { quotaErrorText, promptErr, nativePermissionRejected, emittedAny, emittedText } = input;
  if (quotaErrorText) {
    throw Object.assign(new Error(`429 Antigravity quota reached: ${quotaErrorText}`), {
      status: 429,
    });
  }

  const hasXmlToolCall = /<tool_call\b|<function\s*=/i.test(emittedText);
  if (promptErr) {
    const errMsg = promptErr instanceof Error ? promptErr.message : String(promptErr);
    if (QUOTA_TEXT_RE.test(errMsg)) {
      throw Object.assign(new Error(`429 Antigravity quota reached: ${errMsg.slice(0, 260)}`), {
        status: 429,
      });
    }
    if (nativePermissionRejected && !emittedAny) {
      throw Object.assign(new Error("Antigravity native tool call rejected"), {
        recoverableNativeToolReject: true,
      });
    }
    if (nativePermissionRejected && emittedAny && !hasXmlToolCall) {
      return "emit_rejected_marker";
    }
    throw promptErr;
  }

  if (!emittedAny) {
    throw Object.assign(
      new Error(
        nativePermissionRejected
          ? "Antigravity native tool call rejected"
          : "Empty response from Antigravity"
      ),
      { recoverableNativeToolReject: true }
    );
  }

  if (nativePermissionRejected && !hasXmlToolCall) {
    return "emit_rejected_marker";
  }

  return "ok";
}
