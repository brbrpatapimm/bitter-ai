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

const ROW_CLASS =
  "group flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-all duration-150 hover:bg-foreground/[0.06] active:scale-[0.994] active:bg-foreground/[0.09] focus-visible:outline-none";

const COUNT_PILL_CLASS =
  "rounded-full bg-foreground/[0.07] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground";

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
    <nav className="space-y-0.5 px-2 pb-2.5" aria-label="Workspace navigation">
      <button type="button" onClick={() => onOpenDiff?.()} className={ROW_CLASS}>
        <span className="flex items-center gap-2.5 text-foreground">
          <FileDiff className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          <span>Review</span>
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {pendingProposalsCount > 0 ? `${pendingProposalsCount} pending` : "Clean"}
        </span>
      </button>

      <button type="button" onClick={() => onOpenFiles?.()} className={ROW_CLASS}>
        <span className="flex items-center gap-2.5 text-foreground">
          <FolderOpen className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          <span>Files</span>
        </span>
        {modifiedFilesCount > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {modifiedFilesCount}
          </span>
        )}
      </button>

      <button type="button" onClick={() => onOpenTerminal?.()} className={ROW_CLASS}>
        <span className="flex items-center gap-2.5 text-foreground">
          <Terminal className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          <span>Terminal</span>
        </span>
        {runningTerminal && <span className="size-1.5 rounded-full bg-emerald-500" />}
      </button>

      <button
        type="button"
        onClick={() => onOpenDocs?.({ subTab: "session", docId: null })}
        className={ROW_CLASS}
      >
        <span className="flex items-center gap-2.5 text-foreground">
          <BookOpen className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          <span>Docs</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          {totalDocsCount > 0 && (
            <span className="font-mono tabular-nums">{totalDocsCount}</span>
          )}
          <ChevronRight className="size-3.5 text-muted-foreground/60 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground/80" />
        </span>
      </button>

      {hasUiPreview && (
        <button type="button" onClick={() => onOpenPreview?.()} className={ROW_CLASS}>
          <span className="flex items-center gap-2.5 text-foreground">
            <LayoutGrid className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
            <span>Preview</span>
          </span>
          {uiPreviewCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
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
    <section className="space-y-1.5 px-4 py-3.5" aria-label="Session docs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">Session Docs</span>
          <span className={COUNT_PILL_CLASS}>{sessionDocs.length}</span>
        </div>
        <span className="font-mono text-[10.5px] text-muted-foreground/75">auto-sync</span>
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
              className="w-full space-y-1.5 rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.06] active:bg-foreground/[0.09] focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  {isTask ? (
                    <CheckSquare className="size-3.5 shrink-0 text-emerald-500/90" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-mono text-foreground">{doc.name}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {isTask && progress && progress.total > 0
                    ? `${progress.done}/${progress.total}`
                    : doc.badge}
                </span>
              </div>

              {isTask && (
                <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/[0.07]">
                  <div
                    data-testid="task-progress-bar"
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300 ease-out"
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
    <section className="space-y-1.5 px-4 py-3.5" aria-label="Project and global docs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">Project &amp; Global</span>
          <span className={COUNT_PILL_CLASS}>{combined.length}</span>
        </div>
        {(hasMore || combined.length > 0) && (
          <button
            type="button"
            onClick={() => onOpenDocs?.({ subTab: "workspace", docId: null })}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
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
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left text-xs transition-colors hover:bg-foreground/[0.06] active:bg-foreground/[0.09] focus-visible:outline-none"
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono text-foreground">{doc.name}</span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{doc.badge}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
