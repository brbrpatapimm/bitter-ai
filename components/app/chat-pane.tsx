"use client";

import * as React from "react";
import { ArrowDown } from "lucide-react";
import { ModelSelector } from "./model-selector/model-selector";
import { AskSelectionPrompt } from "./chat/ask-selection-prompt";
import { ChatComposer } from "./chat/chat-composer";
import { ChatHeader, useChatHeader } from "./chat/chat-header";
import { ChatInbox, useChatInboxState } from "./chat/chat-inbox";
import type { ChatPaneProps, MessageActionHandlers } from "./chat/chat-types";
import { LiveAssistantMessage } from "./chat/live-assistant-message";
import { MessageFeed } from "./chat/message-feed";
import { MessageList } from "./chat/message-list";
import { UndoDialog, useChatUndo } from "./chat/undo-dialog";
import { useAskSelection } from "./chat/use-ask-selection";
import { useChatComposer } from "./chat/use-chat-composer";
import { useChatMarkdown } from "./chat/use-chat-markdown";
import { useChatScroll } from "./chat/use-chat-scroll";

export { ModelSelector };

export const ChatPane = React.memo(function ChatPane(props: ChatPaneProps) {
  const {
    viewMode, activeConversation, messages, isStreaming, streamingConvId, chatError,
    isDesktop, localCwd, activeUiReferenceId, latestStreamedMsgId, runningCommand,
  } = props;
  const isStreamingThisConv =
    isStreaming &&
    (!streamingConvId ||
      streamingConvId === activeConversation?.id ||
      (!activeConversation && streamingConvId.startsWith("__draft__:")));
  const isEmptyStartState = messages.length === 0 && !isStreamingThisConv && !chatError;

  const isNearBottomRef = React.useRef(true);
  const draft = useChatComposer(props, isStreamingThisConv, isNearBottomRef);
  const selection = useAskSelection(props, draft);
  const markdownComponents = useChatMarkdown(selection.attachQuotedSnippet, props.onOpenFileLink);
  const scroll = useChatScroll(props, isStreamingThisConv, isNearBottomRef, selection.setSelectionPopup);
  const header = useChatHeader(props);
  const inbox = useChatInboxState();
  const undo = useChatUndo();

  // Memoized message rows read the latest actions without re-rendering on every draft or delta.
  const actions: MessageActionHandlers = {
    onUndoToPoint: props.onUndoToPoint,
    onProposalAction: props.onProposalAction,
    onInspectProposal: props.onInspectProposal,
    onCommandAction: props.onCommandAction,
    onApprovePlan: props.onApprovePlan,
    onChangeExecutionMode: props.onChangeExecutionMode,
    onSendMessage: props.onSendMessage,
    openBlankQueueInput: draft.openBlankQueueInput,
    onForkConversation: props.onForkConversation,
    onRetryLast: props.onRetryLast,
    onOpenUiReference: props.onOpenUiReference,
  };
  const msgHandlersRef = React.useRef(actions);
  msgHandlersRef.current = actions;

  return (
    <>
      {viewMode === "inbox" ? (
        <ChatInbox key="view-inbox" props={props} state={inbox} triggerSafeNewChat={draft.triggerSafeNewChat} />
      ) : (
        <div key="view-chat" className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background">
          <ChatHeader props={props} header={header} />
          {!isEmptyStartState && (
            <MessageFeed props={props} scroll={scroll}>
              <MessageList
                messages={messages}
                hasUndoHandler={Boolean(props.onUndoToPoint)}
                activeConvIdForMsgs={activeConversation?.id ?? null}
                isDesktop={isDesktop}
                localCwd={localCwd}
                markdownComponents={markdownComponents}
                activeUiReferenceId={activeUiReferenceId}
                isStreaming={isStreaming}
                latestStreamedMsgId={latestStreamedMsgId}
                finishedRevealIds={scroll.finishedRevealIds}
                streamRevealedLenRef={scroll.streamRevealedLenRef}
                handleStreamRevealProgress={scroll.handleStreamRevealProgress}
                setFinishedRevealIds={scroll.setFinishedRevealIds}
                runningCommand={runningCommand}
                msgHandlersRef={msgHandlersRef}
                composerRef={draft.composerRef}
                msgRefs={scroll.msgRefs}
                setUndoRollbackFiles={undo.setUndoRollbackFiles}
                setUndoTarget={undo.setUndoTarget}
              />
              {isStreamingThisConv && (
                <LiveAssistantMessage props={props} scroll={scroll} markdownComponents={markdownComponents} />
              )}
            </MessageFeed>
          )}
          <div className="relative">
            {!isEmptyStartState && scroll.showScrollToBottom && (
              <button
                type="button"
                aria-label="Scroll to bottom"
                title="Jump to latest"
                onClick={scroll.handleScrollToBottom}
                className="absolute -top-11 left-1/2 z-20 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-foreground/[0.08] bg-popover/90 text-foreground/80 shadow-md backdrop-blur-md transition-all duration-150 hover:bg-secondary hover:text-foreground active:scale-95 focus-visible:outline-none"
              >
                <ArrowDown className="size-4 stroke-[1.75]" />
                {isStreamingThisConv && (
                  <span className="absolute top-1 right-1 size-1.5 animate-pulse rounded-full bg-emerald-400" />
                )}
              </button>
            )}
            <ChatComposer
              props={props}
              draft={draft}
              isEmptyStartState={isEmptyStartState}
              isStreamingThisConv={isStreamingThisConv}
            />
          </div>
        </div>
      )}
      <AskSelectionPrompt
        viewMode={viewMode}
        selectionPopup={selection.selectionPopup}
        attachQuotedSnippet={selection.attachQuotedSnippet}
      />
      <UndoDialog props={props} undo={undo} draft={draft} />
    </>
  );
});
