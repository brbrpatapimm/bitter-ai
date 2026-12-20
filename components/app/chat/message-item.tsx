"use client";

import * as React from "react";
import { type Components } from "react-markdown";
import { motion } from "motion/react";
import { FileText, Image as ImageIcon, ListPlus, RotateCcw } from "lucide-react";
import { parseAskQuotedUserMessage } from "@/components/app/chat/chat-helpers";
import { UserAskQuoteCapsule } from "@/components/app/chat/user-ask-quote-capsule";
import type { MessageData } from "@/lib/types";
import type { MessageActionHandlers, UndoTarget } from "./chat-types";
import { AssistantActionsBar } from "./assistant-actions-bar";
import { AssistantMessageBody } from "./assistant-message-body";

export interface MessageItemProps {
  msg: MessageData;
  idx: number;
  isOffscreenCandidate: boolean;
  isLastAssistant: boolean;
  messagesRef: React.RefObject<MessageData[]>;
  hasUndoHandler: boolean;
  activeConvIdForMsgs: string | null;
  isDesktop: boolean;
  localCwd: string;
  markdownComponents: Components;
  activeUiReferenceId?: string | null;
  isStreaming: boolean;
  latestStreamedMsgId: string | null;
  finishedRevealIds: Record<string, boolean>;
  streamRevealedLenRef: React.RefObject<number>;
  handleStreamRevealProgress: () => void;
  setFinishedRevealIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  runningCommand: boolean;
  msgHandlersRef: React.RefObject<MessageActionHandlers>;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
  msgRefs: React.RefObject<Map<string, HTMLElement>>;
  setUndoRollbackFiles: (enabled: boolean) => void;
  setUndoTarget: (target: UndoTarget) => void;
}

function renderUserMessageWithSlashHighlight(content: string): React.ReactNode {
  const m = /^(\/[a-zA-Z0-9_:-]+)([\s\S]*)$/.exec(content);
  if (!m) return content;
  const cmd = m[1];
  const rest = m[2];
  return (
    <>
      <span className="inline-flex items-center rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-[12.5px] font-medium text-foreground">
        {cmd}
      </span>
      {rest}
    </>
  );
}

