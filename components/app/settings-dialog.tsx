"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import type { EffortLevel, ProfileData } from "@/lib/types";
import { SettingsNavigation } from "@/components/app/settings/settings-navigation";
import { SettingsTabContent } from "@/components/app/settings/settings-tab-content";
import {
  SETTINGS_NAV,
  toCanonicalTab,
  type CanonicalSettingsTab,
  type MonitorSettingsState,
  type SettingsDialogProps,
  type SettingsTab,
} from "@/components/app/settings/settings-types";
import { useAgentMemorySettings } from "@/components/app/settings/use-agent-memory-settings";
import { useAppearanceSettings } from "@/components/app/settings/use-appearance-settings";
import { useGatewaySettings } from "@/components/app/settings/use-gateway-settings";
import { useKeybindsSettings } from "@/components/app/settings/use-keybinds-settings";
import { useMonitorSettings } from "@/components/app/settings/use-monitor-settings";
import { useSettingsSmoothScroll } from "@/components/app/settings/use-settings-scroll";
import { useTokensSettings } from "@/components/app/settings/use-tokens-settings";

export type { MonitorSettingsState, SettingsTab };

export function SettingsDialog({
  open,
  onOpenChange,
  initialTab,
  openCustomProviderSignal,
  profile,
  models,
  activeWorkspace,
  onProfileChange,
  onMonitorSettingsChange,
  onDefaultEffortChange,
  onModelsUpdated,
}: SettingsDialogProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = React.useState<CanonicalSettingsTab>(
    toCanonicalTab(initialTab)
  );
  const [sidebarSearch, setSidebarSearch] = React.useState("");
  const [internalCustomSignal, setInternalCustomSignal] = React.useState(0);

  const appearanceState = useAppearanceSettings(open);
  const keybindsState = useKeybindsSettings(open);
  const tokensState = useTokensSettings(open);
  const monitorState = useMonitorSettings(open, onMonitorSettingsChange);
  const agentState = useAgentMemorySettings(open, activeWorkspace);
  const gatewayState = useGatewaySettings(open, onModelsUpdated);
  const settingsMainScrollRef = useSettingsSmoothScroll(open, activeTab);

  React.useEffect(() => {
    if (open && initialTab) {
      setActiveTab(toCanonicalTab(initialTab));
    }
  }, [open, initialTab]);

  React.useEffect(() => {
    if (open && openCustomProviderSignal) {
      setActiveTab("model");
    }
  }, [open, openCustomProviderSignal]);

  const filteredNav = React.useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    if (!q) return SETTINGS_NAV;
    return SETTINGS_NAV.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [sidebarSearch]);

  React.useEffect(() => {
    if (
      sidebarSearch.trim() &&
      filteredNav.length > 0 &&
      !filteredNav.some((n) => n.id === activeTab)
    ) {
      setActiveTab(filteredNav[0].id);
    }
  }, [activeTab, filteredNav, sidebarSearch]);

  const updateProfile = React.useCallback(
    async (patch: Partial<ProfileData>) => {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        toast.error("Save failed");
        return;
      }
      const data = await res.json();
      onProfileChange(data.profile);
      toast.success("Saved");
    },
    [onProfileChange]
  );

  const handleLogout = React.useCallback(async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    onOpenChange(false);
    router.push("/login");
    router.refresh();
  }, [onOpenChange, router]);

  if (!open) return null;

  const activeNavMeta =
    SETTINGS_NAV.find((n) => n.id === activeTab) ?? SETTINGS_NAV[0];

  return (
    <div
      data-settings-view="true"
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground md:flex-row"
    >
      <SettingsNavigation
        activeTab={activeTab}
        filteredNav={filteredNav}
        sidebarSearch={sidebarSearch}
        onSearchChange={setSidebarSearch}
        onSelectTab={setActiveTab}
        onClose={() => onOpenChange(false)}
      />

      {/* Right Content Canvas — strictly left-aligned with 60fps smooth wheel inertia */}
      <main
        ref={settingsMainScrollRef}
        className="min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-7 md:px-9 md:py-6"
      >
        <div className="w-full max-w-[920px] space-y-6 text-left">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold tracking-[-0.015em] text-foreground">
              {activeNavMeta.label}
            </h2>
            {activeTab === "personalization" && (
              <Button
                type="button"
                variant="outline"
                onClick={agentState.handleResetPersonalization}
                className="gap-1.5 text-xs"
              >
                <RotateCcw className="size-3.5" />
                <span>Reset ({agentState.personalization.traits.length} active)</span>
              </Button>
            )}
            {activeTab === "keybinds" && keybindsState.customizedKeybindCount > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={keybindsState.resetAllKeybinds}
                className="gap-1.5 text-xs"
              >
                <RotateCcw className="size-3.5" />
                <span>Reset all ({keybindsState.customizedKeybindCount})</span>
              </Button>
            )}
          </div>

          <SettingsTabContent
            activeTab={activeTab}
            sidebarSearch={sidebarSearch}
            profile={profile}
            models={models}
            activeWorkspace={activeWorkspace}
            openCustomFormSignal={(openCustomProviderSignal ?? 0) + internalCustomSignal}
            appearanceState={appearanceState}
            agentState={agentState}
            gatewayState={gatewayState}
            monitorState={monitorState}
            keybindsState={keybindsState}
            tokensState={tokensState}
            onSelectTab={setActiveTab}
            onOpenCustomProviderFromProvidersTab={() => {
              setInternalCustomSignal((n) => n + 1);
              setActiveTab("model");
            }}
            onUpdateDefaultModel={(value) => void updateProfile({ default_model: value })}
            onChangeDefaultEffort={(val: EffortLevel) => {
              agentState.setDefaultEffort(val);
              onDefaultEffortChange?.(val);
              void agentState.updateAgentPrefs({ defaultEffort: val });
            }}
            onModelsUpdated={onModelsUpdated}
            onLogout={() => void handleLogout()}
          />
        </div>
      </main>
    </div>
  );
}
