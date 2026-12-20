"use client";

import { motion } from "motion/react";
import { BookOpen, Code2, Search, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { PromptQueueCrown } from "@/components/app/prompt-queue-crown";
import { QuestionDock } from "@/components/app/question-dock";
import { ComposerAutocomplete } from "@/components/app/composer-autocomplete";
import { springs } from "@/lib/motion";
import type { ChatPaneProps } from "./chat-types";
import type { ChatComposerState } from "./use-chat-composer";
import { ComposerAttachments } from "./composer-attachments";
import { ComposerInput } from "./composer-input";
import { ComposerControls } from "./composer-controls";
import { OnboardingChecklist } from "./onboarding-checklist";

const START_GHOST_ACTIONS = [
  {
    id: "explain",
    label: "Explain",
    icon: BookOpen,
    prompt: "Explain this project structure and how it works",
  },
  {
    id: "debug",
    label: "Debug",
    icon: Wrench,
    prompt: "Find and fix the current bug or error in this project",
  },
  {
    id: "refactor",
    label: "Refactor",
    icon: Code2,
    prompt: "Refactor and clean up ",
  },
  {
    id: "search",
    label: "Search",
    icon: Search,
    prompt: "/search ",
  },
] as const;

export function ChatComposer({ props, draft, isEmptyStartState, isStreamingThisConv }: {
  props: ChatPaneProps;
  draft: ChatComposerState;
  isEmptyStartState: boolean;
  isStreamingThisConv: boolean;
}) {
  const {
    activeQuestion, isStreaming, onAnswerQuestion, onDismissQuestion, promptQueue,
    onAddQueuedPrompt, onEditQueued, onRemoveQueued, onReorderQueued, onSendQueuedNow, onResumeQueue, onClearQueue,
  } = props;
  const { input, handleSubmit, queueAddSignal, handleSelectGhostAction } = draft;
  const { isDraggingOver, setIsDraggingOver, fileInputRef, handleAddFiles } = draft.files;
  const { activeAcTrigger, filteredSlashItems, mentionItems, acIndex, setAcIndex, handleSelectSlashItem, handleSelectMentionItem } = draft.autocomplete;
  return (
    <div
      className={cn(
        "bg-background",
        isEmptyStartState
          ? "flex flex-1 flex-col items-center justify-center px-6 pb-10"
          : "shrink-0 px-4 pt-1 pb-4"
      )}
    >
      <div className={cn("w-full", isEmptyStartState && "mx-auto max-w-[660px]")}>
        {isEmptyStartState && (
          <motion.h2
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={springs.smooth}
            className="mb-5 text-center text-[26px] font-normal tracking-[-0.03em] text-foreground select-none"
          >
            What can I help with?
          </motion.h2>
        )}

        <div className={cn(isEmptyStartState && "relative")}>
          <div className={cn(isEmptyStartState && "absolute right-0 bottom-full left-0 z-30")}>
            <ComposerAutocomplete
              mode={activeAcTrigger?.mode ?? null}
              slashItems={filteredSlashItems}
              mentionItems={mentionItems}
              activeIndex={acIndex}
              onHoverIndex={setAcIndex}
              onSelectSlash={handleSelectSlashItem}
              onSelectMention={handleSelectMentionItem}
            />
          </div>

          {/* Antigravity-Style Interactive Question Dock right above the chat composer */}
          <QuestionDock
            item={activeQuestion ?? null}
            disabled={isStreaming}
            onSubmitAnswer={(ans) => onAnswerQuestion?.(ans)}
            onDismiss={() => onDismissQuestion?.()}
          />

          <form
            onSubmit={handleSubmit}
            data-composer="true"
            onDragOver={(e) => {
              if (!Array.from(e.dataTransfer.types).includes("Files")) return;
              e.preventDefault();
              if (!isDraggingOver) setIsDraggingOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDraggingOver(false);
              }
            }}
            onDrop={(e) => {
              const dropped = Array.from(e.dataTransfer.files ?? []);
              if (dropped.length === 0) return;
              e.preventDefault();
              setIsDraggingOver(false);
              handleAddFiles(dropped).catch(() => {});
            }}
            className={cn(
              "mx-auto border bg-card transition-[border-color,box-shadow,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              isEmptyStartState
                ? "max-w-[660px] rounded-[15px] px-3 pt-2.5 pb-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_10px_28px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_12px_32px_rgba(0,0,0,0.38)]"
                : "max-w-[680px] rounded-xl p-2 shadow-[var(--surface-highlight)]",
              isDraggingOver
                ? "border-dashed border-foreground/45 bg-secondary/40"
                : /^\/[a-zA-Z0-9_:-]+(?:\s|$)/.test(input)
                  ? "border-foreground/30 focus-within:border-foreground/45"
                  : "border-border focus-within:border-foreground/28"
            )}
          >
            <PromptQueueCrown
              queueState={promptQueue}
              isEmptyStartState={isEmptyStartState}
              isAgentBusy={isStreamingThisConv}
              addSignal={queueAddSignal}
              onAddItem={onAddQueuedPrompt}
              onEdit={onEditQueued}
              onRemove={onRemoveQueued}
              onReorder={onReorderQueued}
              onSendNow={onSendQueuedNow}
              onResume={onResumeQueue}
              onClear={onClearQueue}
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.pdf,.docx,.xlsx,.pptx,.txt,.md,.json,.csv,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.cpp,.h,.html,.css,.scss,.xml,.yaml,.yml,.toml,.sql,.sh,.ps1,.env,.log"
              className="hidden"
              onChange={(e) => {
                const selected = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (selected.length > 0) {
                  handleAddFiles(selected).catch(() => {});
                }
              }}
            />
            <ComposerAttachments draft={draft} />
            <ComposerInput props={props} draft={draft} isEmptyStartState={isEmptyStartState} />
            <ComposerControls props={props} draft={draft} isEmptyStartState={isEmptyStartState} />
          </form>
        </div>

        {isEmptyStartState && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...springs.smooth, delay: 0.04 }}
            className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5"
          >
            {START_GHOST_ACTIONS.map((action) => {
              const Icon = action.icon;
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => handleSelectGhostAction(action.prompt)}
                  className="inline-flex items-center gap-1.5 rounded-[9px] border border-transparent bg-transparent px-2.5 py-1.5 text-[12.5px] font-normal text-text-secondary transition-[background-color,border-color,color,transform] duration-150 ease-[var(--motion-ease-out)] hover:border-border hover:bg-card hover:text-foreground active:scale-[0.97]"
                >
                  <Icon className="size-3.5 shrink-0 stroke-[1.7]" />
                  <span>{action.label}</span>
                </button>
              );
            })}
          </motion.div>
        )}

        {isEmptyStartState && (
          <OnboardingChecklist onInsertPrompt={handleSelectGhostAction} />
        )}
      </div>
    </div>
  );
}
