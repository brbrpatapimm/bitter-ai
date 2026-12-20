"use client";

import * as React from "react";
import { FolderOpen, GitBranch, Play, Plus, RefreshCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModelSelector } from "@/components/app/model-selector/model-selector";
import type { AvailableModel } from "@/lib/models";
import type {
  EngineeringTaskPriority,
  WorkflowAutonomy,
  WorkflowPreset,
  WorkspaceData,
} from "@/lib/types";
import { PRESET_LABELS } from "./types";
import type { useAgentsHub } from "./use-agents-hub";

type HubState = ReturnType<typeof useAgentsHub>;

interface AgentHubHeaderProps {
  hub: HubState;
  workspaces: WorkspaceData[];
  models: AvailableModel[];
  onSelectWorkspaceFolder?: (workspaceId: string) => Promise<void> | void;
  onOpenModelSettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
}

export function AgentHubHeader({
  hub,
  workspaces,
  models,
  onSelectWorkspaceFolder,
  onOpenModelSettings,
  onOpenCustomProviderSettings,
}: AgentHubHeaderProps) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 px-5 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">Agent Hub</h1>
          <Select value={hub.selectedWsId} onValueChange={hub.setSelectedWsId}>
            <SelectTrigger className="h-7 w-[170px] border-border bg-secondary/40 text-xs">
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((ws) => (
                <SelectItem key={ws.id} value={ws.id} className="text-xs">{ws.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {onSelectWorkspaceFolder && hub.selectedWsId && (
            <button
              type="button"
              onClick={() => void onSelectWorkspaceFolder(hub.selectedWsId)}
              title={
                hub.effectiveLocalCwd
                  ? `Target folder: ${hub.effectiveLocalCwd} (click to change)`
                  : "Click to link a local project folder for this workspace"
              }
              className={cn(
                "inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors",
                hub.currentWorkspace?.local_path
                  ? "border-border/70 bg-secondary/20 text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                  : "border-border bg-secondary/40 text-foreground/85 hover:bg-secondary/70"
              )}
            >
              <FolderOpen className="size-3 shrink-0" />
              <span className="truncate font-mono">{hub.effectiveFolderLabel || "Link folder..."}</span>
            </button>
          )}
          {hub.metrics?.repo.isGitRepo && hub.metrics.repo.branch && (
            <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-secondary/20 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
              <GitBranch className="size-3" />
              {hub.metrics.repo.branch}
              {hub.metrics.repo.activeWorktrees > 0 ? ` · ${hub.metrics.repo.activeWorktrees} wt` : ""}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {models.length > 0 && (
            <ModelSelector
              value={hub.hubModel}
              models={models}
              onChange={hub.handleSelectHubModel}
              onOpenGatewaySettings={onOpenModelSettings}
              onOpenCustomProviderSettings={onOpenCustomProviderSettings}
              side="bottom"
              align="end"
              triggerClassName="h-7 border border-border bg-secondary/40 text-foreground/90 hover:bg-secondary/70"
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void hub.fetchHubState(false)}
            className="h-7 w-7 p-0 text-muted-foreground"
            title="Refresh Agent Hub"
          >
            <RefreshCw className={cn("size-3.5", hub.loading && "animate-spin")} />
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => hub.setComposerMode((m) => (m === "task" ? "none" : "task"))}
            className="h-7 gap-1.5 text-xs"
          >
            <Plus className="size-3.5" />
            New Task
          </Button>
          <Button
            size="sm"
            onClick={() => hub.setComposerMode((m) => (m === "pipeline" ? "none" : "pipeline"))}
            className="h-7 gap-1.5 bg-secondary text-xs text-foreground hover:bg-secondary/80"
          >
            <Play className="size-3" />
            New Pipeline
          </Button>
        </div>
      </div>

      {hub.composerMode !== "none" && (
        <AgentHubComposer
          hub={hub}
          models={models}
          onOpenModelSettings={onOpenModelSettings}
          onOpenCustomProviderSettings={onOpenCustomProviderSettings}
        />
      )}
    </>
  );
}

function AgentHubComposer({
  hub,
  models,
  onOpenModelSettings,
  onOpenCustomProviderSettings,
}: {
  hub: HubState;
  models: AvailableModel[];
  onOpenModelSettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
}) {
  const isPipeline = hub.composerMode === "pipeline";
  return (
    <div className="border-b border-border/70 bg-card/50 px-5 py-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-foreground">
          {isPipeline ? "Launch Multi-Agent Workflow Pipeline" : "Create Engineering Board Task"}
        </span>
        <button
          type="button"
          onClick={() => hub.setComposerMode("none")}
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mt-2.5 grid gap-2">
        <input
          type="text"
          value={hub.draftTitle}
          onChange={(e) => hub.setDraftTitle(e.target.value)}
          placeholder={
            isPipeline
              ? "Pipeline title (optional)..."
              : "Task title (e.g. Fix SQLite lock timeout in prompt queue)..."
          }
          className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
        />
        <textarea
          value={hub.draftPrompt}
          onChange={(e) => hub.setDraftPrompt(e.target.value)}
          rows={2}
          placeholder="Scope, files, acceptance criteria, or instructions..."
          className="rounded-md border border-border bg-background px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={hub.draftPreset} onValueChange={(v) => hub.setDraftPreset(v as WorkflowPreset)}>
              <SelectTrigger className="h-7 w-[205px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(PRESET_LABELS) as WorkflowPreset[]).map((p) => (
                  <SelectItem key={p} value={p} className="text-xs">{PRESET_LABELS[p]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!isPipeline ? (
              <Select value={hub.draftPriority} onValueChange={(v) => hub.setDraftPriority(v as EngineeringTaskPriority)}>
                <SelectTrigger className="h-7 w-[92px] text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="p0" className="text-xs">P0 Urgent</SelectItem>
                  <SelectItem value="p1" className="text-xs">P1 Normal</SelectItem>
                  <SelectItem value="p2" className="text-xs">P2 Low</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <Select value={hub.draftAutonomy} onValueChange={(v) => hub.setDraftAutonomy(v as WorkflowAutonomy)}>
                <SelectTrigger className="h-7 w-[198px] text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="semi_auto" className="text-xs">Semi-Auto (Merge Gate)</SelectItem>
                  <SelectItem value="full_auto" className="text-xs">Full Auto (Auto-Merge)</SelectItem>
                </SelectContent>
              </Select>
            )}
            {isPipeline && models.length > 0 && (
              <ModelSelector
                value={hub.hubModel}
                models={models}
                onChange={hub.handleSelectHubModel}
                onOpenGatewaySettings={onOpenModelSettings}
                onOpenCustomProviderSettings={onOpenCustomProviderSettings}
                side="bottom"
                align="start"
                triggerClassName="h-7 border border-border bg-background text-foreground/90 hover:bg-secondary/60"
              />
            )}
          </div>
          <Button size="sm" disabled={hub.submitting} onClick={() => void hub.handleSubmitComposer()} className="h-7 text-xs">
            {isPipeline ? "Launch Pipeline" : "Add to Board"}
          </Button>
        </div>
      </div>
    </div>
  );
}
