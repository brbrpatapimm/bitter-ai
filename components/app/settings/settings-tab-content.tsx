"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { ProvidersSection } from "@/components/app/providers-section";
import { springs } from "@/lib/motion";
import type { AvailableModel } from "@/lib/models";
import type { EffortLevel, ProfileData } from "@/lib/types";
import { AccountTab } from "./account-tab";
import { AgentTab } from "./agent-tab";
import { AppearanceTab } from "./appearance-tab";
import { KeybindsTab } from "./keybinds-tab";
import { ModelTab } from "./model-tab";
import { MonitorTab } from "./monitor-tab";
import { PersonalizationTab } from "./personalization-tab";
import type { ActiveWorkspaceRef, CanonicalSettingsTab } from "./settings-types";
import { TokensTab } from "./tokens-tab";
import type { useAgentMemorySettings } from "./use-agent-memory-settings";
import type { useAppearanceSettings } from "./use-appearance-settings";
import type { useGatewaySettings } from "./use-gateway-settings";
import type { useKeybindsSettings } from "./use-keybinds-settings";
import type { useMonitorSettings } from "./use-monitor-settings";
import type { useTokensSettings } from "./use-tokens-settings";

interface SettingsTabContentProps {
  activeTab: CanonicalSettingsTab;
  sidebarSearch: string;
  profile: ProfileData;
  models: AvailableModel[];
  activeWorkspace?: ActiveWorkspaceRef | null;
  openCustomFormSignal: number;
  appearanceState: ReturnType<typeof useAppearanceSettings>;
  agentState: ReturnType<typeof useAgentMemorySettings>;
  gatewayState: ReturnType<typeof useGatewaySettings>;
  monitorState: ReturnType<typeof useMonitorSettings>;
  keybindsState: ReturnType<typeof useKeybindsSettings>;
  tokensState: ReturnType<typeof useTokensSettings>;
  onSelectTab: (tab: CanonicalSettingsTab) => void;
  onOpenCustomProviderFromProvidersTab: () => void;
  onUpdateDefaultModel: (model: string) => void;
  onChangeDefaultEffort: (effort: EffortLevel) => void;
  onModelsUpdated?: () => void;
  onLogout: () => void;
}

