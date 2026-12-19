"use client";

import { AnimatePresence, motion } from "motion/react";
import { CornerDownRight, FileText, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatBytes, looksLikeCodeSnippet } from "@/components/app/chat/chat-helpers";
import { springs } from "@/lib/motion";
import type { ChatComposerState } from "./use-chat-composer";

export function ComposerAttachments({ draft }: { draft: ChatComposerState }) {
  const { quotedSelection, setQuotedSelection } = draft;
  const { attachments, handleRemoveAttachment } = draft.files;
  return (
    <>
      {/* Selected AI Snippet Whisper Capsule Pill (Select-to-Ask) */}
      <AnimatePresence initial={false}>
        {quotedSelection &&
          (() => {
            const quoteLines = quotedSelection
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean);
            const firstLine = quoteLines[0] || quotedSelection.replace(/\s+/g, " ").trim();
            const isCode = looksLikeCodeSnippet(quotedSelection);
            return (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={springs.smooth}
                className="overflow-hidden"
              >
                <div className="mb-1.5 flex items-center">
                  <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-foreground/[0.09] bg-foreground/[0.045] py-1 pr-1.5 pl-2.5 text-xs text-muted-foreground">
                    <CornerDownRight className="size-3 shrink-0 opacity-70" />
                    <span
                      title={quotedSelection}
                      className={cn(
                        "min-w-0 max-w-[440px] truncate text-[11.5px] text-foreground/85",
                        isCode && "font-mono text-[11px]"
                      )}
                    >
                      {firstLine}
                    </span>
                    {quoteLines.length > 1 && (
                      <span className="shrink-0 font-mono text-[10px] opacity-60">
                        · {quoteLines.length} lines
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label="Remove quoted selection"
                      onClick={() => setQuotedSelection(null)}
                      className="ml-0.5 shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
              </motion.div>
            );
          })()}
      </AnimatePresence>

      {/* Attached Files & Images Preview Strip */}
      <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={springs.smooth}
            className="overflow-hidden"
          >
            <div className="mb-1.5 flex flex-wrap gap-2 px-1.5 pt-1">
              {attachments.map((att) =>
                att.kind === "image" && att.dataUrl ? (
                  <motion.div
                    key={att.id}
                    layout
                    initial={{ opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={springs.snappy}
                    className="group relative size-13 overflow-hidden rounded-lg border border-border bg-background"
                    title={`${att.name} (${formatBytes(att.size)})`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="size-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${att.name}`}
                      onClick={() => handleRemoveAttachment(att.id)}
                      className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground opacity-85 shadow-sm transition-opacity hover:opacity-100"
                    >
                      <X className="size-2.5" />
                    </button>
                  </motion.div>
                ) : (
                  <motion.div
                    key={att.id}
                    layout
                    initial={{ opacity: 0, scale: 0.94 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={springs.snappy}
                    className="inline-flex max-w-[210px] items-center gap-1.5 rounded-lg border border-border bg-background/70 py-1 pr-1.5 pl-2 text-xs"
                    title={`${att.name} (${formatBytes(att.size)})`}
                  >
                    <FileText className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                    <span className="truncate font-mono text-[11px] text-foreground">
                      {att.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {formatBytes(att.size)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${att.name}`}
                      onClick={() => handleRemoveAttachment(att.id)}
                      className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </motion.div>
                )
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
