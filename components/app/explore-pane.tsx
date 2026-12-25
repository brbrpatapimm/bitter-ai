"use client";

import * as React from "react";
import { AnimatePresence } from "motion/react";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import type {
  CustomTab,
  ExplorePaneProps,
  MarketplaceSkillClient,
  SkillSourceFilter,
} from "./explore/types";
import {
  deriveSkillsViewModel,
  filterMcpServers,
  isMarketplaceSkillInstalled,
  sessionBundleExpandedByUser,
} from "./explore/utils";
import { useMarketplaceState } from "./explore/use-marketplace-state";
import { useSkillsState } from "./explore/use-skills-state";
import { useMcpState } from "./explore/use-mcp-state";
import { ExploreHeader, ExploreSearchToolbar } from "./explore/explore-header";
import { SkillsTabView } from "./explore/skills-tab-view";
import { McpTabView } from "./explore/mcp-tab-view";
import { MarketplaceTabView } from "./explore/marketplace-tab-view";
import { InstallGithubSkillDialog, ViewSkillDialog } from "./explore/skill-dialogs";
import { CreateCustomSkillDialog } from "./explore/create-skill-dialog";
import { ImportMcpJsonDialog, McpServerDialog } from "./explore/mcp-dialogs";

function ExplorePaneImpl({
  workspaceName,
  localCwd,
  userId,
  hasRunningAgents = false,
}: ExplorePaneProps) {
  const userKey = userId || "default";

  const [activeTab, setActiveTab] = React.useState<CustomTab>("skills");
  const [query, setQuery] = React.useState("");
  const [skillFilter, setSkillFilter] = React.useState<SkillSourceFilter>("all");
  const [expandedGroups, setExpandedGroups] = React.useState<Record<string, boolean>>({});
  const [bundleExpanded, setBundleExpanded] = React.useState<boolean>(
    () => sessionBundleExpandedByUser.get(userKey) ?? false
  );
  const [appliesNextRun, setAppliesNextRun] = React.useState(false);

  React.useEffect(() => {
    setBundleExpanded(sessionBundleExpandedByUser.get(userKey) ?? false);
  }, [userKey]);

  const setPerUserBundleExpanded = React.useCallback(
    (next: boolean) => {
      sessionBundleExpandedByUser.set(userKey, next);
      setBundleExpanded(next);
    },
    [userKey]
  );

  const noteAppliesNextRun = React.useCallback(() => {
    if (hasRunningAgents) setAppliesNextRun(true);
  }, [hasRunningAgents]);

  React.useEffect(() => {
    if (!hasRunningAgents) setAppliesNextRun(false);
  }, [hasRunningAgents]);

  const marketplace = useMarketplaceState(activeTab);
  const skillsState = useSkillsState({
    localCwd,
    noteAppliesNextRun,
    setInstallingMarketId: marketplace.setInstallingMarketId,
  });
  const mcpState = useMcpState(localCwd);

  const { loadSkills } = skillsState;
  const { loadMcp } = mcpState;

  React.useEffect(() => {
    void loadSkills();
    void loadMcp();
  }, [loadSkills, loadMcp]);

  const skillsView = React.useMemo(
    () => deriveSkillsViewModel(skillsState.skills, skillsState.builtInAll, skillFilter, query),
    [skillsState.skills, skillsState.builtInAll, skillFilter, query]
  );
  const filteredServers = React.useMemo(
    () => filterMcpServers(mcpState.servers, query),
    [mcpState.servers, query]
  );
  const unimportedDiscovered = React.useMemo(
    () => mcpState.discovered.filter((d) => !d.alreadyImported),
    [mcpState.discovered]
  );

  const hasSearchQuery = query.trim().length > 0;
  const enabledMcpCount = mcpState.servers.filter((s) => s.enabled).length;

  const isSkillInstalled = React.useCallback(
    (item: MarketplaceSkillClient) => isMarketplaceSkillInstalled(skillsState.skills, item),
    [skillsState.skills]
  );

  const openMarketplaceTab = (kind: "skills" | "mcp") => {
    marketplace.setMarketKind(kind);
    setActiveTab("marketplace");
  };

  const handleRefresh = () => {
    void loadSkills();
    void loadMcp();
    if (activeTab === "marketplace") {
      void marketplace.loadMarketplace(marketplace.marketKind, marketplace.marketQuery);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <SmoothScrollArea className="flex-1">
        <div className="mx-auto w-full max-w-[960px] px-6 py-8 md:px-10">
          <ExploreHeader
            workspaceName={workspaceName}
            activeTab={activeTab}
            enabledSkillsCount={skillsView.enabledSkillsCount}
            enabledMcpCount={enabledMcpCount}
            isRefreshing={
              skillsState.loadingSkills || mcpState.loadingMcp || marketplace.marketLoading
            }
            onTabChange={setActiveTab}
            onRefresh={handleRefresh}
          />

          {activeTab !== "marketplace" && (
            <ExploreSearchToolbar
              activeTab={activeTab}
              query={query}
              hasServers={mcpState.servers.length > 0}
              testingAll={mcpState.testingAll}
              onQueryChange={setQuery}
              onOpenMarketplace={openMarketplaceTab}
              onOpenGithubDialog={() => skillsState.setGithubDialogOpen(true)}
              onOpenCreateSkill={() => skillsState.setCreateSkillOpen(true)}
              onOpenAddMcp={() => mcpState.openAddMcpDialog()}
              onOpenJsonDialog={() => {
                mcpState.setJsonDraft(mcpState.rawJsonExport);
                mcpState.setJsonDialogOpen(true);
              }}
              onTestAllMcp={() => void mcpState.handleTestAllMcp()}
            />
          )}

          <AnimatePresence mode="wait" initial={false}>
            {activeTab === "skills" ? (
              <SkillsTabView
                skillFilter={skillFilter}
                counts={skillsView.counts}
                appliesNextRun={appliesNextRun}
                loadingSkills={skillsState.loadingSkills}
                hasSearchQuery={hasSearchQuery}
                filteredCount={skillsView.filteredSkills.length}
                builtInFiltered={skillsView.builtInFiltered}
                userOwnSkills={skillsView.userOwnSkills}
                groupedExternalSkills={skillsView.groupedExternalSkills}
                bundleExpanded={bundleExpanded}
                masterChecked={skillsView.masterChecked}
                masterMixed={skillsView.masterMixed}
                expandedGroups={expandedGroups}
                onSkillFilterChange={setSkillFilter}
                onSetBundleExpanded={setPerUserBundleExpanded}
                onToggleBundle={(next) => void skillsState.handleToggleBuiltInBundle(next)}
                onSetExpandedGroups={setExpandedGroups}
                onViewSkill={skillsState.setViewingSkill}
                onDeleteSkill={(s) => void skillsState.handleDeleteSkill(s)}
                onToggleSkill={(s, next) => void skillsState.handleToggleSkill(s, next)}
                onOpenMarketplaceSkills={() => openMarketplaceTab("skills")}
                onOpenGithubDialog={() => skillsState.setGithubDialogOpen(true)}
                onRefreshSkills={() => void loadSkills()}
              />
            ) : activeTab === "mcp" ? (
              <McpTabView
                query={query}
                servers={mcpState.servers}
                filteredServers={filteredServers}
                statuses={mcpState.statuses}
                mcpPresets={mcpState.mcpPresets}
                unimportedDiscovered={unimportedDiscovered}
                selfServer={mcpState.selfServer}
                showSelfConfig={mcpState.showSelfConfig}
                loadingMcp={mcpState.loadingMcp}
                testingId={mcpState.testingId}
                installingPresetId={mcpState.installingPresetId}
                expandedServerIds={mcpState.expandedServerIds}
                onToggleShowSelfConfig={() => mcpState.setShowSelfConfig((v) => !v)}
                onOpenMarketplaceMcp={() => openMarketplaceTab("mcp")}
                onOpenAddMcpDialog={mcpState.openAddMcpDialog}
                onToggleExpandedServer={mcpState.toggleExpandedServer}
                onTestMcp={(srv) => void mcpState.handleTestMcp(srv)}
                onDeleteMcp={(srv) => void mcpState.handleDeleteMcp(srv)}
                onToggleMcp={(srv, next) => void mcpState.handleToggleMcp(srv, next)}
                onQuickAddPreset={(p) => void mcpState.handleQuickAddPreset(p)}
                onImportDiscovered={(ids) => void mcpState.handleImportDiscovered(ids)}
              />
            ) : (
              <MarketplaceTabView
                marketKind={marketplace.marketKind}
                marketQuery={marketplace.marketQuery}
                marketLoading={marketplace.marketLoading}
                curatedSkills={marketplace.curatedSkills}
                trendingSkills={marketplace.trendingSkills}
                curatedMcps={marketplace.curatedMcps}
                trendingMcps={marketplace.trendingMcps}
                servers={mcpState.servers}
                installingMarketId={marketplace.installingMarketId}
                isSkillInstalled={isSkillInstalled}
                onMarketKindChange={marketplace.setMarketKind}
                onMarketQueryChange={marketplace.setMarketQuery}
                onInstallSkill={(url, id) =>
                  void skillsState.handleInstallGithubUrlDirect(url, id)
                }
                onConfigureMcp={mcpState.openAddMcpDialog}
              />
            )}
          </AnimatePresence>
        </div>
      </SmoothScrollArea>

      <InstallGithubSkillDialog
        open={skillsState.githubDialogOpen}
        githubUrl={skillsState.githubUrl}
        githubScope={skillsState.githubScope}
        installing={skillsState.installingGithub}
        onOpenChange={skillsState.setGithubDialogOpen}
        onUrlChange={skillsState.setGithubUrl}
        onScopeChange={skillsState.setGithubScope}
        onSubmit={(e) => void skillsState.handleInstallGithub(e)}
      />

      <CreateCustomSkillDialog
        open={skillsState.createSkillOpen}
        name={skillsState.newSkillName}
        description={skillsState.newSkillDesc}
        body={skillsState.newSkillBody}
        scope={skillsState.newSkillScope}
        creating={skillsState.creatingSkill}
        onOpenChange={skillsState.setCreateSkillOpen}
        onNameChange={skillsState.setNewSkillName}
        onDescriptionChange={skillsState.setNewSkillDesc}
        onBodyChange={skillsState.setNewSkillBody}
        onScopeChange={skillsState.setNewSkillScope}
        onSubmit={(e) => void skillsState.handleCreateSkill(e)}
      />

      <ViewSkillDialog
        skill={skillsState.viewingSkill}
        onClose={() => skillsState.setViewingSkill(null)}
      />

      <McpServerDialog
        open={mcpState.mcpDialogOpen}
        editingMcpId={mcpState.editingMcpId}
        draft={mcpState.mcpDraft}
        saving={mcpState.savingMcp}
        onOpenChange={mcpState.setMcpDialogOpen}
        onDraftChange={mcpState.updateMcpDraft}
        onSubmit={(e) => void mcpState.handleSaveMcpServer(e)}
      />

      <ImportMcpJsonDialog
        open={mcpState.jsonDialogOpen}
        jsonDraft={mcpState.jsonDraft}
        importing={mcpState.importingJson}
        onOpenChange={mcpState.setJsonDialogOpen}
        onDraftChange={mcpState.setJsonDraft}
        onSubmit={(e) => void mcpState.handleImportJson(e)}
      />
    </div>
  );
}

export const ExplorePane = React.memo(ExplorePaneImpl);
