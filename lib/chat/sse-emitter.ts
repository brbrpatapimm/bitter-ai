export type ChatStreamEvent =
  | "ask_user"
  | "clear_ask_user"
  | "command_request"
  | "context_compacted"
  | "context_stats"
  | "delta"
  | "done"
  | "error"
  | "follow_up_chips"
  | "goal_state"
  | "image_preview"
  | "intelligence_event"
  | "live_update"
  | "meta"
  | "partial_saved"
  | "plan"
  | "plan_approval"
  | "proposal"
  | "replace_text"
  | "research_sources"
  | "skills_used"
  | "status"
  | "subagent_update"
  | "text"
  | "tool_call"
  | "ui_references"
  | "visual_diff";

export function createChatSseEmitter(controller: ReadableStreamDefaultController<Uint8Array>, signal: AbortSignal) {
  const encoder = new TextEncoder();
  let terminalEmitted = false;
  return (event: ChatStreamEvent, data: unknown) => {
    if (signal.aborted || terminalEmitted) return;
    if (event === "done" || event === "error") {
      terminalEmitted = true;
    }
    try {
      controller.enqueue(
        encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      );
    } catch {
      // Ignore enqueue when client already disconnected/aborted
    }
  };
}

export type ChatSseEmitter = ReturnType<typeof createChatSseEmitter>;
