import { WorkspaceTitlebar } from "@/components/app/shell/titlebar";

import type { useAppUpdater } from "./use-app-updater";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useShellOverview } from "./use-shell-overview";

interface ShellTitlebarProps {
  updater: Pick<ReturnType<typeof useAppUpdater>, "availableUpdate" | "applyingUpdate" | "handleRestartToUpdate">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspace">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowSidebar" | "showEditor" | "setShowEditor" | "rightTab" | "setRightTab" | "setCmdOpen" | "settingsOpen" | "setSettingsOpen" | "setSettingsTab">;
  overview: Pick<ReturnType<typeof useShellOverview>, "pendingProposalsCount">;
}

export function ShellTitlebar({
  updater,
  workspace,
  presentation,
  overview,
}: ShellTitlebarProps) {
  const { availableUpdate, applyingUpdate, handleRestartToUpdate } = updater;
  const { activeWorkspace } = workspace;
  const { setShowSidebar, showEditor, setShowEditor, rightTab, setRightTab, setCmdOpen, settingsOpen, setSettingsOpen, setSettingsTab } = presentation;
  const { pendingProposalsCount } = overview;

  return (
    <WorkspaceTitlebar
      workspaceName={activeWorkspace?.name}
      updateVersion={availableUpdate?.hasUpdate ? availableUpdate.latestVersion : undefined}
      applyingUpdate={applyingUpdate}
      settingsOpen={settingsOpen}
      editorOpen={!settingsOpen && showEditor && rightTab !== "overview"}
      hasPendingProposals={pendingProposalsCount > 0}
      onToggleSidebar={() => setShowSidebar((v) => !v)}
      onOpenSearch={() => setCmdOpen(true)}
      onToggleEditor={() => {
        if (settingsOpen) {
          setSettingsOpen(false);
          setShowEditor(true);
          setRightTab("files");
        } else if (!showEditor) {
          setShowEditor(true);
          setRightTab("files");
        } else if (rightTab === "overview") {
          setRightTab("files");
        } else {
          setShowEditor(false);
        }
      }}
      onToggleSettings={() => {
        if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          setSettingsTab("appearance");
          setSettingsOpen(true);
        }
      }}
      onRestartToUpdate={handleRestartToUpdate}
    />
  );
}
