"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import type { PlanApprovalItem } from "@/lib/types";

interface PlanApprovalCardProps {
  item: PlanApprovalItem;
  isStreaming?: boolean;
  onApprove: () => void;
  onEdit?: () => void;
}

const LABELS = {
  id: {
    safeNote: "Bisa dibatalkan kapan saja",
    approvedNote: "Rencana disetujui",
    edit: "Ubah",
    approve: "Setujui & Jalankan",
    fallbackTitle: "Rencana siap dijalankan",
  },
  en: {
    safeNote: "Can be undone anytime",
    approvedNote: "Plan approved",
    edit: "Edit",
    approve: "Approve & Run",
    fallbackTitle: "Plan ready",
  },
} as const;

/**
 * 03 · Summary + Steps Ghost Card
 * Whisper-ghost monochrome card with plain-language title + 1-sentence summary,
 * hairline divider, numbered steps, zero left status dot, and muted graphite gray CTA.
 * All copy automatically matches the user's prompt language.
 */
export function PlanApprovalCard({
  item,
  isStreaming = false,
  onApprove,
  onEdit,
}: PlanApprovalCardProps) {
  const lang = item.lang === "id" ? "id" : "en";
  const t = LABELS[lang];
  const isApproved = item.status === "approved";
  const steps = Array.isArray(item.steps) ? item.steps.filter(Boolean) : [];
  const hasStructuredContent = Boolean(item.title || item.summary || steps.length > 0);

  return (
    <div
      data-plan-style="summary-steps-ghost"
      className={cn(
        "overflow-hidden rounded-[13px] border transition-colors",
        "border-foreground/[0.08] bg-foreground/[0.016]",
        isApproved && "opacity-80"
      )}
    >
      {hasStructuredContent && (
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <div className="flex flex-col gap-1">
            <div className="text-[13.5px] font-medium tracking-[-0.01em] text-foreground">
              {item.title || t.fallbackTitle}
            </div>
            {item.summary && (
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                {item.summary}
              </p>
            )}
          </div>

          {steps.length > 0 && (
            <>
              <div className="h-px bg-foreground/[0.055]" />
              <ol className="flex flex-col gap-1.5 text-[12.5px] text-foreground/85">
                {steps.map((step, idx) => (
                  <li key={`${idx}-${step.slice(0, 24)}`} className="flex items-baseline gap-2.5">
                    <span className="w-4 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="leading-snug">{step}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}

      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2.5 bg-foreground/[0.008] px-4 py-2.5",
          hasStructuredContent && "border-t border-foreground/[0.055]"
        )}
      >
        <span className="text-[11.5px] text-muted-foreground">
          {isApproved ? t.approvedNote : t.safeNote}
        </span>

        {!isApproved && !isStreaming && (
          <div className="flex items-center gap-1.5">
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="rounded-lg border border-foreground/[0.08] bg-transparent px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-foreground/[0.15] hover:text-foreground"
              >
                {t.edit}
              </button>
            )}
            <button
              type="button"
              onClick={onApprove}
              className="rounded-lg border border-zinc-300 bg-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-300 dark:border-white/[0.11] dark:bg-[#242429] dark:text-[#e2e2e6] dark:hover:border-white/[0.18] dark:hover:bg-[#2d2d33] dark:hover:text-[#f4f4f6]"
            >
              {t.approve}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
