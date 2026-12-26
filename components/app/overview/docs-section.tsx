"use client";

import * as React from "react";
import {
  BookOpen,
  CheckSquare,
  ChevronRight,
  FileDiff,
  FileText,
  FolderOpen,
  LayoutGrid,
  Terminal,
} from "lucide-react";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type { DocsSubTab } from "@/components/app/right-panel/types";

const CONTEXT_DOCS_LIMIT = 4;

const TILE_CLASS =
  "group flex min-w-0 flex-col justify-between gap-2 rounded-2xl bg-foreground/[0.032] px-3 py-2.5 text-left transition-all duration-150 hover:bg-foreground/[0.06] active:scale-[0.99] focus-visible:outline-none";

const SECTION_CARD_CLASS = "space-y-1.5 rounded-2xl bg-foreground/[0.028] px-3 py-2.5";

const COUNT_PILL_CLASS =
  "rounded-full bg-foreground/[0.06] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground/80";

export function OverviewNavSection({
  pendingProposalsCount = 0,
  modifiedFilesCount = 0,
  runningTerminal = false,
  totalDocsCount = 0,
  hasUiPreview = false,
  uiPreviewCount = 0,
  onOpenDiff,
  onOpenFiles,
  onOpenTerminal,
  onOpenDocs,
  onOpenPreview,
}: {
  pendingProposalsCount?: number;
  modifiedFilesCount?: number;
  runningTerminal?: boolean;
  totalDocsCount?: number;
  hasUiPreview?: boolean;
  uiPreviewCount?: number;
  onOpenDiff?: () => void;
  onOpenFiles?: () => void;
  onOpenTerminal?: () => void;
  onOpenDocs?: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
  onOpenPreview?: () => void;
}) {
  return (
    <nav className="space-y-1.5" aria-label="Workspace navigation">
      <div className="grid grid-cols-2 gap-1.5">
        <button type="button" onClick={() => onOpenDiff?.()} className={TILE_CLASS}>
          <span className="flex w-full items-center justify-between gap-1">
            <FileDiff className="size-3.5 shrink-0 text-muted-foreground/80 transition-colors group-hover:text-foreground/85" />
            <span className="truncate font-mono text-[10px] tabular-nums text-muted-foreground/75">
              {pendingProposalsCount > 0 ? `${pendingProposalsCount}` : "Clean"}
            </span>
          </span>
          <span className="text-[12px] font-medium text-foreground/85 transition-colors group-hover:text-foreground">
            Review
          </span>
        </button>

        <button type="button" onClick={() => onOpenFiles?.()} className={TILE_CLASS}>
          <span className="flex w-full items-center justify-between gap-1">
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground/80 transition-colors group-hover:text-foreground/85" />
            {modifiedFilesCount > 0 && (
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground/75">
                {modifiedFilesCount}
              </span>
            )}
          </span>
          <span className="text-[12px] font-medium text-foreground/85 transition-colors group-hover:text-foreground">
            Files
          </span>
        </button>

        <button type="button" onClick={() => onOpenTerminal?.()} className={TILE_CLASS}>
          <span className="flex w-full items-center justify-between gap-1">
            <Terminal className="size-3.5 shrink-0 text-muted-foreground/80 transition-colors group-hover:text-foreground/85" />
            {runningTerminal && <span className="size-1.5 rounded-full bg-emerald-400/80" />}
          </span>
          <span className="text-[12px] font-medium text-foreground/85 transition-colors group-hover:text-foreground">
            Terminal
          </span>
        </button>

        <button
          type="button"
          onClick={() => onOpenDocs?.({ subTab: "session", docId: null })}
          className={TILE_CLASS}
        >
          <span className="flex w-full items-center justify-between gap-1">
            <BookOpen className="size-3.5 shrink-0 text-muted-foreground/80 transition-colors group-hover:text-foreground/85" />
            <span className="inline-flex items-center gap-0.5 font-mono text-[10px] tabular-nums text-muted-foreground/75">
              {totalDocsCount > 0 ? totalDocsCount : null}
              <ChevronRight className="size-3 text-muted-foreground/55 transition-transform duration-150 group-hover:translate-x-0.5" />
            </span>
          </span>
          <span className="text-[12px] font-medium text-foreground/85 transition-colors group-hover:text-foreground">
            Docs
          </span>
        </button>
      </div>

      {hasUiPreview && (
        <button
          type="button"
          onClick={() => onOpenPreview?.()}
          className="group flex w-full items-center justify-between gap-2 rounded-2xl bg-foreground/[0.032] px-3 py-2 text-left text-[12px] transition-all duration-150 hover:bg-foreground/[0.06] active:scale-[0.99] focus-visible:outline-none"
        >
          <span className="flex items-center gap-2 text-foreground/85 group-hover:text-foreground">
            <LayoutGrid className="size-3.5 shrink-0 text-muted-foreground/80" />
            <span className="font-medium">Preview</span>
          </span>
          {uiPreviewCount > 0 && (
            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
              {uiPreviewCount}
            </span>
          )}
        </button>
      )}
    </nav>
  );
}