export function SettingsTabContent({
  activeTab,
  sidebarSearch,
  profile,
  models,
  activeWorkspace,
  openCustomFormSignal,
  appearanceState,
  agentState,
  gatewayState,
  monitorState,
  keybindsState,
  tokensState,
  onSelectTab,
  onOpenCustomProviderFromProvidersTab,
  onUpdateDefaultModel,
  onChangeDefaultEffort,
  onModelsUpdated,
  onLogout,
}: SettingsTabContentProps) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      {activeTab === "appearance" && (
        <AppearanceTab
          key="appearance"
          appearance={appearanceState.appearance}
          allThemes={appearanceState.allThemes}
          onUpdateAppearance={appearanceState.updateAppearance}
          onSaveCustomTheme={appearanceState.saveCustomTheme}
          onDeleteCustomTheme={appearanceState.deleteCustomTheme}
        />
      )}

      {activeTab === "personalization" && (
        <PersonalizationTab
          key="personalization"
          personalization={agentState.personalization}
          savingPersonalization={agentState.savingPersonalization}
          onCommitPersonalization={agentState.commitPersonalization}
          onToggleTrait={agentState.handleTogglePersonalizationTrait}
          onChangeCustomInstructions={(value) =>
            agentState.setPersonalization((prev) => ({
              ...prev,
              customInstructions: value,
            }))
          }
          onSaveCustomInstructions={() => void agentState.handleSaveCustomInstructions()}
        />
      )}

      {activeTab === "agent" && (
        <AgentTab
          key="agent"
          activeTraitCount={agentState.personalization.traits.length}
          autoSubagentsEnabled={agentState.autoSubagentsEnabled}
          models={models}
          subagentRouting={agentState.subagentRouting}
          savingSubagentRouting={agentState.savingSubagentRouting}
          onUpdateSubagentRouting={(patch) => void agentState.handleUpdateSubagentRouting(patch)}
          onResetSubagentRouting={() => void agentState.handleResetSubagentRouting()}
          autoMemoryEnabled={agentState.autoMemoryEnabled}
          globalMemoryDraft={agentState.globalMemoryDraft}
          savingMemory={agentState.savingMemory}
          habitsList={agentState.habitsList}
          habitsDraft={agentState.habitsDraft}
          savingHabits={agentState.savingHabits}
          searchKeys={agentState.searchKeys}
          searchKeyDrafts={agentState.searchKeyDrafts}
          savingSearchKey={agentState.savingSearchKey}
          activeWorkspace={activeWorkspace}
          episodic={agentState.episodic}
          onOpenPersonalization={() => onSelectTab("personalization")}
          onToggleAutoSubagents={() => {
            const next = !agentState.autoSubagentsEnabled;
            agentState.setAutoSubagentsEnabled(next);
            void agentState.updateAgentPrefs({ autoSubagentsEnabled: next });
          }}
          onToggleAutoMemory={() => {
            const next = !agentState.autoMemoryEnabled;
            agentState.setAutoMemoryEnabled(next);
            void agentState.updateAgentPrefs({ autoMemoryEnabled: next });
          }}
          onGlobalMemoryDraftChange={agentState.setGlobalMemoryDraft}
          onSaveGlobalMemory={() => void agentState.handleSaveGlobalMemory()}
          onHabitsDraftChange={agentState.setHabitsDraft}
          onSaveHabits={() => void agentState.handleSaveHabits()}
          onHabitAction={(action, id) => void agentState.handleHabitAction(action, id)}
          onSearchKeyDraftChange={(provider, value) =>
            agentState.setSearchKeyDrafts((prev) => ({ ...prev, [provider]: value }))
          }
          onSaveSearchKey={(provider, key) =>
            void agentState.handleSaveSearchKey(provider, key)
          }
        />
      )}

      {activeTab === "providers" && (
        <motion.div
          key="providers"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={springs.smooth}
        >
          <ProvidersSection
            onOpenCustomProvider={onOpenCustomProviderFromProvidersTab}
            onModelsUpdated={onModelsUpdated}
          />
        </motion.div>
      )}

      {activeTab === "model" && (
        <ModelTab
          key="model"
          profile={profile}
          models={models}
          defaultEffort={agentState.defaultEffort}
          gatewayInfo={gatewayState.gatewayInfo}
          showGatewayForm={gatewayState.showGatewayForm}
          customGatewayUrl={gatewayState.customGatewayUrl}
          customGatewayKey={gatewayState.customGatewayKey}
          savingGateway={gatewayState.savingGateway}
          openCustomFormSignal={openCustomFormSignal}
          onUpdateDefaultModel={onUpdateDefaultModel}
          onChangeDefaultEffort={onChangeDefaultEffort}
          onToggleGatewayForm={() => gatewayState.setShowGatewayForm((v) => !v)}
          onCustomGatewayUrlChange={gatewayState.setCustomGatewayUrl}
          onCustomGatewayKeyChange={gatewayState.setCustomGatewayKey}
          onTestGateway={() => void gatewayState.handleTestGateway()}
          onSaveGatewayOverride={() => void gatewayState.handleSaveGatewayOverride()}
          onResetGateway={() => void gatewayState.handleResetGateway()}
          onGatewayInfoChange={gatewayState.setGatewayInfo}
          onModelsUpdated={onModelsUpdated}
        />
      )}

      {activeTab === "monitor" && (
        <MonitorTab
          key="monitor"
          monitorSettings={monitorState.monitorSettings}
          latestVisual={monitorState.latestVisual}
          monitorHistory={monitorState.monitorHistory}
          capturingNow={monitorState.capturingNow}
          savingMonitor={monitorState.savingMonitor}
          cdpStatus={monitorState.cdpStatus}
          enablingCdp={monitorState.enablingCdp}
          onUpdateMonitor={(patch) => void monitorState.updateMonitor(patch)}
          onCaptureNow={() => void monitorState.handleCaptureNow()}
          onClearHistory={() => void monitorState.handleClearMonitorHistory()}
          onEnableBrowserCdp={(browser) =>
            void monitorState.handleEnableBrowserCdp(browser)
          }
        />
      )}

      {activeTab === "keybinds" && (
        <KeybindsTab
          key="keybinds"
          keybinds={keybindsState.keybinds}
          recordingId={keybindsState.recordingId}
          pendingConflict={keybindsState.pendingConflict}
          isMac={keybindsState.isMac}
          sidebarSearch={sidebarSearch}
          onToggleRecording={keybindsState.toggleRecording}
          onResetSingle={keybindsState.resetSingleKeybind}
          onClearSingle={keybindsState.clearKeybind}
          onSwapConflict={keybindsState.swapConflict}
          onCancelConflict={keybindsState.cancelConflict}
        />
      )}

      {activeTab === "tokens" && (
        <TokensTab
          key="tokens"
          tokens={tokensState.tokens}
          tokenName={tokensState.tokenName}
          createdPlaintext={tokensState.createdPlaintext}
          loadingTokens={tokensState.loadingTokens}
          onTokenNameChange={tokensState.setTokenName}
          onCreateToken={() => void tokensState.handleCreateToken()}
          onRevokeToken={(id) => void tokensState.handleRevokeToken(id)}
        />
      )}

      {activeTab === "account" && (
        <AccountTab
          key="account"
          profileName={profile.name}
          onLogout={onLogout}
        />
      )}
    </AnimatePresence>
  );
}
