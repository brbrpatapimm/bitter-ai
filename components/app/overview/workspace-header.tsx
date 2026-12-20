"use client";

import * as React from "react";
import {
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getFolderLabel, type WorkspaceHealthSnapshot } from "./types";

function WorkspaceMetaBadges({
  health,
  dirtyCount,
  loadingHealth,
  modifiedCount,
  skillsCount,
}: {
  health: WorkspaceHealthSnapshot | null;
  dirtyCount: number;
  loadingHealth: boolean;
  modifiedCount: number;
  skillsCount: number;
}) {
  if (!health?.available) {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="text-[11px] text-muted-foreground">
          {loadingHealth ? "Checking workspace…" : `${modifiedCount} modified · ${skillsCount} skills`}
        </span>
      </div>
    );
  }
  const pills = [
    dirtyCount === 0 ? "Clean" : `${dirtyCount} dirty`,
    ...(health.packageManager ? [health.packageManager] : []),
    ...(health.languages?.slice(0, 2) ?? []),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
      {health.branch && (
        <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-secondary/70 px-2 py-0.5 font-mono text-[10.5px] text-foreground/90">
          <GitBranch className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{health.branch}</span>
        </span>
      )}
      {pills.map((label) => (
        <span key={label} className="rounded-md bg-secondary/50 px-2 py-0.5 text-[10.5px]">{label}</span>
      ))}
    </div>
  );
}

export function OverviewWorkspaceHeader({
  health,
  localCwd,
  loadingHealth,
  modifiedCount,
  skillsCount,
  onRefreshHealth,
}: {
  health: WorkspaceHealthSnapshot | null;
  localCwd?: string | null;
  loadingHealth: boolean;
  modifiedCount: number;
  skillsCount: number;
  onRefreshHealth: () => void;
}) {
  const cwdPath = health?.cwd || localCwd;
  const folderName = getFolderLabel(cwdPath);
  const dirtyCount = health?.dirtyCount ?? 0;
  const dotColor = !health?.available
    ? "bg-muted-foreground/50"
    : dirtyCount === 0
      ? "bg-emerald-400/90"
      : "bg-amber-400/90";

  return (
    <section className="space-y-2.5 px-4 py-3.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", dotColor)} />
          <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-foreground" title={cwdPath || undefined}>
            {folderName}
          </span>
        </div>
        {localCwd && (
          <button
            type="button"
            onClick={onRefreshHealth}
            disabled={loadingHealth}
            title="Refresh workspace status"
            aria-label="Refresh workspace status"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-45"
          >
            <RefreshCw className={cn("size-3.5", loadingHealth && "animate-spin")} />
          </button>
        )}
      </div>

      <WorkspaceMetaBadges
        health={health}
        dirtyCount={dirtyCount}
        loadingHealth={loadingHealth}
        modifiedCount={modifiedCount}
        skillsCount={skillsCount}
      />

      {health?.lastCommit && (
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground/85" title={health.lastCommit}>
          <GitCommitHorizontal className="size-3 shrink-0" />
          <span className="truncate">{health.lastCommit}</span>
        </div>
      )}
    </section>
  );
}

export function OverviewQuickActions({
  onQuickPrompt,
  onInsertPrompt,
  onOpenFiles,
}: {
  onQuickPrompt?: (prompt: string) => void;
  onInsertPrompt?: (prompt: string) => void;
  onOpenFiles?: () => void;
}) {
  const btnCls =
    "flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 text-left text-xs font-medium text-foreground/90 transition-all duration-150 hover:border-border hover:bg-secondary/80 hover:text-foreground disabled:opacity-45";
  return (
    <section className="px-4 py-3.5">
      <div className="mb-2 text-[11px] font-medium text-muted-foreground">Quick actions</div>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onQuickPrompt?.("Verify the workspace and run the relevant checks or tests.")}
          disabled={!onQuickPrompt}
          className={btnCls}
        >
          <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">Verify</span>
        </button>
        <button
          type="button"
          onClick={() => onQuickPrompt?.("Review current git diff and highlight potential issues.")}
          disabled={!onQuickPrompt}
          className={btnCls}
        >
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">Review Diff</span>
        </button>
        <button
          type="button"
          onClick={() => onInsertPrompt?.("/control-device ")}
          disabled={!onInsertPrompt}
          className={btnCls}
        >
          <MonitorSmartphone className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">Control PC</span>
        </button>
        <button type="button" onClick={() => onOpenFiles?.()} disabled={!onOpenFiles} className={btnCls}>
          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">Files</span>
        </button>
      </div>
    </section>
  );
}

export function OverviewGitChanges({ changedFiles, dirtyCount }: { changedFiles: string[]; dirtyCount: number }) {
  return (
    <section className="px-4 py-3.5">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">Git changes</span>
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{dirtyCount}</span>
      </div>
      <div className="space-y-0.5">
        {changedFiles.slice(0, 5).map((filePath) => (
          <div key={filePath} className="truncate rounded px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground" title={filePath}>
            {filePath}
          </div>
        ))}
        {dirtyCount > 5 && (
          <div className="px-1.5 pt-0.5 text-[10.5px] text-muted-foreground/75">+{dirtyCount - 5} more files</div>
        )}
      </div>
    </section>
  );
}
