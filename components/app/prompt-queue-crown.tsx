"use client";

import * as React from "react";
import {
  Check,
  Paperclip,
  Pencil,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getPauseReasonLabel,
  type PromptQueueItem,
  type PromptQueueState,
} from "@/lib/prompt-queue";

interface PromptQueueCrownProps {
  queueState: PromptQueueState;
  isEmptyStartState?: boolean;
  onEdit: (id: string, nextPrompt: string) => void;
  onRemove: (id: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onSendNow: (id: string) => void;
  onResume: () => void;
  onClear: () => void;
}

export const PromptQueueCrown = React.memo(function PromptQueueCrown({
  queueState,
  isEmptyStartState = false,
  onEdit,
  onRemove,
  onReorder,
  onSendNow,
  onResume,
  onClear,
}: PromptQueueCrownProps) {
  const items: PromptQueueItem[] = queueState.items;
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editDraft, setEditDraft] = React.useState("");
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);
  const [dropIndex, setDropIndex] = React.useState<number | null>(null);
  const editInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingId]);

  if (items.length === 0) return null;

  const isPaused = queueState.mode === "paused";
  const pauseText = isPaused
    ? getPauseReasonLabel(queueState.pauseReason, queueState.pauseDetail)
    : null;

  const startEdit = (item: PromptQueueItem) => {
    setEditingId(item.id);
    setEditDraft(item.prompt);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = editDraft.trim();
    if (trimmed) {
      onEdit(editingId, trimmed);
    }
    setEditingId(null);
    setEditDraft("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  return (
    <div
      data-prompt-queue="true"
      className={cn(
        "border-b border-border/60 bg-secondary/25 px-2.5 pt-2 pb-1.5",
        isEmptyStartState
          ? "-mx-3 -mt-2.5 mb-2 rounded-t-[14px]"
          : "-mx-2 -mt-2 mb-2 rounded-t-[11px]"
      )}
    >
      {/* 5B-1 Pure Numbered Whisper Header — English UI, zero status dot */}
      <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground/75">
          <span>{items.length} queued</span>
          {isPaused && (
            <span className="font-normal text-amber-600 dark:text-amber-300/85">
              · Paused
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={onClear}
          className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground/80 transition-colors hover:bg-secondary hover:text-foreground"
        >
          Clear queue
        </button>
      </div>

      {/* Subtle Pause Banner (only shown when paused) */}
      {isPaused && pauseText && (
        <div
          role="status"
          className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.06] px-2.5 py-1.5 text-[11.5px] text-amber-800 dark:text-amber-200/90"
        >
          <span className="min-w-0 flex-1 truncate" title={pauseText}>
            {pauseText}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onResume}
              className="rounded-md border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-500/25 dark:text-amber-100"
            >
              Resume
            </button>
            <button
              type="button"
              onClick={onClear}
              className="rounded-md px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
            >
              Clear
            </button>
          </span>
        </div>
      )}

      {/* 5B-1 Pure Numbered Whisper Rows — zero grip dots, drag directly on row */}
      <div className="max-h-[152px] space-y-0.5 overflow-y-auto">
        {items.map((item, idx) => {
          const isEditing = editingId === item.id;
          const isDropTarget = dropIndex === idx && dragIndex !== null && dragIndex !== idx;

          return (
            <div
              key={item.id}
              draggable={!isEditing}
              onDragStart={(e) => {
                setDragIndex(idx);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", item.id);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dropIndex !== idx) setDropIndex(idx);
              }}
              onDragLeave={() => {
                if (dropIndex === idx) setDropIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null && dragIndex !== idx) {
                  onReorder(dragIndex, idx);
                }
                setDragIndex(null);
                setDropIndex(null);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setDropIndex(null);
              }}
              title={
                isEditing
                  ? undefined
                  : `${item.prompt} (Drag to reorder, double-click to edit)`
              }
              className={cn(
                "group/qitem flex items-center gap-2 rounded-md px-1.5 py-1 text-[12px] transition-colors",
                !isEditing && "cursor-grab active:cursor-grabbing",
                isDropTarget
                  ? "bg-secondary/80 ring-1 ring-foreground/25"
                  : "hover:bg-secondary/45",
                dragIndex === idx && "opacity-45"
              )}
            >
              <span className="w-3.5 shrink-0 text-center font-mono text-[10.5px] tabular-nums text-muted-foreground/55">
                {idx + 1}
              </span>

              {isEditing ? (
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <input
                    ref={editInputRef}
                    type="text"
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitEdit();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                    className="h-6 min-w-0 flex-1 rounded-md border border-border bg-card px-2 text-[12px] text-foreground outline-none focus:border-foreground/35"
                  />
                  <button
                    type="button"
                    aria-label="Save prompt edit"
                    onClick={commitEdit}
                    className="flex size-5 items-center justify-center rounded text-foreground/80 hover:bg-secondary"
                  >
                    <Check className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel prompt edit"
                    onClick={cancelEdit}
                    className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ) : (
                <>
                  <div
                    onDoubleClick={() => startEdit(item)}
                    className="flex min-w-0 flex-1 items-center gap-1.5"
                  >
                    <span className="truncate text-foreground/88">
                      {item.prompt || `${item.attachments?.length ?? 0} attachment(s)`}
                    </span>
                    {item.attachments && item.attachments.length > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-card px-1 py-[1px] font-mono text-[10px] text-muted-foreground">
                        <Paperclip className="size-2.5" />
                        {item.attachments.length}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-20 transition-opacity duration-150 group-hover/qitem:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      aria-label="Edit queued prompt"
                      title="Edit"
                      onClick={() => startEdit(item)}
                      className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                    >
                      <Pencil className="size-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onSendNow(item.id)}
                      title="Send now"
                      className="rounded-md border border-border/70 bg-secondary/50 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/85 transition-colors hover:bg-secondary hover:text-foreground"
                    >
                      Send now
                    </button>
                    <button
                      type="button"
                      aria-label="Remove queued prompt"
                      title="Remove"
                      onClick={() => onRemove(item.id)}
                      className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
