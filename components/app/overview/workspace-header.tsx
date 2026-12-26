"use client";

import * as React from "react";
import {
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getFolderLabel, type WorkspaceHealthSnapshot } from "./types";

const GIT_CHANGES_LIMIT = 5;

export function OverviewWorkspaceHeader({
  health,
  localCwd,
  loadingHealth,
  onRefreshHealth,
  onQuickPrompt,
}: {
  health: WorkspaceHealthSnapshot | null;
  localCwd?: string | null;
  loadingHealth: boolean;
  onRefreshHealth: () => void;
  onQuickPrompt?: (prompt: string) => void;
}) {
  const cwdPath = health?.cwd || localCwd;
  if (!cwdPath && !health?.available) return null;

  const folderName = getFolderLabel(cwdPath);
  const dirtyCount = health?.dirtyCount ?? 0;
  const dotColor = !health?.available
    ? "bg-muted-foreground/45"
    : dirtyCount === 0
      ? "bg-emerald-500/90"
      : "bg-amber-400/90";

  return (
    <section className="space-y-2 px-4 py-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-1.5 shrink-0 rounded-full", dotColor)} />
          <span
            className="truncate text-xs font-medium text-foreground"
            title={cwdPath || undefined}
          >
            {folderName}
          </span>
          {health?.branch && (
            <span className="inline-flex max-w-[110px] items-center gap-1 truncate font-mono text-[10.5px] text-muted-foreground">
              <GitBranch className="size-3 shrink-0" />
              <span className="truncate">{health.branch}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onQuickPrompt && (
            <button
              type="button"
              onClick={() =>
                onQuickPrompt("Verify the workspace and run the relevant checks or tests.")
              }
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-[11px] text-foreground transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
            >
              <ShieldCheck className="size-3 text-muted-foreground" />
              <span>Verify</span>
            </button>
          )}
          {localCwd && (
            <button
              type="button"
              onClick={onRefreshHealth}
              disabled={loadingHealth}
              title="Refresh workspace status"
              aria-label="Refresh workspace status"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
            >
              <RefreshCw className={cn("size-3", loadingHealth && "animate-spin")} />
            </button>
          )}
        </div>
      </div>

      {health?.lastCommit && (
        <div
          className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground/80"
          title={health.lastCommit}
        >
          <GitCommitHorizontal className="size-3 shrink-0" />
          <span className="truncate">{health.lastCommit}</span>
        </div>
      )}
    </section>
  );
}

export function OverviewGitChanges({
  changedFiles,
  dirtyCount,
}: {
  changedFiles: string[];
  dirtyCount: number;
}) {
  const [showAll, setShowAll] = React.useState(false);
  const visible = showAll ? changedFiles : changedFiles.slice(0, GIT_CHANGES_LIMIT);

  return (
    <section className="border-t border-foreground/[0.06] py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Git changes</span>
          <span className="rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground/85">
            {dirtyCount}
          </span>
        </div>
        {changedFiles.length > GIT_CHANGES_LIMIT && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            {showAll ? "Show less" : `See all (${changedFiles.length})`}
          </button>
        )}
      </div>
      <div className="space-y-0.5">
        {visible.map((filePath) => (
          <div
            key={filePath}
            className="truncate rounded px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
            title={filePath}
          >
            {filePath}
          </div>
        ))}
        {!showAll && dirtyCount > changedFiles.length && (
          <div className="px-1.5 pt-0.5 text-[10.5px] text-muted-foreground/75">
            +{dirtyCount - changedFiles.length} more files
          </div>
        )}
      </div>
    </section>
  );
}
