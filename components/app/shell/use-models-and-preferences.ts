import * as React from "react";
import { applyAppearanceToDocument, loadAppearanceSettings } from "@/lib/appearance-store";
import type { AvailableModel } from "@/lib/models";
import type { AgentExecutionMode, ConversationData, EffortLevel, ProfileData } from "@/lib/types";

interface ModelsAndPreferencesOptions {
  initialProfile: ProfileData;
  initialModels: AvailableModel[];
  activeConversationId: string | null;
  setConversations: React.Dispatch<React.SetStateAction<ConversationData[]>>;
  setTheme: (theme: string) => void;
}

export function useModelsAndPreferences({
  initialProfile,
  initialModels,
  activeConversationId,
  setConversations,
  setTheme,
}: ModelsAndPreferencesOptions) {
  const [profile, setProfile] = React.useState<ProfileData>(initialProfile);

  const [models, setModels] = React.useState<AvailableModel[]>(initialModels);
  const [selectedModel, setSelectedModel] = React.useState<string>(
    initialProfile.default_model === "fast"
      ? "balanced"
      : initialProfile.default_model || "balanced"
  );
  const [executionMode, setExecutionMode] = React.useState<AgentExecutionMode>("auto");
  const [effortLevel, setEffortLevel] = React.useState<EffortLevel>("high");
  const [instructionFilesCount, setInstructionFilesCount] = React.useState(0);

  const refreshLiveModels = React.useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/models", { cache: "no-store" });
      if (!res.ok) return false;
      const data = (await res.json()) as { models?: AvailableModel[]; live?: boolean };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setModels(data.models);
      }
      return Boolean(data.live);
    } catch {
      return false;
    }
  }, []);

  const refreshAgentContextMeta = React.useCallback((cwdPath?: string, wsId?: string) => {
    const params = new URLSearchParams();
    if (cwdPath) params.set("cwd", cwdPath);
    if (wsId) params.set("workspaceId", wsId);
    fetch(`/api/memory?${params.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        if (d.preferences?.defaultEffort) {
          setEffortLevel(d.preferences.defaultEffort);
        }
        if (Array.isArray(d.instructionFiles)) {
          setInstructionFilesCount(d.instructionFiles.length);
        }
      })
      .catch(() => { });
  }, []);

  // Restore saved Appearance theme, Interface Grid & App Font ONCE on boot.
  // Must NOT re-run whenever next-themes recreates `setTheme` on theme change!
  const appearanceHydratedRef = React.useRef(false);
  React.useEffect(() => {
    if (appearanceHydratedRef.current) return;
    appearanceHydratedRef.current = true;
    const saved = loadAppearanceSettings();
    applyAppearanceToDocument(saved, setTheme);
  }, [setTheme]);

  const handleSelectModel = async (next: string) => {
    const normalized = next === "fast" ? "balanced" : next;
    setSelectedModel(normalized);
    if (activeConversationId) {
      await fetch(`/api/conversations/${activeConversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_preset: normalized }),
      }).catch(() => { });
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversationId ? { ...c, model_preset: normalized } : c
        )
      );
    }
  };

  return {
    profile,
    setProfile,
    models,
    selectedModel,
    setSelectedModel,
    executionMode,
    setExecutionMode,
    effortLevel,
    setEffortLevel,
    instructionFilesCount,
    refreshLiveModels,
    refreshAgentContextMeta,
    handleSelectModel,
  };
}
