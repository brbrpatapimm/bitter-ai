"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  LayoutGrid,
  Maximize2,
  Square,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { springs } from "@/lib/motion";
import { TablerCategoryIcon } from "@/components/ui/tabler-icons";
import type { UiReferenceOption, UiReferenceShowcaseItem } from "@/lib/types";

/**
 * Wraps either a complete HTML document or a standalone HTML+CSS fragment into
 * a clean self-contained document suitable for `<iframe sandbox="allow-scripts" />`.
 */
export function buildUiReferenceSrcDoc(rawHtml: string): string {
  const trimmed = rawHtml.trim();
  if (/^<!doctype\s+html|^<html\b/i.test(trimmed)) {
    return trimmed;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      width: 100%;
      background: #0b0b0e;
      color: #f2f2f5;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    body {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px;
    }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 99px; }
    ::-webkit-scrollbar-track { background: transparent; }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

interface UiReferenceChatCardProps {
  item: UiReferenceShowcaseItem;
  isActiveInPanel?: boolean;
  onOpenPreview: (item: UiReferenceShowcaseItem) => void;
}

/**
 * Minimalist 1-line Obsidian ghost chat trigger card for interactive UI/UX references.
 * Uses official Tabler `category` icon and soft whisper-ghost border matching Bitter AI's visual system.
 */
