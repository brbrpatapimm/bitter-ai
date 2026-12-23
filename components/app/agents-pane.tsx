"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { AgentHubDeck } from "@/components/app/agent-hub-deck";
import { AgentHubReview } from "@/components/app/agent-hub-review";
import type { AgentsPaneProps, HubSection } from "./agents/types";
import { useAgentsHub } from "./agents/use-agents-hub";
import { AgentHubHeader } from "./agents/hub-header";
import { AgentHubOverview } from "./agents/hub-overview";
import { AgentHubBoard } from "./agents/hub-board";
import { AgentHubBackground, AgentHubMetrics } from "./agents/hub-metrics-and-bg";
import { AgentHubActionsInbox } from "./agents/hub-actions-inbox";
import { AgentHubSkillsRollout } from "./agents/hub-skills-rollout";
import { DecisionTimelinePanel } from "./overview/decision-timeline-panel";
import { HubInteractiveBoard } from "./agents/hub-interactive-board";
import { HubUsageDashboard } from "./agents/hub-usage-dashboard";

export function AgentsPane({
  sessions,
  workspaces,
  activeWorkspaceId,
  defaultLocalCwd = null,
  models = [],
  selectedModel = "smartest",
  onSelectWorkspaceFolder,
  onOpenModelSettings,
  onOpenCustomProviderSettings,
  onLaunchBackgroundAgent,
  onOpenSession,
  onStopSession,
  onDismissSession,
  onMergeWorktree,
  onDiscardWorktree,
}: AgentsPaneProps) {
  const hub = useAgentsHub({ workspaces, activeWorkspaceId, defaultLocalCwd, selectedModel });

  const tabs: Array<{ id: HubSection; label: string; count?: number; amber?: boolean }> = [
    { id: "overview", label: "Overview", count: hub.runs.length },
    { id: "board", label: "Board", count: hub.tasks.length },
    { id: "deps", label: "Dependencies" },
    { id: "timeline", label: "Timeline" },
    { id: "review", label: "Review", count: hub.pendingReviewCount, amber: true },
    { id: "inbox", label: "Actions" },
    { id: "skills", label: "Skills" },
    { id: "metrics", label: "Metrics" },
    { id: "background", label: "Background", count: sessions.length },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <AgentHubHeader
        hub={hub}
        workspaces={workspaces}
        models={models}
        onSelectWorkspaceFolder={onSelectWorkspaceFolder}
        onOpenModelSettings={onOpenModelSettings}
        onOpenCustomProviderSettings={onOpenCustomProviderSettings}
      />

      <SmoothScrollArea className="flex-1 min-h-0">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-4">
          {hub.loadError && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
              <span>{hub.loadError}</span>
              <button type="button" onClick={() => void hub.fetchHubState(false)} className="underline underline-offset-2">
                Retry
              </button>
            </div>
          )}

          <AgentHubDeck
            run={hub.heroRun}
            busyRunIds={hub.busyRunIds}
            onApproveMerge={(id) => void hub.postHubAction({ action: "approve_merge", runId: id }, id)}
            onRequestChanges={(id, fb) => hub.postHubAction({ action: "request_changes", runId: id, feedback: fb }, id)}
            onDiscard={(id) => void hub.postHubAction({ action: "discard_workflow", runId: id }, id)}
            onDelete={(id) => void hub.postHubAction({ action: "delete_workflow", runId: id }, id)}
            onStop={(id) => void hub.postHubAction({ action: "stop_workflow", runId: id }, id)}
            onConvertAuditToTasks={(id) => void hub.postHubAction({ action: "convert_audit_to_tasks", runId: id }, id)}
            onOpenNewPipeline={() => hub.setComposerMode("pipeline")}
            onOpenReviewTab={() => hub.setSection("review")}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
            <div className="inline-flex rounded-lg border border-border bg-card/50 p-0.5">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => hub.setSection(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    hub.section === tab.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === "number" && tab.count > 0 && (
                    <span
                      className={cn(
                        "rounded px-1 font-mono text-[10px]",
                        tab.amber ? "bg-[#d6b277]/15 text-[#d6b277]" : "bg-background/70 text-muted-foreground"
                      )}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
              {hub.runningCount > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[#8fa9c7]">
                  <Loader2 className="size-3 animate-spin" />
                  {hub.runningCount} active
                </span>
              )}
              <span>7d success: {hub.metrics?.agent.turnSuccessRate ?? 100}%</span>
            </div>
          </div>

          {hub.section === "overview" && (
            <AgentHubOverview
              runs={hub.runs}
              tasks={hub.tasks}
              heroRunId={hub.heroRun?.id ?? null}
              metrics={hub.metrics}
              pendingReviewCount={hub.pendingReviewCount}
              busyRunIds={hub.busyRunIds}
              onSelectRun={hub.setSelectedRunId}
              onOpenSection={hub.setSection}
              onRunTask={(t) =>
                void hub.postHubAction({ action: "run_workflow", taskId: t.id, preset: t.workflowPreset }, t.id)
              }
            />
          )}

          {hub.section === "board" && (
            <AgentHubBoard
              tasks={hub.tasks}
              runs={hub.runs}
              busyRunIds={hub.busyRunIds}
              onDeleteTask={(id) => void hub.postHubAction({ action: "delete_task", id })}
              onRunTask={(t) =>
                void hub.postHubAction({ action: "run_workflow", taskId: t.id, preset: t.workflowPreset }, t.id)
              }
              onOpenReview={(runId) => {
                hub.setSelectedRunId(runId);
                hub.setSection("review");
              }}
            />
          )}

          {hub.section === "review" && (
            <AgentHubReview
              runs={hub.runs}
              busyRunIds={hub.busyRunIds}
              onApproveMerge={(id) => void hub.postHubAction({ action: "approve_merge", runId: id }, id)}
              onRequestChanges={(id, fb) => hub.postHubAction({ action: "request_changes", runId: id, feedback: fb }, id)}
              onDiscard={(id) => void hub.postHubAction({ action: "discard_workflow", runId: id }, id)}
              onConvertAuditToTasks={(id) => void hub.postHubAction({ action: "convert_audit_to_tasks", runId: id }, id)}
            />
          )}

          {hub.section === "inbox" && (
            <AgentHubActionsInbox workspaceRoot={hub.effectiveLocalCwd} />
          )}

          {hub.section === "timeline" && (
            <DecisionTimelinePanel workspaceRoot={hub.effectiveLocalCwd} initialRunId={hub.heroRun?.id ?? null} />
          )}

          {hub.section === "deps" && (
            <HubInteractiveBoard workspaceRoot={hub.effectiveLocalCwd} />
          )}

          {hub.section === "skills" && (
            <AgentHubSkillsRollout workspaceRoot={hub.effectiveLocalCwd} />
          )}

          {hub.section === "metrics" && (
            <div className="space-y-4">
              <AgentHubMetrics
                metrics={hub.metrics}
                onPruneWorktrees={() => void hub.postHubAction({ action: "prune_worktrees" })}
              />
              <HubUsageDashboard workspaceRoot={hub.effectiveLocalCwd} />
            </div>
          )}

          {hub.section === "background" && (
            <AgentHubBackground
              sessions={sessions}
              selectedWsId={hub.selectedWsId}
              onLaunchBackgroundAgent={onLaunchBackgroundAgent}
              onOpenSession={onOpenSession}
              onStopSession={onStopSession}
              onDismissSession={onDismissSession}
              onMergeWorktree={onMergeWorktree}
              onDiscardWorktree={onDiscardWorktree}
            />
          )}
        </div>
      </SmoothScrollArea>
    </div>
  );
}
