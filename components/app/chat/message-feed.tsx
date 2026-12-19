"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { RotateCcw, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { ChatMinimapRail } from "@/components/app/chat-minimap";
import type { ChatPaneProps } from "./chat-types";
import type { ChatScrollState } from "./use-chat-scroll";

export function MessageFeed({ props, scroll, children }: {
  props: ChatPaneProps;
  scroll: ChatScrollState;
  children: React.ReactNode;
}) {
  const { chatError, onSwitchModelAndContinue, onCancelAutoRetry, onRetryLast } = props;
  const { chatScrollRef, handleChatScrollChange, minimapItems, activeMsgId, handleMinimapJump } = scroll;
  return (
    <SmoothScrollArea
      ref={chatScrollRef}
      hideScrollbar
      onScrollChange={handleChatScrollChange}
      overlay={
        <ChatMinimapRail
          items={minimapItems}
          activeId={activeMsgId}
          onJumpTo={handleMinimapJump}
        />
      }
    >
      <div className="mx-auto flex w-full max-w-[680px] min-w-0 flex-col gap-6 py-8 pr-10 pl-6">

        {children}

        <AnimatePresence>
          {chatError && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground"
            >
              <span className="min-w-0 text-text-secondary">{chatError}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {onSwitchModelAndContinue && (
                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    className="shrink-0"
                    onClick={() => {
                      onCancelAutoRetry();
                      onSwitchModelAndContinue();
                    }}
                  >
                    <Zap className="size-3.5" />
                    <span>Switch to Auto &amp; Continue</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="shrink-0"
                  onClick={() => {
                    onCancelAutoRetry();
                    onRetryLast();
                  }}
                >
                  <RotateCcw className="size-3.5" />
                  <span>Retry</span>
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="h-2 shrink-0" />
      </div>
    </SmoothScrollArea>
  );
}
