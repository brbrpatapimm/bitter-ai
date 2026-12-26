"use client";

import * as React from "react";
import {
  buildPathDisplay,
  type IntelligenceSnapshot,
  type LiveContextStats,
  type LiveIntelligenceEvent,
  type OverviewActivitySummary,
  type OverviewModifiedFile,
  type OverviewPanelProps,
  type OverviewSubagentItem,
  type OverviewUploadItem,
  type WorkspaceHealthSnapshot,
} from "./overview/types";
import { OverviewGitChanges } from "./overview/workspace-header";
import {
  OverviewContextDocsSection,
  OverviewNavSection,
  OverviewSessionDocsSection,
} from "./overview/docs-section";
import {
  OverviewModifiedFilesSection,
  OverviewSkillsSection,
  OverviewSubagentsSection,
} from "./overview/subagents-and-files";
import { OverviewActivitySection } from "./overview/activity-section";
import { OverviewIntelligenceSection } from "./overview/intelligence-section";

export { buildPathDisplay };
export type {
  OverviewActivitySummary,
  OverviewModifiedFile,
  OverviewUploadItem,
  OverviewSubagentItem,
  LiveContextStats,
  LiveIntelligenceEvent,
};

export function OverviewPanel({
  modifiedFiles,
  skillsUsed,
  subagents = [],
  activity = null,
  localCwd,
  workspaceId,
  pendingProposalsCount = 0,
  runningTerminal = false,
  hasUiPreview = false,
  uiPreviewCount = 0,
  docsSnapshot = null,
  liveContextStats = null,
  liveIntelligenceEvents = [],
  onSelectModifiedFile,
  onQuickPrompt,
  onOpenFiles,
  onOpenDiff,
  onOpenTerminal,
  onOpenPreview,
  onOpenDocs,
  onStopStreaming,
}: OverviewPanelProps) {
  const [health, setHealth] = React.useState<WorkspaceHealthSnapshot | null>(null);
  const [intel, setIntel] = React.useState<IntelligenceSnapshot | null>(null);
  const [deletingRuleId, setDeletingRuleId] = React.useState<string | null>(null);
  const [trimmingRam, setTrimmingRam] = React.useState(false);
  const [togglingPrivacy, setTogglingPrivacy] = React.useState(false);

  const fetchIntel = React.useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (localCwd) qs.set("cwd", localCwd);
      if (workspaceId) qs.set("workspaceId", workspaceId);
      const res = await fetch(`/api/intelligence?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as IntelligenceSnapshot;
      if (data?.ok) setIntel(data);
    } catch {
      // Non-fatal
    }
  }, [localCwd, workspaceId]);

  const fetchHealth = React.useCallback(async () => {
    if (!localCwd) {
      setHealth(null);
      return;
    }
    try {
      const res = await fetch(`/api/local/workspace-health?cwd=${encodeURIComponent(localCwd)}`, {
        cache: "no-store",
      });
      setHealth(res.ok ? ((await res.json()) as WorkspaceHealthSnapshot) : null);
    } catch {
      setHealth(null);
    }
  }, [localCwd]);

  React.useEffect(() => {
    void fetchIntel();
  }, [fetchIntel]);
  React.useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const handleDeleteRule = async (ruleId: string) => {
    setDeletingRuleId(ruleId);
    try {
      const res = await fetch(`/api/intelligence?id=${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setIntel((prev) =>
          prev ? { ...prev, repoRules: prev.repoRules.filter((r) => r.id !== ruleId) } : prev
        );
      }
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleTrimRam = async () => {
    setTrimmingRam(true);
    try {
      await fetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "trim_memory" }),
      });
      await fetchIntel();
    } finally {
      setTrimmingRam(false);
    }
  };

  const handleTogglePrivacyMode = async () => {
    if (!intel?.localLlm) return;
    setTogglingPrivacy(true);
    try {
      await fetch("/api/local-llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localOnlyPrivacyMode: !intel.localLlm.localOnlyPrivacyMode,
        }),
      });
      await fetchIntel();
    } finally {
      setTogglingPrivacy(false);
    }
  };

  const totalDocsCount =
    (docsSnapshot?.sessionDocs.length ?? 0) +
    (docsSnapshot?.projectDocs.length ?? 0) +
    (docsSnapshot?.globalDocs.length ?? 0);

  const taskDoc = docsSnapshot?.sessionDocs.find((d) => d.id === "session:task");
  const taskProgress = taskDoc?.taskProgress && taskDoc.taskProgress.total > 0 ? taskDoc.taskProgress : null;

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
      <div className="bitter-thin-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3.5 pb-4">
        <OverviewNavSection
          pendingProposalsCount={pendingProposalsCount}
          modifiedFilesCount={modifiedFiles.length}
          runningTerminal={runningTerminal}
          totalDocsCount={totalDocsCount}
          hasUiPreview={hasUiPreview}
          uiPreviewCount={uiPreviewCount}
          onOpenDiff={onOpenDiff}
          onOpenFiles={onOpenFiles}
          onOpenTerminal={onOpenTerminal}
          onOpenDocs={onOpenDocs}
          onOpenPreview={onOpenPreview}
        />

        {activity && (
          <OverviewActivitySection
            activity={activity}
            compact
            taskProgress={taskProgress}
            onQuickVerify={
              onQuickPrompt
                ? () => onQuickPrompt("Verify the workspace and run the relevant checks or tests.")
                : undefined
            }
            onStopStreaming={onStopStreaming}
          />
        )}

        <OverviewModifiedFilesSection
          modifiedFiles={modifiedFiles}
          onSelectModifiedFile={onSelectModifiedFile}
        />

        <OverviewSubagentsSection subagents={subagents} />

        <OverviewSessionDocsSection docsSnapshot={docsSnapshot} onOpenDocs={onOpenDocs} />

        <OverviewContextDocsSection docsSnapshot={docsSnapshot} onOpenDocs={onOpenDocs} />

        <OverviewSkillsSection skillsUsed={skillsUsed} />

        <OverviewIntelligenceSection
          intel={intel}
          liveContextStats={liveContextStats}
          liveIntelligenceEvents={liveIntelligenceEvents}
          deletingRuleId={deletingRuleId}
          trimmingRam={trimmingRam}
          togglingPrivacy={togglingPrivacy}
          onRefreshIntel={() => void fetchIntel()}
          onDeleteRule={(id) => void handleDeleteRule(id)}
          onTrimRam={() => void handleTrimRam()}
          onTogglePrivacyMode={() => void handleTogglePrivacyMode()}
          onQuickPrompt={onQuickPrompt}
        />

        {Array.isArray(health?.changedFiles) && health.changedFiles.length > 0 && (
          <OverviewGitChanges
            changedFiles={health.changedFiles}
            dirtyCount={health.dirtyCount ?? 0}
          />
        )}
      </div>
    </div>
  );
}
