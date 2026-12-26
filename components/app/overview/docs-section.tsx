"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  LayoutGrid,
} from "lucide-react";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type { DocsSubTab } from "@/components/app/right-panel/types";

const CONTEXT_DOCS_LIMIT = 4;

const DOCK_BTN_CLASS =
  "relative flex flex-1 items-center justify-center gap-1 rounded-full px-2 py-1.5 text-[10.8px] font-medium text-muted-foreground/85 transition-colors hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none";

const ACC_CARD_CLASS = "rounded-2xl bg-foreground/[0.028] px-3 py-2.5";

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
    <div className="shrink-0 space-y-1.5 pt-1">
      {hasUiPreview && (
        <button
          type="button"
          onClick={() => onOpenPreview?.()}
          className="flex w-full items-center justify-between gap-2 rounded-full bg-foreground/[0.04] px-3.5 py-1.5 text-[11px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none"
        >
          <span className="inline-flex items-center gap-1.5">
            <LayoutGrid className="size-3.5 text-muted-foreground/80" />
            <span>Preview</span>
          </span>
          {uiPreviewCount > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground/75">
              {uiPreviewCount}
            </span>
          )}
        </button>
      )}

      <nav
        className="grid grid-cols-4 gap-0.5 rounded-full bg-foreground/[0.035] p-1"
        aria-label="Workspace navigation"
      >
        <button
          type="button"
          onClick={() => onOpenDiff?.()}
          aria-label="Review"
          className={DOCK_BTN_CLASS}
        >
          <span>Review</span>
          {pendingProposalsCount > 0 && (
            <span className="size-1.5 rounded-full bg-amber-300/85" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onOpenFiles?.()}
          aria-label="Files"
          title={modifiedFilesCount > 0 ? `${modifiedFilesCount} modified files` : "Files"}
          className={DOCK_BTN_CLASS}
        >
          <span>Files</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenTerminal?.()}
          aria-label="Terminal"
          className={DOCK_BTN_CLASS}
        >
          <span>Term</span>
          {runningTerminal && (
            <span className="size-1.5 rounded-full bg-emerald-400/80" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onOpenDocs?.({ subTab: "session", docId: null })}
          aria-label="Docs"
          title={totalDocsCount > 0 ? `${totalDocsCount} documents` : "Docs"}
          className={DOCK_BTN_CLASS}
        >
          <span>Docs</span>
        </button>
      </nav>
    </div>
  );
}

export function OverviewSessionDocsSection({
  docsSnapshot,
  onOpenDocs,
}: {
  docsSnapshot?: DocsSnapshot | null;
  onOpenDocs?: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
}) {
  const [open, setOpen] = React.useState(true);
  const sessionDocs = docsSnapshot?.sessionDocs ?? [];
  if (sessionDocs.length === 0) return null;

  return (
    <section className={ACC_CARD_CLASS} aria-label="Session docs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none"
      >
        <span className="font-medium">Docs</span>
        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
          <span>{sessionDocs.length}</span>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
      </button>

      {open && (
        <div className="mt-2 space-y-0.5 border-t border-foreground/[0.045] pt-2">
          {sessionDocs.map((doc) => {
            const isTask = doc.id === "session:task";
            const progress = doc.taskProgress;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDocs?.({ subTab: "session", docId: doc.id })}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 -mx-2 text-left text-[11.5px] transition-colors hover:bg-foreground/[0.045] active:bg-foreground/[0.07] focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="size-3.5 shrink-0 text-muted-foreground/65" />
                  <span className="truncate font-mono text-foreground/80">{doc.name}</span>
                </span>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
                  {isTask && progress && progress.total > 0
                    ? `${progress.done}/${progress.total}`
                    : doc.badge}
                </span>
              </button>
            );
          })}
        </div>
      )}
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
  const [open, setOpen] = React.useState(false);
  const combined = React.useMemo(
    () => [...(docsSnapshot?.projectDocs ?? []), ...(docsSnapshot?.globalDocs ?? [])],
    [docsSnapshot]
  );
  const canCreate = Boolean(docsSnapshot?.canCreateBitterMd);

  if (combined.length === 0 && !canCreate) return null;

  const visible = combined.slice(0, CONTEXT_DOCS_LIMIT);
  const hasMore = combined.length > CONTEXT_DOCS_LIMIT;

  return (
    <section className={ACC_CARD_CLASS} aria-label="Project and global docs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none"
      >
        <span className="font-medium">Context Docs</span>
        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
          <span>{combined.length}</span>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
      </button>

      {open && (
        <div className="mt-2 space-y-0.5 border-t border-foreground/[0.045] pt-2">
          {visible.map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "workspace", docId: doc.id })}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 -mx-2 text-left text-[11.5px] transition-colors hover:bg-foreground/[0.045] active:bg-foreground/[0.07] focus-visible:outline-none"
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileText className="size-3.5 shrink-0 text-muted-foreground/65" />
                <span className="truncate font-mono text-foreground/80">{doc.name}</span>
              </span>
              <span className="shrink-0 text-[10.5px] text-muted-foreground/70">{doc.badge}</span>
            </button>
          ))}
          {(hasMore || canCreate) && (
            <button
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "workspace", docId: null })}
              className="mt-0.5 rounded-full px-2 py-0.5 text-[10.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground/85 focus-visible:outline-none"
            >
              {hasMore ? `See all (${combined.length})` : "Manage docs"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
