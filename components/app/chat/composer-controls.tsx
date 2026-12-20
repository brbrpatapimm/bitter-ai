"use client";

import {
  ArrowUp,
  Check,
  ChevronDown,
  Paperclip,
  Square,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ModelSelector } from "@/components/app/model-selector/model-selector";
import type { EffortLevel } from "@/lib/types";
import type { ChatPaneProps } from "./chat-types";
import type { ChatComposerState } from "./use-chat-composer";

const EFFORT_LABELS: Record<EffortLevel, { short: string; desc: string }> = {
  low: { short: "Low", desc: "Fastest, minimal thinking" },
  medium: { short: "Medium", desc: "Balanced depth & speed" },
  high: { short: "High", desc: "Thorough architecture & verification" },
  max: { short: "Max", desc: "Deepest root-cause reasoning" },
};

function EffortSelector({
  value,
  onChange,
}: {
  value: EffortLevel;
  onChange: (next: EffortLevel) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title={`Thinking effort: ${EFFORT_LABELS[value].short} — ${EFFORT_LABELS[value].desc}`}
          className="h-7 gap-1 rounded-md px-2 text-xs font-normal text-text-secondary hover:text-foreground"
        >
          <span>{EFFORT_LABELS[value].short}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-56">
        <DropdownMenuLabel>Thinking effort</DropdownMenuLabel>
        {(["low", "medium", "high", "max"] as const).map((lvl) => (
          <DropdownMenuItem
            key={lvl}
            onSelect={() => onChange(lvl)}
            className="flex items-center justify-between gap-2 py-1.5"
          >
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-foreground">
                {EFFORT_LABELS[lvl].short}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {EFFORT_LABELS[lvl].desc}
              </div>
            </div>
            {value === lvl && <Check className="size-4 shrink-0 text-espresso" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ComposerControls({ props, draft, isEmptyStartState }: {
  props: ChatPaneProps;
  draft: ChatComposerState;
  isEmptyStartState: boolean;
}) {
  const {
    onChangeExecutionMode, executionMode, instructionFilesCount, effortLevel, onChangeEffortLevel,
    selectedModel, models, activeModelUsed, onSelectModel, onOpenMemorySettings, onOpenCustomProviderSettings,
    isStreaming, isStopping, onStopStreaming, onSendToBackground,
  } = props;
  const { input, quotedSelection, setInput, composerRef } = draft;
  const { fileInputRef, attachments, setAttachments } = draft.files;
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 px-1",
        isEmptyStartState ? "mt-2.5" : "mt-1"
      )}
    >
      {/* Bottom-left: Attach + active BITTER.md indicator */}
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label="Attach files or images"
          title="Attach files or images (or paste / drag & drop)"
          onClick={() => fileInputRef.current?.click()}
          className="h-7 gap-1.5 rounded-lg px-2 text-xs font-normal text-text-secondary hover:text-foreground"
        >
          <Paperclip className="size-3.5 stroke-[1.5]" />
          <span className="hidden sm:inline">Attach</span>
          {attachments.length > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {attachments.length}
            </span>
          )}
        </Button>

        {/* Whisper Ghost Auto | Plan Mode Toggle (non-locking default Auto + manual Plan) */}
        <div
          data-execution-mode-toggle="ghost"
          role="group"
          aria-label="Execution mode"
          title="Auto executes directly (with smart auto-plan on big tasks). Switch to Plan (or Shift+Tab) to review a plan first."
          className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-foreground/[0.08] bg-foreground/[0.015] p-0.5"
        >
          <button
            type="button"
            onClick={() => onChangeExecutionMode("auto")}
            className={cn(
              "h-full rounded-[6px] px-2 text-[11px] font-medium transition-colors",
              executionMode === "auto"
                ? "bg-foreground/[0.08] text-foreground"
                : "text-muted-foreground hover:text-foreground/80"
            )}
          >
            Auto
          </button>
          <button
            type="button"
            onClick={() => onChangeExecutionMode("plan")}
            className={cn(
              "h-full rounded-[6px] px-2 text-[11px] font-medium transition-colors",
              executionMode === "plan"
                ? "bg-[#4366A8]/12 text-[#4366A8] dark:bg-[#96B4E3]/12 dark:text-[#96B4E3]"
                : "text-muted-foreground hover:text-foreground/80"
            )}
          >
            Plan
          </button>
        </div>

        {instructionFilesCount > 0 && (
          <span
            title={`${instructionFilesCount} project instruction file(s) loaded (BITTER.md / AGENTS.md / CLAUDE.md)`}
            className="hidden items-center gap-1 rounded-md border border-border bg-secondary/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground md:inline-flex"
          >
            AGENTS.md
          </span>
        )}
      </div>

      {/* Bottom-right: Effort + Model preset selector + submit / queue / stop */}
      <div className="flex items-center gap-1">
        <EffortSelector
          value={effortLevel}
          onChange={onChangeEffortLevel}
        />

        <ModelSelector
          value={selectedModel}
          models={models}
          activeModelUsed={activeModelUsed}
          onChange={onSelectModel}
          onOpenGatewaySettings={onOpenMemorySettings}
          onOpenCustomProviderSettings={onOpenCustomProviderSettings}
        />

        {isStreaming && (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={Boolean(isStopping)}
            data-stop-state={isStopping ? "stopping" : "streaming"}
            onClick={onStopStreaming}
            className="h-7 rounded-lg px-2.5"
          >
            <Square className="size-3 fill-current" />
            <span>{isStopping ? "Stopping..." : "Stop"}</span>
          </Button>
        )}

        {onSendToBackground && input.trim().length > 0 && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            onClick={() => {
              const trimmed = input.trim();
              if (!trimmed) return;
              setInput("");
              setAttachments([]);
              if (composerRef.current) {
                composerRef.current.style.height = "auto";
              }
              onSendToBackground(trimmed);
            }}
            aria-label="Run in background agent"
            title="Run in background agent (isolated worktree, keep chatting)"
            className="rounded-lg text-muted-foreground hover:text-foreground"
          >
            <TablerSubtaskIcon className="size-3.5" />
          </Button>
        )}

        {(!isStreaming || input.trim().length > 0 || attachments.length > 0 || Boolean(quotedSelection)) && (
          <Button
            type="submit"
            size="icon-sm"
            disabled={!input.trim() && attachments.length === 0 && !quotedSelection}
            aria-label={isStreaming ? "Queue message" : "Send message"}
            title={isStreaming ? "Add to queue (Enter)" : "Send message (Enter)"}
            className="rounded-lg"
          >
            <ArrowUp className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
