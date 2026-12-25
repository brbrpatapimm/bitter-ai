"use client";

import * as React from "react";
import { toast } from "sonner";
import type {
  EffortLevel,
  OutputStyle,
  PersonalizationConfig,
  PersonalizationTraitId,
} from "@/lib/types";
import {
  DEFAULT_PERSONALIZATION,
  normalizePersonalizationConfig,
  togglePersonalizationTrait,
} from "@/lib/personalization";
import type {
  ActiveWorkspaceRef,
  HabitItem,
  SearchKeyProvider,
  SearchKeyStatus,
  SubagentRoleKey,
  SubagentRoutingMode,
  SubagentRoutingState,
} from "./settings-types";
import { useEpisodicMemoryControls } from "./use-episodic-memory-controls";

const DEFAULT_SUBAGENT_ROUTING: SubagentRoutingState = {
  mode: "inherit_parent",
  allowCrossProviderFallback: false,
  roleModels: {},
};

function normalizeClientSubagentRouting(raw: unknown): SubagentRoutingState {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode: SubagentRoutingMode =
    rec.mode === "auto" || rec.mode === "custom" || rec.mode === "inherit_parent"
      ? rec.mode
      : "inherit_parent";
  const allowCrossProviderFallback =
    typeof rec.allowCrossProviderFallback === "boolean"
      ? rec.allowCrossProviderFallback
      : mode === "auto";
  const roleModels: Partial<Record<SubagentRoleKey, string>> = {};
  if (rec.roleModels && typeof rec.roleModels === "object") {
    const rm = rec.roleModels as Record<string, unknown>;
    for (const key of ["planner", "explorer", "coder", "reviewer", "verifier"] as const) {
      if (typeof rm[key] === "string" && rm[key].trim()) {
        roleModels[key] = rm[key].trim();
      }
    }
  }
  const allowedFallbackModels = Array.isArray(rec.allowedFallbackModels)
    ? rec.allowedFallbackModels.map((v) => String(v ?? "").trim()).filter(Boolean)
    : undefined;
  return {
    mode,
    allowCrossProviderFallback,
    roleModels,
    ...(allowedFallbackModels ? { allowedFallbackModels } : {}),
  };
}

export interface AgentPrefsPatch {
  autoMemoryEnabled?: boolean;
  autoSubagentsEnabled?: boolean;
  defaultEffort?: EffortLevel;
  outputStyle?: OutputStyle;
  customStylePrompt?: string;
  personalization?: PersonalizationConfig;
  subagentRouting?: Partial<SubagentRoutingState>;
}