export const MessageItem = React.memo(function MessageItem({
  msg, idx, isOffscreenCandidate, isLastAssistant, messagesRef, hasUndoHandler, activeConvIdForMsgs, isDesktop, localCwd,
  markdownComponents, activeUiReferenceId, isStreaming, latestStreamedMsgId, finishedRevealIds,
  streamRevealedLenRef, handleStreamRevealProgress, setFinishedRevealIds, runningCommand,
  msgHandlersRef, composerRef, msgRefs, setUndoRollbackFiles, setUndoTarget,
}: MessageItemProps) {
  if (msg.role === "user") {
    const canUndoThisMessage =
      hasUndoHandler &&
      Boolean(activeConvIdForMsgs) &&
      Boolean(msg.id) &&
      !msg.id.startsWith("temp_");
    const openUndoConfirm = () => {
      const afterSlice = (messagesRef.current ?? []).slice(idx);
      let editedFilesAfter = 0;
      for (const m of afterSlice) {
        if (m.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
        for (const tc of m.tool_calls) {
          if (tc.kind === "write_file" && tc.status === "applied") {
            editedFilesAfter += 1;
          }
        }
      }
      setUndoRollbackFiles(isDesktop && Boolean(localCwd) && editedFilesAfter > 0);
      setUndoTarget({
        messageId: msg.id,
        messageIndex: idx,
        content: msg.content || "",
        removedCount: afterSlice.length,
        editedFilesAfter,
      });
    };
    const userInner = (
      <>
        <div className="surface-active min-w-0 max-w-[85%] space-y-2 rounded-xl border border-border px-4 py-2.5 text-sm leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {msg.attachments.map((att) =>
                att.kind === "image" && att.dataUrl ? (
                  <div
                    key={att.id}
                    className="overflow-hidden rounded-lg border border-border bg-background/60"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="max-h-36 max-w-[200px] object-cover"
                    />
                  </div>
                ) : (
                  <div
                    key={att.id}
                    className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1 text-xs text-text-secondary"
                  >
                    {att.kind === "image" ? (
                      <ImageIcon className="size-3.5 shrink-0 stroke-[1.5]" />
                    ) : (
                      <FileText className="size-3.5 shrink-0 stroke-[1.5]" />
                    )}
                    <span className="truncate font-mono text-[11px] text-foreground">
                      {att.name}
                    </span>
                  </div>
                )
              )}
            </div>
          )}
          {msg.content &&
            (() => {
              const parsedQuote = parseAskQuotedUserMessage(msg.content);
              if (!parsedQuote) {
                return (
                  <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                    {renderUserMessageWithSlashHighlight(msg.content)}
                  </p>
                );
              }
              return (
                <div className="space-y-2">
                  <UserAskQuoteCapsule quote={parsedQuote.quote} />
                  {parsedQuote.body && (
                    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                      {renderUserMessageWithSlashHighlight(parsedQuote.body)}
                    </p>
                  )}
                </div>
              );
            })()}
        </div>
        {canUndoThisMessage && (
          <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => msgHandlersRef.current.openBlankQueueInput()}
              title="Open Prompt Queue and add a new queued prompt"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <ListPlus className="size-3 stroke-[1.75]" />
              <span>Prompt Queue</span>
            </button>
            <button
              type="button"
              onClick={openUndoConfirm}
              title="Undo conversation to this point (resets AI context & restores prompt to input)"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <RotateCcw className="size-3 stroke-[1.75]" />
              <span>Undo to this point</span>
            </button>
          </div>
        )}
      </>
    );
    if (isOffscreenCandidate) {
      return (
        <div
          key={msg.id}
          ref={(el) => {
            if (el) msgRefs.current.set(msg.id, el);
            else msgRefs.current.delete(msg.id);
          }}
          className="bitter-msg-item group flex flex-col items-end gap-1"
        >
          {userInner}
        </div>
      );
    }
    return (
      <motion.div
        key={msg.id}
        ref={(el) => {
          if (el) msgRefs.current.set(msg.id, el);
          else msgRefs.current.delete(msg.id);
        }}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="group flex flex-col items-end gap-1"
      >
        {userInner}
      </motion.div>
    );
  }
  const tools = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

  const assistantInner = (
    <>
      <AssistantMessageBody
        msg={msg} tools={tools} markdownComponents={markdownComponents}
        activeUiReferenceId={activeUiReferenceId} isStreaming={isStreaming}
        latestStreamedMsgId={latestStreamedMsgId} finishedRevealIds={finishedRevealIds}
        streamRevealedLenRef={streamRevealedLenRef} handleStreamRevealProgress={handleStreamRevealProgress}
        setFinishedRevealIds={setFinishedRevealIds} runningCommand={runningCommand}
        msgHandlersRef={msgHandlersRef} composerRef={composerRef}
      />
      <AssistantActionsBar
        msg={msg} tools={tools} isStreaming={isStreaming} activeConvIdForMsgs={activeConvIdForMsgs}
        isLastAssistant={isLastAssistant} msgHandlersRef={msgHandlersRef}
      />
    </>
  );
  if (isOffscreenCandidate) {
    return (
      <div
        key={msg.id}
        ref={(el) => {
          if (el) msgRefs.current.set(msg.id, el);
          else msgRefs.current.delete(msg.id);
        }}
        className="bitter-msg-item group min-w-0 max-w-full space-y-3"
      >
        {assistantInner}
      </div>
    );
  }
  return (
    <motion.div
      key={msg.id}
      ref={(el) => {
        if (el) msgRefs.current.set(msg.id, el);
        else msgRefs.current.delete(msg.id);
      }}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className="group min-w-0 max-w-full space-y-3"
    >
      {assistantInner}
    </motion.div>
  );
});
