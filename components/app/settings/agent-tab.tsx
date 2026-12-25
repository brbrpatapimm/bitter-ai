"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import { springs } from "@/lib/motion";
import { AgentProfilesSection } from "./agent-profiles-section";
import { EpisodicMemorySection } from "./episodic-memory-section";
import { HabitsSection } from "./habits-section";
import { SearchApiKeysCard } from "./search-api-keys-card";
import { SettingsSwitch } from "./settings-switch";
import { SubagentRoutingSection } from "./subagent-routing-section";
import type { AvailableModel } from "@/lib/models";
import type {
  ActiveWorkspaceRef,
  EpisodicMemoryItem,
  HabitItem,
  SearchKeyProvider,
  SearchKeyStatus,
  SubagentRoutingState,
} from "./settings-types";

interface EpisodicControlsProps {
  scopeType: "global" | "workspace";
  items: EpisodicMemoryItem[];
  totalCount?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadError?: string | null;
  deletionNotice: string;
  saving: boolean;
  setScopeType: (scopeType: "global" | "workspace") => void;
  handleLoadMore?: (scopeType: "global" | "workspace") => Promise<void>;
  handleAdd: (input: {
    scopeType: "global" | "workspace";
    category: "preference" | "fact" | "episode";
    memoryKind: "preference" | "fact" | "hypothesis";
    title: string;
    content: string;
  }) => Promise<boolean>;
  handleCorrect: (input: {
    scopeType: "global" | "workspace";
    id: number;
    newContent: string;
    newTitle?: string;
  }) => Promise<boolean>;
  handleDelete: (input: { scopeType: "global" | "workspace"; id: number }) => Promise<boolean>;
  handleExport: (scopeType: "global" | "workspace") => Promise<void>;
  handleWipeWorkspace: (input: {
    confirmWorkspaceName: string;
    expectedCount: number;
  }) => Promise<boolean>;
}

interface AgentTabProps {
  activeTraitCount: number;
  autoSubagentsEnabled: boolean;
  models?: AvailableModel[];
  subagentRouting?: SubagentRoutingState;
  savingSubagentRouting?: boolean;
  onUpdateSubagentRouting?: (patch: Partial<SubagentRoutingState>) => void;
  onResetSubagentRouting?: () => void;
  autoMemoryEnabled: boolean;
  globalMemoryDraft: string;
  savingMemory: boolean;
  habitsList: HabitItem[];
  habitsDraft: string;
  savingHabits: boolean;
  searchKeys: SearchKeyStatus[];
  searchKeyDrafts: Record<string, string>;
  savingSearchKey: string | null;
  activeWorkspace?: ActiveWorkspaceRef | null;
  episodic?: EpisodicControlsProps;
  onOpenPersonalization: () => void;
  onToggleAutoSubagents: () => void;
  onToggleAutoMemory: () => void;
  onGlobalMemoryDraftChange: (value: string) => void;
  onSaveGlobalMemory: () => void;
  onHabitsDraftChange: (value: string) => void;
  onSaveHabits: () => void;
  onHabitAction: (action: "confirm_habit" | "delete_habit", id: string) => void;
  onSearchKeyDraftChange: (provider: SearchKeyProvider, value: string) => void;
  onSaveSearchKey: (provider: SearchKeyProvider, apiKey: string) => void;
}

export function AgentTab({
  activeTraitCount,
  autoSubagentsEnabled,
  models = [],
  subagentRouting,
  savingSubagentRouting,
  onUpdateSubagentRouting,
  onResetSubagentRouting,
  autoMemoryEnabled,
  globalMemoryDraft,
  savingMemory,
  habitsList,
  habitsDraft,
  savingHabits,
  searchKeys,
  searchKeyDrafts,
  savingSearchKey,
  activeWorkspace,
  episodic,
  onOpenPersonalization,
  onToggleAutoSubagents,
  onToggleAutoMemory,
  onGlobalMemoryDraftChange,
  onSaveGlobalMemory,
  onHabitsDraftChange,
  onSaveHabits,
  onHabitAction,
  onSearchKeyDraftChange,
  onSaveSearchKey,
}: AgentTabProps) {
  return (
    <motion.div
      key="agent"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-3"
    >
      <CardSectionHeading>Behavior</CardSectionHeading>

      <Card className="divide-y divide-border">
        <CardRow>
          <div className="space-y-0.5">
            <CardTitle>Communication &amp; output style</CardTitle>
            <CardDescription>
              {activeTraitCount} combined traits active. Manage voice, formatting, and language in Personalization.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onOpenPersonalization}
            className="text-xs"
          >
            Customize
          </Button>
        </CardRow>

        <div className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <CardTitle>Auto-spawn sub-agents</CardTitle>
              <CardDescription>
                Run fast parallel read-only sub-agents automatically on deep audits, performance debugging, and multi-module tasks.
              </CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Auto-spawn sub-agents"
              checked={autoSubagentsEnabled}
              onToggle={onToggleAutoSubagents}
            />
          </div>
          {subagentRouting && onUpdateSubagentRouting && onResetSubagentRouting && (
            <SubagentRoutingSection
              models={models}
              routing={subagentRouting}
              disabled={savingSubagentRouting}
              onUpdate={onUpdateSubagentRouting}
              onReset={onResetSubagentRouting}
            />
          )}
        </div>

        <div className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <CardTitle>Auto-memory</CardTitle>
              <CardDescription>Remember your working preferences locally.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Auto-memory"
              checked={autoMemoryEnabled}
              onToggle={onToggleAutoMemory}
            />
          </div>

          {autoMemoryEnabled && (
            <div className="space-y-2.5">
              <textarea
                rows={3}
                value={globalMemoryDraft}
                onChange={(e) => onGlobalMemoryDraftChange(e.target.value)}
                placeholder="Global notes..."
                className="w-full rounded-lg border border-input bg-background px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingMemory}
                  onClick={onSaveGlobalMemory}
                  className="text-xs"
                >
                  {savingMemory && <Loader2 className="size-3.5 animate-spin" />}
                  <span>Save</span>
                </Button>
              </div>

              <HabitsSection
                habitsList={habitsList}
                habitsDraft={habitsDraft}
                savingHabits={savingHabits}
                onHabitsDraftChange={onHabitsDraftChange}
                onSaveHabits={onSaveHabits}
                onHabitAction={onHabitAction}
              />
            </div>
          )}

          {episodic && (
            <EpisodicMemorySection
              activeWorkspace={activeWorkspace}
              scopeType={episodic.scopeType}
              items={episodic.items}
              totalCount={episodic.totalCount}
              hasMore={episodic.hasMore}
              loadingMore={episodic.loadingMore}
              loadError={episodic.loadError}
              saving={episodic.saving}
              deletionNotice={episodic.deletionNotice}
              onChangeScopeType={episodic.setScopeType}
              onLoadMore={episodic.handleLoadMore}
              onAdd={episodic.handleAdd}
              onCorrect={episodic.handleCorrect}
              onDelete={episodic.handleDelete}
              onExport={episodic.handleExport}
              onWipeWorkspace={episodic.handleWipeWorkspace}
            />
          )}

          <AgentProfilesSection activeWorkspace={activeWorkspace} />
        </div>
      </Card>

      <SearchApiKeysCard
        searchKeys={searchKeys}
        searchKeyDrafts={searchKeyDrafts}
        savingSearchKey={savingSearchKey}
        onDraftChange={onSearchKeyDraftChange}
        onSaveKey={onSaveSearchKey}
      />
    </motion.div>
  );
}
