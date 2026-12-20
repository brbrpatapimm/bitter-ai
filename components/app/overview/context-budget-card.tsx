"use client";

import * as React from "react";
import { Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LiveContextStats } from "./types";

export function ContextBudgetCard({
  liveContextStats,
  onQuickPrompt,
}: {
  liveContextStats: LiveContextStats | null;
  onQuickPrompt?: (prompt: string) => void;
}) {
  const barColor =
    liveContextStats?.level === "critical"
      ? "bg-red-500"
      : liveContextStats?.level === "warm"
        ? "bg-amber-500"
        : "bg-emerald-500/80";

  return (
    <div className="space-y-1.5 rounded-lg border border-border/60 bg-secondary/20 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Context budget</span>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10.5px] tabular-nums text-foreground/85">
            {liveContextStats
              ? `${liveContextStats.usagePct}% (${(liveContextStats.estTokens / 1000).toFixed(1)}k)`
              : "Ready"}
          </span>
          {onQuickPrompt && (
            <button
              type="button"
              onClick={() => onQuickPrompt("/compact")}
              className="inline-flex items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[10px] font-medium text-foreground/85 transition-colors hover:bg-secondary"
              title="Compact long session context (/compact)"
            >
              <Minimize2 className="size-2.5" />
              Compact
            </button>
          )}
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        <div
          className={cn("h-full rounded-full transition-all duration-300", barColor)}
          style={{ width: `${Math.max(4, liveContextStats?.usagePct ?? 4)}%` }}
        />
      </div>
    </div>
  );
}