export function OverviewSessionDocsSection({
  docsSnapshot,
  onOpenDocs,
}: {
  docsSnapshot?: DocsSnapshot | null;
  onOpenDocs?: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
}) {
  const sessionDocs = docsSnapshot?.sessionDocs ?? [];
  if (sessionDocs.length === 0) return null;

  return (
    <section className={SECTION_CARD_CLASS} aria-label="Session docs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground/85">Session Docs</span>
          <span className={COUNT_PILL_CLASS}>{sessionDocs.length}</span>
        </div>
        <span className="font-mono text-[10px] text-muted-foreground/60">auto-sync</span>
      </div>

      <div className="space-y-0.5">
        {sessionDocs.map((doc) => {
          const isTask = doc.id === "session:task";
          const progress = doc.taskProgress;
          return (
            <button
              key={doc.id}
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "session", docId: doc.id })}
              className="w-full space-y-1.5 rounded-xl px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.045] active:bg-foreground/[0.07] focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="flex min-w-0 items-center gap-2">
                  {isTask ? (
                    <CheckSquare className="size-3.5 shrink-0 text-emerald-400/75" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground/70" />
                  )}
                  <span className="truncate font-mono text-foreground/85">{doc.name}</span>
                </span>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
                  {isTask && progress && progress.total > 0
                    ? `${progress.done}/${progress.total}`
                    : doc.badge}
                </span>
              </div>

              {isTask && (
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                  <div
                    data-testid="task-progress-bar"
                    className="h-full rounded-full bg-emerald-400/65 transition-all duration-300 ease-out"
                    style={{ width: `${progress?.pct ?? 0}%` }}
                  />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function OverviewContextDocsSection({
  docsSnapshot,
  onOpenDocs,
}: {
  docsSnapshot?: DocsSnapshot | null;
  onOpenDocs?: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
}) {
  const combined = React.useMemo(
    () => [...(docsSnapshot?.projectDocs ?? []), ...(docsSnapshot?.globalDocs ?? [])],
    [docsSnapshot]
  );
  const canCreate = Boolean(docsSnapshot?.canCreateBitterMd);

  if (combined.length === 0 && !canCreate) return null;

  const visible = combined.slice(0, CONTEXT_DOCS_LIMIT);
  const hasMore = combined.length > CONTEXT_DOCS_LIMIT;

  return (
    <section className={SECTION_CARD_CLASS} aria-label="Project and global docs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground/85">Project &amp; Global</span>
          <span className={COUNT_PILL_CLASS}>{combined.length}</span>
        </div>
        {(hasMore || combined.length > 0) && (
          <button
            type="button"
            onClick={() => onOpenDocs?.({ subTab: "workspace", docId: null })}
            className="rounded-full px-2 py-0.5 text-[10.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground/85 focus-visible:outline-none"
          >
            {hasMore ? `See all (${combined.length})` : "See all"}
          </button>
        )}
      </div>

      {visible.length > 0 && (
        <div className="space-y-0.5">
          {visible.map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "workspace", docId: doc.id })}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 -mx-2 text-left text-[11.5px] transition-colors hover:bg-foreground/[0.045] active:bg-foreground/[0.07] focus-visible:outline-none"
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileText className="size-3.5 shrink-0 text-muted-foreground/70" />
                <span className="truncate font-mono text-foreground/85">{doc.name}</span>
              </span>
              <span className="shrink-0 text-[10.5px] text-muted-foreground/70">{doc.badge}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
