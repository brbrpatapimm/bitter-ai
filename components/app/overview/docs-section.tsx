"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronRight,
  File,
  FileDiff,
  FileText,
  LayoutGrid,
  Terminal,
} from "lucide-react";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type { DocsSubTab } from "@/components/app/right-panel/types";

const CONTEXT_DOCS_LIMIT = 4;

const NAV_ROW_CLASS =
  "group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left text-[12.5px] font-normal text-foreground/80 transition-colors hover:bg-foreground/[0.055] hover:text-foreground active:bg-foreground/[0.08] focus-visible:outline-none";

const SECTION_CLASS = "border-t border-foreground/[0.06] py-2.5";

const COUNT_PILL_CLASS =
  "rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground/85";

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
    <nav className="space-y-0.5 pb-2.5" aria-label="Workspace navigation">
      <button
        type="button"
        onClick={() => onOpenDiff?.()}
        aria-label="Review"
        className={NAV_ROW_CLASS}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <FileDiff className="size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground/85" />
          <span>Review</span>
          {pendingProposalsCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-emerald-400/85">
              +{pendingProposalsCount}
            </span>
          )}
        </span>
      </button>

      <button
        type="button"
        onClick={() => onOpenFiles?.()}
        aria-label="Files"
        title={modifiedFilesCount > 0 ? `${modifiedFilesCount} modified files` : "Files"}
        className={NAV_ROW_CLASS}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <File className="size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground/85" />
          <span>Files</span>
        </span>
        {modifiedFilesCount > 0 && (
          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/65">
            {modifiedFilesCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => onOpenTerminal?.()}
        aria-label="Terminal"
        className={NAV_ROW_CLASS}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Terminal className="size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground/85" />
          <span>Terminal</span>
        </span>
        {runningTerminal && (
          <span className="size-1.5 rounded-full bg-emerald-400/85" />
        )}
      </button>

      <button
        type="button"
        onClick={() => onOpenDocs?.({ subTab: "session", docId: null })}
        aria-label="Docs"
        title={totalDocsCount > 0 ? `${totalDocsCount} documents` : "Docs"}
        className={NAV_ROW_CLASS}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <FileText className="size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground/85" />
          <span>Docs</span>
        </span>
        {totalDocsCount > 0 && (
          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/65">
            {totalDocsCount}
          </span>
        )}
      </button>

      {hasUiPreview && (
        <button
          type="button"
          onClick={() => onOpenPreview?.()}
          aria-label="Preview"
          className={NAV_ROW_CLASS}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <LayoutGrid className="size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground/85" />
            <span>Preview</span>
          </span>
          {uiPreviewCount > 0 && (
            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/65">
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
  const [open, setOpen] = React.useState(true);
  const sessionDocs = docsSnapshot?.sessionDocs ?? [];
  if (sessionDocs.length === 0) return null;

  return (
    <section className={SECTION_CLASS} aria-label="Session docs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span>Artifacts</span>
          <span className={COUNT_PILL_CLASS}>{sessionDocs.length}</span>
        </span>
        {open ? <ChevronDown className="size-3 opacity-70" /> : <ChevronRight className="size-3 opacity-70" />}
      </button>

      {open && (
        <div className="mt-1.5 space-y-0.5">
          {sessionDocs.map((doc) => {
            const isTask = doc.id === "session:task";
            const progress = doc.taskProgress;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDocs?.({ subTab: "session", docId: doc.id })}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left text-[12px] transition-colors hover:bg-foreground/[0.05] active:bg-foreground/[0.075] focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="size-3.5 shrink-0 text-muted-foreground/60" />
                  <span className="truncate text-foreground/80">{doc.name}</span>
                </span>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/65">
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
    <section className={SECTION_CLASS} aria-label="Project and global docs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span>Context Docs</span>
          <span className={COUNT_PILL_CLASS}>{combined.length}</span>
        </span>
        {open ? <ChevronDown className="size-3 opacity-70" /> : <ChevronRight className="size-3 opacity-70" />}
      </button>

      {open && (
        <div className="mt-1.5 space-y-0.5">
          {visible.map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "workspace", docId: doc.id })}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left text-[12px] transition-colors hover:bg-foreground/[0.05] active:bg-foreground/[0.075] focus-visible:outline-none"
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileText className="size-3.5 shrink-0 text-muted-foreground/60" />
                <span className="truncate text-foreground/80">{doc.name}</span>
              </span>
              <span className="shrink-0 text-[10.5px] text-muted-foreground/65">{doc.badge}</span>
            </button>
          ))}
          {(hasMore || canCreate) && (
            <button
              type="button"
              onClick={() => onOpenDocs?.({ subTab: "workspace", docId: null })}
              className="mt-1 text-[11px] text-muted-foreground/75 transition-colors hover:text-foreground/90 focus-visible:outline-none"
            >
              {hasMore ? `See all (${combined.length})` : "Manage docs"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
