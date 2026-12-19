"use client";

import * as React from "react";
import { motion } from "motion/react";
import { GitBranch, RotateCcw } from "lucide-react";
import { CopyButton } from "@/components/ui/copy-button";
import { press } from "@/lib/motion";
import type { AgentToolItem, FollowUpSuggestionsItem, MessageData } from "@/lib/types";
import type { MessageActionHandlers } from "./chat-types";

interface AssistantActionsBarProps {
  msg: MessageData;
  tools: AgentToolItem[];
  isStreaming: boolean;
  activeConvIdForMsgs: string | null;
  isLastAssistant: boolean;
  msgHandlersRef: React.RefObject<MessageActionHandlers>;
}

export function AssistantActionsBar({
  msg, tools, isStreaming, activeConvIdForMsgs, isLastAssistant, msgHandlersRef,
}: AssistantActionsBarProps) {
  return (
    <>
      {!isStreaming &&
        tools
          .filter(
            (item): item is FollowUpSuggestionsItem =>
              item.kind === "follow_up_chips"
          )
          .map((item) => (
            <div key={item.id} className="flex flex-wrap gap-1.5 pt-1">
              {item.chips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => void msgHandlersRef.current.onSendMessage(chip.prompt)}
                  className="rounded-full border border-border bg-card px-3 py-1 text-[11px] text-muted-foreground transition-colors hover:border-control-border-hover hover:bg-secondary/70 hover:text-foreground"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          ))}

      <div className="flex items-center justify-between pt-0.5">
        <span className="font-mono text-xs text-muted-foreground">
          {msg.model_used || ""}
        </span>

        <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
          {msg.content && (
            <CopyButton
              value={msg.content}
              variant="ghost"
              size="sm"
              copyLabel="Copy response"
              copiedLabel="Copied"
              successTone="neutral"
              className="h-6 px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              Copy
            </CopyButton>
          )}
          {activeConvIdForMsgs &&
            !isStreaming &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              msg.id
            ) && (
              <motion.button
                type="button"
                {...press}
                onClick={() => void msgHandlersRef.current.onForkConversation(msg.id)}
                title="Fork conversation from this message"
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <GitBranch className="size-3" />
                <span>Fork</span>
              </motion.button>
            )}
          {isLastAssistant && !isStreaming && (
            <motion.button
              type="button"
              {...press}
              onClick={() => msgHandlersRef.current.onRetryLast()}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <RotateCcw className="size-3 stroke-[1.5]" />
              <span>Retry</span>
            </motion.button>
          )}
        </div>
      </div>
    </>
  );
}
