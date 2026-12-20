"use client";

import * as React from "react";
import type { MessageData } from "@/lib/types";
import { MessageItem, type MessageItemProps } from "./message-item";

export const DEFAULT_VISIBLE_MESSAGE_WINDOW = 80;
const LOAD_MORE_STEP = 60;

export type MessageListProps = Omit<
  MessageItemProps,
  "msg" | "idx" | "isOffscreenCandidate" | "isLastAssistant" | "messagesRef"
> & {
  messages: MessageData[];
  initialVisibleCount?: number;
};

export const MessageList = React.memo(function MessageList({
  messages,
  initialVisibleCount = DEFAULT_VISIBLE_MESSAGE_WINDOW,
  hasUndoHandler,
  activeConvIdForMsgs,
  isDesktop,
  localCwd,
  markdownComponents,
  activeUiReferenceId,
  isStreaming,
  latestStreamedMsgId,
  finishedRevealIds,
  streamRevealedLenRef,
  handleStreamRevealProgress,
  setFinishedRevealIds,
  runningCommand,
  msgHandlersRef,
  composerRef,
  msgRefs,
  setUndoRollbackFiles,
  setUndoTarget,
}: MessageListProps) {
  const messagesRef = React.useRef<MessageData[]>(messages);
  messagesRef.current = messages;

  const [visibleCount, setVisibleCount] = React.useState(initialVisibleCount);

  React.useEffect(() => {
    setVisibleCount(initialVisibleCount);
  }, [activeConvIdForMsgs, initialVisibleCount]);

  const totalCount = messages.length;
  const hiddenCount = Math.max(0, totalCount - visibleCount);
  const startIndex = hiddenCount;

  const renderedMessages = React.useMemo(
    () =>
      messages.slice(startIndex).map((msg, offset) => {
        const idx = startIndex + offset;
        return (
          <MessageItem
            key={msg.id}
            msg={msg}
            idx={idx}
            isOffscreenCandidate={idx < totalCount - 2}
            isLastAssistant={idx === totalCount - 1}
            messagesRef={messagesRef}
            hasUndoHandler={hasUndoHandler}
            activeConvIdForMsgs={activeConvIdForMsgs}
            isDesktop={isDesktop}
            localCwd={localCwd}
            markdownComponents={markdownComponents}
            activeUiReferenceId={activeUiReferenceId}
            isStreaming={isStreaming}
            latestStreamedMsgId={latestStreamedMsgId}
            finishedRevealIds={finishedRevealIds}
            streamRevealedLenRef={streamRevealedLenRef}
            handleStreamRevealProgress={handleStreamRevealProgress}
            setFinishedRevealIds={setFinishedRevealIds}
            runningCommand={runningCommand}
            msgHandlersRef={msgHandlersRef}
            composerRef={composerRef}
            msgRefs={msgRefs}
            setUndoRollbackFiles={setUndoRollbackFiles}
            setUndoTarget={setUndoTarget}
          />
        );
      }),
    [
      messages,
      startIndex,
      totalCount,
      hasUndoHandler,
      activeConvIdForMsgs,
      isDesktop,
      localCwd,
      markdownComponents,
      activeUiReferenceId,
      isStreaming,
      latestStreamedMsgId,
      finishedRevealIds,
      streamRevealedLenRef,
      handleStreamRevealProgress,
      setFinishedRevealIds,
      runningCommand,
      msgHandlersRef,
      composerRef,
      msgRefs,
      setUndoRollbackFiles,
      setUndoTarget,
    ]
  );

  return (
    <>
      {hiddenCount > 0 && (
        <div className="flex justify-center py-1">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + LOAD_MORE_STEP)}
            className="rounded-lg border border-border bg-secondary/60 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Show earlier messages ({hiddenCount} hidden)
          </button>
        </div>
      )}
      {renderedMessages}
    </>
  );
});