export const UiReferenceChatCard = React.memo(function UiReferenceChatCard({
  item,
  isActiveInPanel = false,
  onOpenPreview,
}: UiReferenceChatCardProps) {
  return (
    <div
      className={cn(
        "my-3 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors duration-200",
        isActiveInPanel
          ? "border-foreground/[0.15] bg-foreground/[0.032] dark:border-white/[0.12] dark:bg-white/[0.028]"
          : "border-foreground/[0.065] bg-foreground/[0.015] hover:border-foreground/[0.13] hover:bg-foreground/[0.028] dark:border-white/[0.055] dark:bg-white/[0.014] dark:hover:border-white/[0.11] dark:hover:bg-white/[0.026]"
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/[0.06] bg-foreground/[0.028] text-foreground/80 dark:border-white/[0.05] dark:bg-white/[0.025]">
          <TablerCategoryIcon className="size-3.5" />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground/95">
            {item.title}
          </span>
          <span className="shrink-0 text-[11.5px] text-muted-foreground/80">
            · {item.options.length} references
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onOpenPreview(item)}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-foreground/[0.09] bg-foreground/[0.035] px-2.5 text-[11.5px] font-medium text-foreground/90 transition-colors duration-150 hover:border-foreground/[0.18] hover:bg-foreground/[0.08] hover:text-foreground dark:border-white/[0.075] dark:bg-white/[0.03] dark:hover:border-white/[0.15] dark:hover:bg-white/[0.07]"
      >
        <span>{isActiveInPanel ? "Preview Open" : "Open Preview"}</span>
        <ArrowUpRight className="size-3 opacity-75" />
      </button>
    </div>
  );
});

interface UiReferencePreviewPanelProps {
  item: UiReferenceShowcaseItem | null;
  allItems?: UiReferenceShowcaseItem[];
  onSelectItem?: (item: UiReferenceShowcaseItem) => void;
  onPickOption?: (option: UiReferenceOption, index: number, showcaseTitle: string) => void;
  onReviseOption?: (option: UiReferenceOption, index: number, showcaseTitle: string) => void;
}

/**
 * 05 · Side-by-Side Right Panel Live UI Reference Preview Studio + 1-click Fullscreen Gallery.
 */
export function UiReferencePreviewPanel({
  item,
  allItems = [],
  onSelectItem,
  onPickOption,
  onReviseOption,
}: UiReferencePreviewPanelProps) {
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [viewMode, setViewMode] = React.useState<"single" | "grid">("single");
  const [fullscreen, setFullscreen] = React.useState(false);

  React.useEffect(() => {
    setActiveIdx(0);
  }, [item?.id]);

  React.useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  if (!item || item.options.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#f7f7f9] p-6 text-center dark:bg-[#0b0b0e]">
        <div className="flex size-9 items-center justify-center rounded-xl border border-foreground/[0.06] bg-foreground/[0.025] text-muted-foreground dark:border-white/[0.05] dark:bg-white/[0.02]">
          <TablerCategoryIcon className="size-4" />
        </div>
        <p className="text-xs font-medium text-foreground/90">No UI references yet</p>
        <p className="max-w-[240px] text-[11.5px] leading-relaxed text-muted-foreground">
          Minta Bitter AI membuatkan referensi UI/GUI di chat, lalu klik{" "}
          <span className="text-foreground/85">Open Preview</span> untuk melihat dan mengetesnya di sini.
        </p>
      </div>
    );
  }

  const safeIdx = Math.min(activeIdx, item.options.length - 1);
  const activeOption = item.options[safeIdx];

  const handleStep = (delta: number) => {
    setActiveIdx((prev) => (prev + delta + item.options.length) % item.options.length);
  };

  const renderStageBody = (isFull: boolean) => {
    if (viewMode === "grid") {
      return (
        <div
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto p-3",
            "bg-[#f7f7f9] dark:bg-[#0b0b0e]"
          )}
        >
          <div
            aria-hidden
            style={{
              background:
                "radial-gradient(ellipse 68% 62% at 50% 44%, rgba(255,255,255,0.04) 0%, rgba(11,11,14,0) 70%)",
            }}
            className="pointer-events-none fixed inset-0 hidden dark:block"
          />
          <div
            className={cn(
              "relative z-10 grid gap-3",
              isFull ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1"
            )}
          >
            {item.options.map((opt, idx) => {
              const isSelected = idx === safeIdx;
              const numLabel = String(idx + 1).padStart(2, "0");
              return (
                <div
                  key={opt.id}
                  className={cn(
                    "flex flex-col overflow-hidden rounded-xl border bg-card transition-colors dark:bg-[#101013]",
                    isSelected
                      ? "border-foreground/30"
                      : "border-border/80 hover:border-foreground/20 dark:border-white/[0.08]"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2 dark:border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveIdx(idx);
                        setViewMode("single");
                      }}
                      className="flex min-w-0 items-center gap-2 text-left"
                    >
                      <span className="rounded border border-border/80 bg-secondary/50 px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                        {numLabel}
                      </span>
                      <span className="truncate text-xs font-medium text-foreground">
                        {opt.title}
                      </span>
                      {opt.badge && (
                        <span className="shrink-0 rounded-full border border-border/70 bg-secondary/50 px-1.5 py-px text-[9.5px] text-muted-foreground">
                          {opt.badge}
                        </span>
                      )}
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveIdx(idx);
                          setViewMode("single");
                        }}
                        className="rounded-md px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        Focus
                      </button>
                      {onPickOption && (
                        <button
                          type="button"
                          onClick={() => {
                            setFullscreen(false);
                            onPickOption(opt, idx, item.title);
                          }}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-foreground/[0.14] bg-foreground/[0.06] px-2 text-[10.5px] font-medium text-foreground/90 transition-colors hover:border-foreground/[0.26] hover:bg-foreground/[0.12]"
                        >
                          <Check className="size-2.5" />
                          <span>Pilih</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className={cn("w-full bg-[#0b0b0e]", isFull ? "h-[300px]" : "h-[210px]")}>
                    <iframe
                      title={`${item.title} - ${opt.title}`}
                      sandbox="allow-scripts"
                      srcDoc={buildUiReferenceSrcDoc(opt.html)}
                      className="h-full w-full border-0"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f7f7f9] dark:bg-[#0b0b0e]">
        {/* B1 Soft Obsidian Radial Spotlight */}
        <div
          aria-hidden
          style={{
            background:
              "radial-gradient(ellipse 68% 62% at 50% 44%, rgba(255,255,255,0.045) 0%, rgba(11,11,14,0) 70%)",
          }}
          className="pointer-events-none absolute inset-0 hidden dark:block"
        />
        <iframe
          key={`${item.id}-${activeOption.id}`}
          title={`${item.title} - ${activeOption.title}`}
          sandbox="allow-scripts"
          srcDoc={buildUiReferenceSrcDoc(activeOption.html)}
          className="relative z-10 h-full w-full flex-1 border-0 bg-transparent"
        />
      </div>
    );
  };

  const renderFooter = (isFull: boolean) => (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-card px-3 py-2.5 dark:border-white/[0.06] dark:bg-[#101013]">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="rounded border border-border/80 bg-secondary/55 px-1.5 py-px font-mono text-[10px] text-muted-foreground">
            {String(safeIdx + 1).padStart(2, "0")}
          </span>
          <span className="truncate text-xs font-medium text-foreground">
            {activeOption.title}
          </span>
          {activeOption.badge && (
            <span className="shrink-0 rounded-full border border-border/70 bg-secondary/50 px-1.5 py-px text-[9.5px] text-muted-foreground">
              {activeOption.badge}
            </span>
          )}
        </div>
        {activeOption.subtitle && (
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {activeOption.subtitle}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {onReviseOption && (
          <button
            type="button"
            onClick={() => {
              if (isFull) setFullscreen(false);
              onReviseOption(activeOption, safeIdx, item.title);
            }}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-secondary/35 px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <CornerDownRight className="size-3" />
            <span>Revisi</span>
          </button>
        )}
        {onPickOption && (
          <button
            type="button"
            onClick={() => {
              if (isFull) setFullscreen(false);
              onPickOption(activeOption, safeIdx, item.title);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-foreground/[0.15] bg-foreground/[0.07] px-2.5 text-[11px] font-medium text-foreground/95 transition-colors hover:border-foreground/[0.28] hover:bg-foreground/[0.13]"
          >
            <Check className="size-3" />
            <span>Pilih Ini</span>
          </button>
        )}
      </div>
    </div>
  );

  const renderToolbar = (isFull: boolean) => (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-card px-3 py-2 dark:border-white/[0.06] dark:bg-[#101013]">
      <div className="flex min-w-0 items-center gap-1.5">
        {allItems.length > 1 && onSelectItem ? (
          <select
            aria-label="Select UI reference set"
            value={item.id}
            onChange={(e) => {
              const next = allItems.find((x) => x.id === e.target.value);
              if (next) onSelectItem(next);
            }}
            className="max-w-[165px] truncate rounded-md border border-border/80 bg-secondary/40 px-2 py-1 text-[11.5px] font-medium text-foreground outline-none"
          >
            {allItems.map((it) => (
              <option key={it.id} value={it.id}>
                {it.title} ({it.options.length})
              </option>
            ))}
          </select>
        ) : (
          <span className="max-w-[165px] truncate text-[12px] font-medium text-foreground">
            {item.title}
          </span>
        )}

        {/* Option Number Switcher Pills */}
        <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-secondary/30 p-0.5">
          {item.options.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              title={opt.title}
              onClick={() => {
                setActiveIdx(idx);
                setViewMode("single");
              }}
              className={cn(
                "h-5 min-w-[24px] rounded px-1.5 font-mono text-[10px] transition-colors",
                idx === safeIdx && viewMode === "single"
                  ? "bg-foreground/14 font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {String(idx + 1).padStart(2, "0")}
            </button>
          ))}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {viewMode === "single" && item.options.length > 1 && (
          <div className="inline-flex items-center rounded-md border border-border/70 bg-secondary/30 p-0.5">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              aria-label="Previous option"
              title="Previous"
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <ChevronLeft className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => handleStep(1)}
              aria-label="Next option"
              title="Next"
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <ChevronRight className="size-3" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setViewMode((v) => (v === "single" ? "grid" : "single"))}
          title={viewMode === "single" ? "View all in grid" : "Focus single preview"}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-secondary/30 px-2 text-[10.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          {viewMode === "single" ? (
            <>
              <LayoutGrid className="size-3" />
              <span>Grid</span>
            </>
          ) : (
            <>
              <Square className="size-3" />
              <span>Focus</span>
            </>
          )}
        </button>

        {isFull ? (
          <button
            type="button"
            onClick={() => setFullscreen(false)}
            aria-label="Close fullscreen preview"
            title="Close (Esc)"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setFullscreen(true)}
            aria-label="Expand fullscreen preview"
            title="Fullscreen preview"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <Maximize2 className="size-3" />
          </button>
        )}
      </div>
    </div>
  );

  const fullscreenOverlay =
    typeof document !== "undefined"
      ? createPortal(
          <AnimatePresence>
            {fullscreen && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
                onClick={() => setFullscreen(false)}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.975, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 6 }}
                  transition={springs.smooth}
                  onClick={(e) => e.stopPropagation()}
                  className="flex h-[90vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl dark:border-white/[0.09] dark:bg-[#101013]"
                >
                  {renderToolbar(true)}
                  {renderStageBody(true)}
                  {viewMode === "single" && renderFooter(true)}
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )
      : null;

  return (
    <>
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {renderToolbar(false)}
        {renderStageBody(false)}
        {viewMode === "single" && renderFooter(false)}
      </div>
      {fullscreenOverlay}
    </>
  );
}
