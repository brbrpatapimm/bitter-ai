"use client";

import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import type { ChatPaneProps } from "./chat-types";
import type { ChatComposerState } from "./use-chat-composer";

export function ComposerInput({ props, draft, isEmptyStartState }: {
  props: Pick<ChatPaneProps, "onChangeExecutionMode" | "executionMode" | "isStreaming">;
  draft: ChatComposerState;
  isEmptyStartState: boolean;
}) {
  const { onChangeExecutionMode, executionMode, isStreaming } = props;
  const { composerMirrorRef, input, composerRef, setInput, setCursorPos, handleSubmit } = draft;
  const { isDraggingOver, handleAddFiles } = draft.files;
  const {
    activeAcTrigger, filteredSlashItems, mentionItems, acIndex, setAcIndex,
    setAcDismissedFor, handleSelectSlashItem, handleSelectMentionItem,
  } = draft.autocomplete;

  const handleAutocompleteKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!activeAcTrigger) return false;
    const count = activeAcTrigger.mode === "slash" ? filteredSlashItems.length : mentionItems.length;
    if (count === 0) return false;

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setAcIndex((prev) => (prev + 1) % count);
        return true;
      case "ArrowUp":
        event.preventDefault();
        setAcIndex((prev) => (prev - 1 + count) % count);
        return true;
      case "Escape":
        event.preventDefault();
        setAcDismissedFor(`${activeAcTrigger.mode}:${activeAcTrigger.query}`);
        return true;
      case "Tab":
      case "Enter": {
        if (event.shiftKey) return false;
        event.preventDefault();
        if (activeAcTrigger.mode === "slash" && filteredSlashItems[acIndex]) {
          handleSelectSlashItem(filteredSlashItems[acIndex]);
        } else if (activeAcTrigger.mode === "mention" && mentionItems[acIndex]) {
          handleSelectMentionItem(mentionItems[acIndex]);
        }
        return true;
      }
      default:
        return false;
    }
  };

  return (
    <div className="relative w-full">
      {(() => {
        const slashMatch = /^(\/[a-zA-Z0-9_:-]+)([\s\S]*)$/.exec(input);
        if (!slashMatch) return null;
        return (
          <div
            ref={composerMirrorRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 max-h-[180px] overflow-hidden px-2.5 py-1.5 text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground"
          >
            <span className="rounded-[4px] bg-foreground/10 text-foreground ring-1 ring-foreground/20 [box-decoration-break:clone]">
              {slashMatch[1]}
            </span>
            <span>{slashMatch[2]}</span>
            {input.endsWith("\n") ? "\u200b" : ""}
          </div>
        );
      })()}
      <textarea
        ref={composerRef}
        data-bare-focus="true"
        value={input}
        onScroll={(e) => {
          if (composerMirrorRef.current) {
            composerMirrorRef.current.scrollTop = e.currentTarget.scrollTop;
          }
        }}
        onChange={(e) => {
          setAcDismissedFor(null);
          setInput(e.target.value);
          setCursorPos(e.target.selectionStart ?? e.target.value.length);
        }}
        onClick={(e) => {
          setCursorPos(e.currentTarget.selectionStart ?? input.length);
        }}
        onKeyUp={(e) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
            setCursorPos(e.currentTarget.selectionStart ?? input.length);
          }
        }}
        onPaste={(e) => {
          const items = Array.from(e.clipboardData?.items ?? []);
          const pastedFiles: File[] = [];
          for (const item of items) {
            if (item.kind === "file") {
              const f = item.getAsFile();
              if (f) pastedFiles.push(f);
            }
          }
          if (pastedFiles.length > 0) {
            e.preventDefault();
            handleAddFiles(pastedFiles).catch(() => {});
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab" && e.shiftKey) {
            e.preventDefault();
            onChangeExecutionMode(executionMode === "plan" ? "auto" : "plan");
            return;
          }
          if (handleAutocompleteKey(e)) return;

          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSubmit();
          }
        }}
        placeholder={
          isDraggingOver
            ? "Drop files here"
            : isStreaming
              ? "Queue message..."
              : executionMode === "plan"
                ? "Describe what you want to plan..."
                : "Ask anything..."
        }
        rows={1}
        className={cn(
          "relative z-10 block max-h-[180px] w-full resize-none bg-transparent px-2.5 py-1.5 text-sm leading-relaxed placeholder:text-muted-foreground",
          isEmptyStartState ? "min-h-[44px]" : "min-h-[40px]",
          /^\/[a-zA-Z0-9_:-]+/.test(input)
            ? "text-transparent caret-foreground selection:bg-foreground/20"
            : "text-foreground"
        )}
      />
    </div>
  );
}
