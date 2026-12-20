import { SettingsDialog } from "@/components/app/settings-dialog";

import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useShellPanels } from "./use-shell-panels";
import type { useAmbientActivity } from "./use-ambient-activity";
import type { useWorkspacesState } from "./use-workspaces-state";

interface ShellDialogsProps {
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "profile" | "setProfile" | "models" | "setEffortLevel" | "refreshLiveModels">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "settingsOpen" | "setSettingsOpen" | "settingsTab" | "customProviderSignal">;
  ambient: Pick<ReturnType<typeof useAmbientActivity>, "setMonitorSettings">;
  workspace?: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspace">;
}

export function ShellDialogs({
  model,
  presentation,
  ambient,
  workspace,
}: ShellDialogsProps) {
  const { profile, setProfile, models, setEffortLevel, refreshLiveModels } = model;
  const { settingsOpen, setSettingsOpen, settingsTab, customProviderSignal } = presentation;
  const { setMonitorSettings } = ambient;
  const activeWorkspace = workspace?.activeWorkspace
    ? { id: workspace.activeWorkspace.id, name: workspace.activeWorkspace.name }
    : null;

  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        initialTab={settingsTab}
        openCustomProviderSignal={customProviderSignal}
        profile={profile}
        models={models}
        activeWorkspace={activeWorkspace}
        onProfileChange={setProfile}
        onMonitorSettingsChange={setMonitorSettings}
        onDefaultEffortChange={setEffortLevel}
        onModelsUpdated={() => void refreshLiveModels()}
      />
    </div>
  );
}