export function useAgentMemorySettings(open: boolean, activeWorkspace?: ActiveWorkspaceRef | null) {
  const [defaultEffort, setDefaultEffort] = React.useState<EffortLevel>("high");
  const [personalization, setPersonalization] = React.useState<PersonalizationConfig>(() => ({
    ...DEFAULT_PERSONALIZATION,
    traits: [...DEFAULT_PERSONALIZATION.traits],
  }));
  const [savingPersonalization, setSavingPersonalization] = React.useState(false);
  const [autoMemoryEnabled, setAutoMemoryEnabled] = React.useState(true);
  const [autoSubagentsEnabled, setAutoSubagentsEnabled] = React.useState(true);
  const [subagentRouting, setSubagentRouting] = React.useState<SubagentRoutingState>(
    DEFAULT_SUBAGENT_ROUTING
  );
  const [savingSubagentRouting, setSavingSubagentRouting] = React.useState(false);
  const [globalMemoryDraft, setGlobalMemoryDraft] = React.useState("");
  const [habitsDraft, setHabitsDraft] = React.useState("");
  const [habitsList, setHabitsList] = React.useState<HabitItem[]>([]);
  const [savingHabits, setSavingHabits] = React.useState(false);
  const [savingMemory, setSavingMemory] = React.useState(false);
  const [searchKeys, setSearchKeys] = React.useState<SearchKeyStatus[]>([]);
  const [searchKeyDrafts, setSearchKeyDrafts] = React.useState<Record<string, string>>({});
  const [savingSearchKey, setSavingSearchKey] = React.useState<string | null>(null);
  const episodic = useEpisodicMemoryControls(activeWorkspace);
  const { hydrateFromMemoryResponse } = episodic;

  React.useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    let cancelled = false;
    const memoryUrl = activeWorkspace?.id
      ? `/api/memory?workspaceId=${encodeURIComponent(activeWorkspace.id)}`
      : "/api/memory";
    fetch(memoryUrl, { cache: "no-store", signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        if (d.preferences) {
          setDefaultEffort(d.preferences.defaultEffort || "high");
          setPersonalization(
            normalizePersonalizationConfig(d.preferences.personalization, {
              outputStyle: d.preferences.outputStyle,
              customStylePrompt: d.preferences.customStylePrompt,
            })
          );
          setAutoMemoryEnabled(Boolean(d.preferences.autoMemoryEnabled));
          setAutoSubagentsEnabled(
            typeof d.preferences.autoSubagentsEnabled === "boolean"
              ? d.preferences.autoSubagentsEnabled
              : true
          );
          if (d.preferences.subagentRouting) {
            setSubagentRouting(normalizeClientSubagentRouting(d.preferences.subagentRouting));
          } else {
            setSubagentRouting(DEFAULT_SUBAGENT_ROUTING);
          }
        }
        if (typeof d.globalMemory === "string") setGlobalMemoryDraft(d.globalMemory);
        if (typeof d.habitsMarkdown === "string") setHabitsDraft(d.habitsMarkdown);
        if (Array.isArray(d.habits)) setHabitsList(d.habits);
        hydrateFromMemoryResponse(d);
      })
      .catch(() => {});

    fetch("/api/search-keys", { cache: "no-store", signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && Array.isArray(d.keys)) setSearchKeys(d.keys);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, activeWorkspace?.id, hydrateFromMemoryResponse]);

  const updateAgentPrefs = React.useCallback(
    async (patch: AgentPrefsPatch, opts?: { silent?: boolean }) => {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_preferences", ...patch }),
      });
      if (res.ok && !opts?.silent) {
        toast.success("Saved");
      }
      return res;
    },
    []
  );

  const handleUpdateSubagentRouting = React.useCallback(
    async (patch: Partial<SubagentRoutingState>) => {
      const prev = subagentRouting;
      const mergedRoles: Partial<Record<SubagentRoleKey, string>> = {
        ...prev.roleModels,
      };
      if (patch.roleModels) {
        for (const [k, v] of Object.entries(patch.roleModels) as Array<[SubagentRoleKey, string | undefined]>) {
          const trimmed = (v ?? "").trim();
          if (trimmed) mergedRoles[k] = trimmed;
          else delete mergedRoles[k];
        }
      }
      const next: SubagentRoutingState = {
        mode: patch.mode ?? prev.mode,
        allowCrossProviderFallback:
          typeof patch.allowCrossProviderFallback === "boolean"
            ? patch.allowCrossProviderFallback
            : patch.mode === "auto"
              ? true
              : patch.mode === "inherit_parent"
                ? false
                : prev.allowCrossProviderFallback,
        roleModels: mergedRoles,
        ...(patch.allowedFallbackModels !== undefined
          ? { allowedFallbackModels: patch.allowedFallbackModels }
          : prev.allowedFallbackModels
            ? { allowedFallbackModels: prev.allowedFallbackModels }
            : {}),
      };
      setSubagentRouting(next);
      setSavingSubagentRouting(true);
      try {
        const res = await updateAgentPrefs(
          {
            subagentRouting: {
              mode: next.mode,
              allowCrossProviderFallback: next.allowCrossProviderFallback,
              ...(patch.roleModels ? { roleModels: patch.roleModels } : {}),
              ...(patch.allowedFallbackModels !== undefined
                ? { allowedFallbackModels: patch.allowedFallbackModels }
                : {}),
            },
          },
          { silent: true }
        );
        if (!res.ok) {
          setSubagentRouting(prev);
          toast.error("Failed to save sub-agent routing");
          return;
        }
        const data = await res.json().catch(() => null);
        if (data?.preferences?.subagentRouting) {
          setSubagentRouting(normalizeClientSubagentRouting(data.preferences.subagentRouting));
        }
        toast.success("Saved");
      } catch {
        setSubagentRouting(prev);
        toast.error("Failed to save sub-agent routing");
      } finally {
        setSavingSubagentRouting(false);
      }
    },
    [subagentRouting, updateAgentPrefs]
  );

  const handleResetSubagentRouting = React.useCallback(async () => {
    const prev = subagentRouting;
    setSubagentRouting(DEFAULT_SUBAGENT_ROUTING);
    setSavingSubagentRouting(true);
    try {
      const res = await updateAgentPrefs(
        {
          subagentRouting: {
            mode: "inherit_parent",
            allowCrossProviderFallback: false,
            roleModels: {
              planner: "",
              explorer: "",
              coder: "",
              reviewer: "",
              verifier: "",
            },
            allowedFallbackModels: [],
          },
        },
        { silent: true }
      );
      if (!res.ok) {
        setSubagentRouting(prev);
        toast.error("Failed to reset sub-agent routing");
        return;
      }
      const data = await res.json().catch(() => null);
      if (data?.preferences?.subagentRouting) {
        setSubagentRouting(normalizeClientSubagentRouting(data.preferences.subagentRouting));
      }
      toast.success("Sub-agent routing reset");
    } catch {
      setSubagentRouting(prev);
      toast.error("Failed to reset sub-agent routing");
    } finally {
      setSavingSubagentRouting(false);
    }
  }, [subagentRouting, updateAgentPrefs]);

  const commitPersonalization = React.useCallback(
    (next: PersonalizationConfig, opts?: { silent?: boolean }) => {
      setPersonalization(next);
      void updateAgentPrefs({ personalization: next }, opts);
    },
    [updateAgentPrefs]
  );

  const handleTogglePersonalizationTrait = React.useCallback(
    (traitId: PersonalizationTraitId) => {
      const next: PersonalizationConfig = {
        ...personalization,
        traits: togglePersonalizationTrait(personalization.traits, traitId),
      };
      commitPersonalization(next, { silent: true });
    },
    [commitPersonalization, personalization]
  );

  const handleResetPersonalization = React.useCallback(() => {
    const reset: PersonalizationConfig = {
      ...DEFAULT_PERSONALIZATION,
      traits: [...DEFAULT_PERSONALIZATION.traits],
    };
    commitPersonalization(reset);
  }, [commitPersonalization]);

  const handleSaveCustomInstructions = React.useCallback(async () => {
    setSavingPersonalization(true);
    try {
      await updateAgentPrefs({ personalization });
    } finally {
      setSavingPersonalization(false);
    }
  }, [personalization, updateAgentPrefs]);

  const handleSaveGlobalMemory = React.useCallback(async () => {
    setSavingMemory(true);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "write_memory",
          scope: "global",
          content: globalMemoryDraft,
        }),
      });
      if (res.ok) toast.success("Memory saved");
    } finally {
      setSavingMemory(false);
    }
  }, [globalMemoryDraft]);

  const handleSaveHabits = React.useCallback(async () => {
    setSavingHabits(true);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "write_habits",
          content: habitsDraft,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data) {
        if (Array.isArray(data.habits)) setHabitsList(data.habits);
        if (typeof data.habitsMarkdown === "string") setHabitsDraft(data.habitsMarkdown);
        toast.success("Global habits saved");
      } else {
        toast.error(data?.error || "Failed to save habits");
      }
    } finally {
      setSavingHabits(false);
    }
  }, [habitsDraft]);

  const handleHabitAction = React.useCallback(
    async (action: "confirm_habit" | "delete_habit", id: string) => {
      setSavingHabits(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, id }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
          if (Array.isArray(data.habits)) setHabitsList(data.habits);
          if (typeof data.habitsMarkdown === "string") setHabitsDraft(data.habitsMarkdown);
          toast.success(action === "confirm_habit" ? "Habit enabled" : "Habit removed");
        }
      } finally {
        setSavingHabits(false);
      }
    },
    []
  );

  const handleSaveSearchKey = React.useCallback(
    async (provider: SearchKeyProvider, apiKey: string) => {
      setSavingSearchKey(provider);
      try {
        const res = await fetch("/api/search-keys", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, apiKey }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data.error || "Failed to save API key");
          return;
        }
        if (Array.isArray(data.keys)) setSearchKeys(data.keys);
        setSearchKeyDrafts((prev) => ({ ...prev, [provider]: "" }));
        toast.success(apiKey.trim() ? "Search API key saved" : "Search API key cleared");
      } finally {
        setSavingSearchKey(null);
      }
    },
    []
  );

  return {
    defaultEffort,
    setDefaultEffort,
    personalization,
    setPersonalization,
    savingPersonalization,
    autoMemoryEnabled,
    setAutoMemoryEnabled,
    autoSubagentsEnabled,
    setAutoSubagentsEnabled,
    subagentRouting,
    savingSubagentRouting,
    handleUpdateSubagentRouting,
    handleResetSubagentRouting,
    globalMemoryDraft,
    setGlobalMemoryDraft,
    habitsDraft,
    setHabitsDraft,
    habitsList,
    savingHabits,
    savingMemory,
    searchKeys,
    searchKeyDrafts,
    setSearchKeyDrafts,
    savingSearchKey,
    updateAgentPrefs,
    commitPersonalization,
    handleTogglePersonalizationTrait,
    handleResetPersonalization,
    handleSaveCustomInstructions,
    handleSaveGlobalMemory,
    handleSaveHabits,
    handleHabitAction,
    handleSaveSearchKey,
    episodic,
  };
}
