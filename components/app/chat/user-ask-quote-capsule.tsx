"use client";

import * as React from "react";
import { ChevronDown, CornerDownRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { looksLikeCodeSnippet } from "./chat-helpers";

export function UserAskQuoteCapsule({ quote }: { quote: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const nonEmptyLines = React.useMemo(
    () => quote.split("\n").map((l) => l.trim()).filter(Boolean),
    [quote]
  );
  const firstLine = nonEmptyLines[0] || quote.replace(/\s+/g, " ").trim();
  const lineCount = nonEmptyLines.length;
  const isCode = React.useMemo(() => looksLikeCodeSnippet(quote), [quote]);
  const isExpandable = lineCount > 1 || firstLine.length > 56;

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => {
          if (isExpandable) setExpanded((prev) => !prev);
        }}
        title={isExpandable ? (expanded ? "Sembunyikan kutipan" : "Klik untuk lihat kutipan lengkap") : quote}
        className={cn(
          "inline-flex max-w-full items-center gap-1.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.045] px-2.5 py-0.5 text-left text-[11.5px] leading-snug text-muted-foreground transition-colors",
          isExpandable
            ? "cursor-pointer hover:border-foreground/[0.16] hover:text-foreground"
            : "cursor-default"
        )}
      >
        <CornerDownRight className="size-3 shrink-0 opacity-70" />
        <span className={cn("min-w-0 max-w-[340px] truncate", isCode && "font-mono text-[11px]")}>
          {firstLine}
        </span>
        {lineCount > 1 && (
          <span className="shrink-0 font-mono text-[10px] opacity-60">
            · {lineCount} lines
          </span>
        )}
        {isExpandable && (
          <ChevronDown
            className={cn(
              "size-3 shrink-0 opacity-55 transition-transform duration-150",
              expanded && "rotate-180"
            )}
          />
        )}
      </button>
      {expanded && isExpandable && (
        <div
          className={cn(
            "rounded-lg border border-foreground/[0.07] bg-background/55 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
            isCode && "font-mono text-[11px]"
          )}
        >
          {quote}
        </div>
      )}
    </div>
  );
}
