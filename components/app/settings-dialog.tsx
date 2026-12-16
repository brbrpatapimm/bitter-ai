"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  AlignLeft,
  Camera,
  Check,
  ChevronLeft,
  Cpu,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Grid2X2,
  Keyboard,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Type,
  UserRound,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  GatewaysSection,
  type GatewayInfoPayload,
} from "@/components/app/gateways-section";
import { ProvidersSection } from "@/components/app/providers-section";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { presets, springs, staggerDelay } from "@/lib/motion";
import { pickSmartestModel, type AvailableModel } from "@/lib/models";
import {
  APPEARANCE_EVENT,
  APP_FONT_PRESETS,
  BUILTIN_THEME_PRESETS,
  applyAppearanceToDocument,
  buildCustomThemePreset,
  loadAppearanceSettings,
  saveAppearanceSettings,
  type AppearanceSettings,
  type AppearanceThemePreset,
} from "@/lib/appearance-store";
import {
  KEYBIND_DEFINITIONS,
  findKeybindConflict,
  formatChordTokens,
  getDefaultKeybinds,
  keyboardEventToChord,
  loadKeybinds,
  saveKeybinds,
  type KeybindActionId,
  type KeybindDefinition,
  type KeybindGroup,
  type KeybindMap,
} from "@/lib/keybinds-store";
import type {
  CliTokenData,
  EffortLevel,
  LiveUpdateVerbosity,
  OutputStyle,
  PersonalizationConfig,
  PersonalizationTraitId,
  ProfileData,
  ResponseLanguage,
  ResponseLength,
} from "@/lib/types";
import {
  DEFAULT_PERSONALIZATION,
  PERSONALIZATION_PRESETS,
  PERSONALIZATION_TRAITS,
  applyPersonalizationPreset,
  detectMatchingPresetId,
  normalizePersonalizationConfig,
  togglePersonalizationTrait,
} from "@/lib/personalization";

export type SettingsTab =
  | "appearance"
  | "personalization"
  | "agent"
  | "providers"
  | "model"
  | "monitor"
  | "keybinds"
  | "tokens"
  | "account"
  | "general";

type CanonicalSettingsTab = Exclude<SettingsTab, "general">;

export interface MonitorSettingsState {
  enabled: boolean;
  intervalSec: 5 | 10 | 20 | 30;
  captureScreenshots: boolean;
  includeInChat: boolean;
  allowAppControl?: boolean;
  ambientAssistant?: boolean;
}

interface MonitorHistoryItem {
  id: string;
  capturedAt: string;
  activeApp: string;
  activeTitle: string;
  hasScreenshot: boolean;
}

interface MonitorSnapshotPreview {
  id: string;
  capturedAt: string;
  activeApp: string;
  activeTitle: string;
  width?: number;
  height?: number;
  screenshotDataUrl?: string;
  error?: string;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  openCustomProviderSignal?: number;
  profile: ProfileData;
  models: AvailableModel[];
  onProfileChange: (next: ProfileData) => void;
  onMonitorSettingsChange?: (settings: MonitorSettingsState) => void;
  onDefaultEffortChange?: (effort: EffortLevel) => void;
  onModelsUpdated?: () => void;
}

const SETTINGS_NAV: Array<{
  id: CanonicalSettingsTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  keywords: string;
}> = [
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords: "theme dark light color swatch custom font grid ui style",
  },
  {
    id: "personalization",
    label: "Personalization",
    icon: MessageSquare,
    keywords:
      "personalization style tone voice combine traits direct critical mentor casual formal code first tables filler emoji language live updates custom instructions",
  },
  {
    id: "agent",
    label: "Agent",
    icon: SlidersHorizontal,
    keywords: "output style concise detailed memory notes behavior subagents",
  },
  {
    id: "providers",
    label: "Providers",
    icon: Plug,
    keywords:
      "provider login oauth opencode chatgpt claude grok gemini copilot cursor cline pi muse inception deepseek openrouter hermes kimi devin mistral sakelar siliconflow chutes together fireworks perplexity sambanova deepinfra hyperbolic venice nebius featherless",
  },
  {
    id: "model",
    label: "Models & Gateways",
    icon: Cpu,
    keywords:
      "default model effort thinking freellmapi gateway 9router openrouter groq gemini nvidia mistral cloudflare ollama lmstudio custom",
  },
  {
    id: "monitor",
    label: "Monitor",
    icon: Eye,
    keywords: "screen screenshot capture cdp brave chrome browser interval snapshot background",
  },
  {
    id: "keybinds",
    label: "Keybinds",
    icon: Keyboard,
    keywords: "shortcut hotkey keyboard binding command palette sidebar panel chat",
  },
  {
    id: "tokens",
    label: "Tokens",
    icon: KeyRound,
    keywords: "cli api token device revoke key",
  },
  {
    id: "account",
    label: "Account",
    icon: UserRound,
    keywords: "profile user sign out logout",
  },
];

function toCanonicalTab(tab?: SettingsTab): CanonicalSettingsTab {
  if (!tab || tab === "general") return "appearance";
  return tab;
}

function SettingsSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-150 ease-out motion-reduce:transition-none",
          checked
            ? "border-foreground bg-foreground"
            : "border-input bg-secondary hover:border-control-border-hover"
        )}
      >
        <span
          className={cn(
            "inline-block size-4.5 rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none",
            checked ? "translate-x-5.5 bg-background" : "translate-x-0.5 bg-muted-foreground"
          )}
        />
      </span>
    </button>
  );
}

export function SettingsDialog({
  open,
  onOpenChange,
  initialTab,
  openCustomProviderSignal,
  profile,
  models,
  onProfileChange,
  onMonitorSettingsChange,
  onDefaultEffortChange,
  onModelsUpdated,
}: SettingsDialogProps) {
  const router = useRouter();
  const { setTheme } = useTheme();
  const [activeTab, setActiveTab] = React.useState<CanonicalSettingsTab>(
    toCanonicalTab(initialTab)
  );
  const [sidebarSearch, setSidebarSearch] = React.useState("");
  const [internalCustomSignal, setInternalCustomSignal] = React.useState(0);

  // Appearance state
  const [appearance, setAppearance] = React.useState<AppearanceSettings>(() =>
    loadAppearanceSettings()
  );
  const [themeFilter, setThemeFilter] = React.useState<"all" | "dark" | "light" | "custom">("all");
  const [showCustomThemeForm, setShowCustomThemeForm] = React.useState(false);
  const [customThemeName, setCustomThemeName] = React.useState("");
  const [customThemeMode, setCustomThemeMode] = React.useState<"dark" | "light">("dark");
  const [customBg, setCustomBg] = React.useState("#11131a");
  const [customSurface, setCustomSurface] = React.useState("#1a1d29");
  const [customAccent, setCustomAccent] = React.useState("#60a5fa");
  const [customText, setCustomText] = React.useState("#eef2ff");

  // Keybinds state
  const [keybinds, setKeybinds] = React.useState<KeybindMap>(() => loadKeybinds());
  const [keybindFilter, setKeybindFilter] = React.useState("");
  const [recordingId, setRecordingId] = React.useState<KeybindActionId | null>(null);
  const [pendingConflict, setPendingConflict] = React.useState<{
    targetId: KeybindActionId;
    chord: string;
    conflictDef: KeybindDefinition;
  } | null>(null);
  const isMac = React.useMemo(
    () =>
      typeof navigator !== "undefined" &&
      /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent),
    []
  );

  // Tokens state
  const [tokens, setTokens] = React.useState<CliTokenData[]>([]);
  const [tokenName, setTokenName] = React.useState("CLI Laptop");
  const [createdPlaintext, setCreatedPlaintext] = React.useState<string | null>(null);
  const [loadingTokens, setLoadingTokens] = React.useState(false);

  // Screen Monitor tab state
  const [monitorSettings, setMonitorSettings] = React.useState<MonitorSettingsState>({
    enabled: false,
    intervalSec: 10,
    captureScreenshots: true,
    includeInChat: true,
  });
  const [latestVisual, setLatestVisual] = React.useState<MonitorSnapshotPreview | null>(null);
  const [monitorHistory, setMonitorHistory] = React.useState<MonitorHistoryItem[]>([]);
  const [capturingNow, setCapturingNow] = React.useState(false);
  const [savingMonitor, setSavingMonitor] = React.useState(false);

  // Agent Effort, Personalization & Auto-Memory state
  const [defaultEffort, setDefaultEffort] = React.useState<EffortLevel>("high");
  const [personalization, setPersonalization] = React.useState<PersonalizationConfig>(() => ({
    ...DEFAULT_PERSONALIZATION,
    traits: [...DEFAULT_PERSONALIZATION.traits],
  }));
  const [savingPersonalization, setSavingPersonalization] = React.useState(false);
  const [autoMemoryEnabled, setAutoMemoryEnabled] = React.useState(true);
  const [autoSubagentsEnabled, setAutoSubagentsEnabled] = React.useState(true);
  const [globalMemoryDraft, setGlobalMemoryDraft] = React.useState("");
  const [habitsDraft, setHabitsDraft] = React.useState("");
  const [habitsList, setHabitsList] = React.useState<
    Array<{
      id: string;
      scope: string;
      trigger: string;
      action: string;
      safety: "auto" | "confirm";
      status: "confirmed" | "candidate";
    }>
  >([]);
  const [savingHabits, setSavingHabits] = React.useState(false);
  const [savingMemory, setSavingMemory] = React.useState(false);

  // Official Search & Reverse Image API Keys state
  const [searchKeys, setSearchKeys] = React.useState<
    Array<{
      provider: "tavily" | "brave" | "serpapi" | "tineye";
      configured: boolean;
      source: "settings" | "env" | "none";
      masked: string;
    }>
  >([]);
  const [searchKeyDrafts, setSearchKeyDrafts] = React.useState<Record<string, string>>({});
  const [savingSearchKey, setSavingSearchKey] = React.useState<string | null>(null);

  // Embedded / Custom LLM Gateway state
  const [gatewayInfo, setGatewayInfo] = React.useState<GatewayInfoPayload | null>(null);
  const [showGatewayForm, setShowGatewayForm] = React.useState(false);
  const [customGatewayUrl, setCustomGatewayUrl] = React.useState("");
  const [customGatewayKey, setCustomGatewayKey] = React.useState("");
  const [savingGateway, setSavingGateway] = React.useState(false);
  const [cdpStatus, setCdpStatus] = React.useState<{
    connected: boolean;
    port: number;
    browser?: string;
    tabCount: number;
  } | null>(null);
  const [enablingCdp, setEnablingCdp] = React.useState(false);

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

  // Reload appearance & keybinds on open
  React.useEffect(() => {
    if (!open) {
      setRecordingId(null);
      setPendingConflict(null);
      return;
    }
    setAppearance(loadAppearanceSettings());
    setKeybinds(loadKeybinds());
  }, [open]);

  // Live keybind recorder (captures keyboard events before global shortcuts run)
  React.useEffect(() => {
    if (!open || !recordingId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecordingId(null);
        setPendingConflict(null);
        return;
      }

      const chord = keyboardEventToChord(e);
      if (!chord) return;

      const conflict = findKeybindConflict(keybinds, recordingId, chord);
      if (conflict) {
        setPendingConflict({
          targetId: recordingId,
          chord,
          conflictDef: conflict,
        });
        setRecordingId(null);
        return;
      }

      const next: KeybindMap = { ...keybinds, [recordingId]: chord };
      setKeybinds(next);
      saveKeybinds(next);
      setRecordingId(null);
      setPendingConflict(null);
      toast.success("Shortcut updated");
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keybinds, open, recordingId]);

  const appearanceRef = React.useRef<AppearanceSettings>(appearance);
  React.useEffect(() => {
    appearanceRef.current = appearance;
  }, [appearance]);

  React.useEffect(() => {
    const onAppearanceChanged = (ev: Event) => {
      const custom = ev as CustomEvent<AppearanceSettings>;
      const next = custom.detail ?? loadAppearanceSettings();
      appearanceRef.current = next;
      setAppearance(next);
    };
    window.addEventListener(APPEARANCE_EVENT, onAppearanceChanged);
    return () => window.removeEventListener(APPEARANCE_EVENT, onAppearanceChanged);
  }, []);

  const updateAppearance = React.useCallback(
    (patch: Partial<AppearanceSettings>) => {
      const next: AppearanceSettings = { ...appearanceRef.current, ...patch };
      appearanceRef.current = next;
      setAppearance(next);
      saveAppearanceSettings(next);
      applyAppearanceToDocument(next, setTheme);
    },
    [setTheme]
  );

  const handleSaveCustomTheme = () => {
    const preset = buildCustomThemePreset({
      name: customThemeName.trim() || "Custom",
      mode: customThemeMode,
      background: customBg,
      surface: customSurface,
      accent: customAccent,
      text: customText,
    });
    const nextCustom = [preset, ...appearance.customThemes].slice(0, 8);
    updateAppearance({
      customThemes: nextCustom,
      themeId: preset.id,
    });
    setCustomThemeName("");
    setShowCustomThemeForm(false);
    toast.success(`Theme "${preset.name}" saved`);
  };

  const handleDeleteCustomTheme = (id: string) => {
    const nextCustom = appearance.customThemes.filter((t) => t.id !== id);
    updateAppearance({
      customThemes: nextCustom,
      themeId: appearance.themeId === id ? "dark" : appearance.themeId,
    });
  };

  const allThemes = React.useMemo<AppearanceThemePreset[]>(
    () => [...BUILTIN_THEME_PRESETS, ...appearance.customThemes],
    [appearance.customThemes]
  );

  const visibleThemes = React.useMemo(() => {
    if (themeFilter === "dark") return allThemes.filter((t) => t.mode === "dark");
    if (themeFilter === "light") return allThemes.filter((t) => t.mode === "light");
    if (themeFilter === "custom") return allThemes.filter((t) => Boolean(t.isCustom));
    return allThemes;
  }, [allThemes, themeFilter]);

  const defaultKeybinds = React.useMemo(() => getDefaultKeybinds(), []);
  const customizedKeybindCount = React.useMemo(
    () =>
      KEYBIND_DEFINITIONS.filter((d) => keybinds[d.id] !== d.defaultChord).length,
    [keybinds]
  );

  const handleResetSingleKeybind = (id: KeybindActionId) => {
    const next: KeybindMap = { ...keybinds, [id]: defaultKeybinds[id] };
    setKeybinds(next);
    saveKeybinds(next);
    setPendingConflict(null);
  };

  const handleClearKeybind = (id: KeybindActionId) => {
    const next: KeybindMap = { ...keybinds, [id]: "" };
    setKeybinds(next);
    saveKeybinds(next);
    setPendingConflict(null);
  };

  const handleResetAllKeybinds = () => {
    const defaults = getDefaultKeybinds();
    setKeybinds(defaults);
    saveKeybinds(defaults);
    setRecordingId(null);
    setPendingConflict(null);
    toast.success("Keybinds reset");
  };

  const handleSwapConflict = () => {
    if (!pendingConflict) return;
    const { targetId, chord, conflictDef } = pendingConflict;
    const prevChord = keybinds[targetId] || "";
    const next: KeybindMap = {
      ...keybinds,
      [targetId]: chord,
      [conflictDef.id]: prevChord,
    };
    setKeybinds(next);
    saveKeybinds(next);
    setPendingConflict(null);
    toast.success("Shortcuts swapped");
  };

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

  const applyMonitorPayload = React.useCallback(
    (data: {
      settings?: MonitorSettingsState;
      latestVisualSnapshot?: MonitorSnapshotPreview | null;
      latestSnapshot?: MonitorSnapshotPreview | null;
      history?: MonitorHistoryItem[];
      cdp?: { connected: boolean; port: number; browser?: string; tabCount: number };
    }) => {
      if (data.settings) {
        setMonitorSettings(data.settings);
        onMonitorSettingsChange?.(data.settings);
      }
      setLatestVisual(data.latestVisualSnapshot ?? data.latestSnapshot ?? null);
      if (Array.isArray(data.history)) {
        setMonitorHistory(data.history);
      }
      if (data.cdp) {
        setCdpStatus(data.cdp);
      }
    },
    [onMonitorSettingsChange]
  );

  const handleEnableBrowserCdp = async (browser: "brave" | "chrome") => {
    setEnablingCdp(true);
    try {
      const res = await fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable_browser_cdp", browser }),
      });
      const data = await res.json();
      if (data) applyMonitorPayload(data);
      if (data?.cdpActivation?.ok) {
        toast.success(
          data.cdpActivation.detail ||
            `${browser} CDP active (${data.cdp?.tabCount ?? 0} tabs)`
        );
      } else {
        toast.error(data?.cdpActivation?.error || `Failed to enable ${browser} CDP`);
      }
    } catch {
      toast.error(`Failed to enable ${browser} CDP`);
    } finally {
      setEnablingCdp(false);
    }
  };

  React.useEffect(() => {
    if (!open) return;
    setLoadingTokens(true);
    fetch("/api/cli-tokens")
      .then((r) => (r.ok ? r.json() : { tokens: [] }))
      .then((d) => setTokens(d.tokens ?? []))
      .catch(() => {})
      .finally(() => setLoadingTokens(false));

    fetch("/api/monitor", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) applyMonitorPayload(d);
      })
      .catch(() => {});

    fetch("/api/memory", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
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
        }
        if (typeof d.globalMemory === "string") {
          setGlobalMemoryDraft(d.globalMemory);
        }
        if (typeof d.habitsMarkdown === "string") {
          setHabitsDraft(d.habitsMarkdown);
        }
        if (Array.isArray(d.habits)) {
          setHabitsList(d.habits);
        }
      })
      .catch(() => {});

    fetch("/api/gateway", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setGatewayInfo(d);
        if (d.hasCustomOverride) {
          setCustomGatewayUrl(d.baseUrl || "");
        }
      })
      .catch(() => {});

    fetch("/api/search-keys", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.keys)) {
          setSearchKeys(d.keys);
        }
      })
      .catch(() => {});
  }, [open, applyMonitorPayload]);

  const handleSaveSearchKey = async (
    provider: "tavily" | "brave" | "serpapi" | "tineye",
    apiKey: string
  ) => {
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
      if (Array.isArray(data.keys)) {
        setSearchKeys(data.keys);
      }
      setSearchKeyDrafts((prev) => ({ ...prev, [provider]: "" }));
      toast.success(apiKey.trim() ? "Search API key saved" : "Search API key cleared");
    } finally {
      setSavingSearchKey(null);
    }
  };

  const updateAgentPrefs = async (
    patch: {
      autoMemoryEnabled?: boolean;
      autoSubagentsEnabled?: boolean;
      defaultEffort?: EffortLevel;
      outputStyle?: OutputStyle;
      customStylePrompt?: string;
      personalization?: PersonalizationConfig;
    },
    opts?: { silent?: boolean }
  ) => {
    const res = await fetch("/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update_preferences", ...patch }),
    });
    if (res.ok && !opts?.silent) {
      toast.success("Saved");
    }
  };

  const commitPersonalization = (
    next: PersonalizationConfig,
    opts?: { silent?: boolean }
  ) => {
    setPersonalization(next);
    void updateAgentPrefs({ personalization: next }, opts);
  };

  const handleTogglePersonalizationTrait = (traitId: PersonalizationTraitId) => {
    const next: PersonalizationConfig = {
      ...personalization,
      traits: togglePersonalizationTrait(personalization.traits, traitId),
    };
    commitPersonalization(next, { silent: true });
  };

  const handleResetPersonalization = () => {
    const reset: PersonalizationConfig = {
      ...DEFAULT_PERSONALIZATION,
      traits: [...DEFAULT_PERSONALIZATION.traits],
    };
    commitPersonalization(reset);
  };

  const handleSaveCustomInstructions = async () => {
    setSavingPersonalization(true);
    try {
      await updateAgentPrefs({ personalization });
    } finally {
      setSavingPersonalization(false);
    }
  };

  const handleSaveGatewayOverride = async () => {
    const cleanUrl = customGatewayUrl.trim();
    if (!cleanUrl) {
      toast.error("Enter a Base URL");
      return;
    }
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_override",
          baseUrl: cleanUrl,
          apiKey: customGatewayKey.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to save gateway");
        return;
      }
      setGatewayInfo(data);
      setShowGatewayForm(false);
      onModelsUpdated?.();
      toast.success(
        data.connected
          ? `Connected · ${data.readyModelsCount} models`
          : "Gateway saved"
      );
    } finally {
      setSavingGateway(false);
    }
  };

  const handleResetGateway = async () => {
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset_override" }),
      });
      if (res.ok) {
        const data = await res.json();
        setGatewayInfo(data);
        setCustomGatewayUrl("");
        setCustomGatewayKey("");
        setShowGatewayForm(false);
        onModelsUpdated?.();
        toast.success("Reset to built-in gateway");
      }
    } finally {
      setSavingGateway(false);
    }
  };

  const handleTestGateway = async () => {
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_connection" }),
      });
      if (res.ok) {
        const data = await res.json();
        setGatewayInfo(data);
        onModelsUpdated?.();
        if (data.connected) {
          toast.success(`Online · ${data.readyModelsCount} models`);
        } else {
          toast.error("Gateway offline");
        }
      }
    } finally {
      setSavingGateway(false);
    }
  };

  const handleSaveGlobalMemory = async () => {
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
  };

  const handleSaveHabits = async () => {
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
  };

  const handleHabitAction = async (action: "confirm_habit" | "delete_habit", id: string) => {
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
  };

  const updateMonitor = async (patch: Partial<MonitorSettingsState>) => {
    setSavingMonitor(true);
    try {
      const res = await fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_settings", ...patch }),
      });
      if (!res.ok) {
        toast.error("Failed to save");
        return;
      }
      applyMonitorPayload(await res.json());
    } finally {
      setSavingMonitor(false);
    }
  };

  const handleCaptureNow = async () => {
    setCapturingNow(true);
    try {
      const res = await fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "capture_now", includeScreenshot: true }),
      });
      if (!res.ok) {
        toast.error("Capture failed");
        return;
      }
      const data = await res.json();
      applyMonitorPayload(data);
      if (data.snapshot?.error) {
        toast.error(data.snapshot.error);
      } else {
        toast.success("Captured");
      }
    } finally {
      setCapturingNow(false);
    }
  };

  const handleClearMonitorHistory = async () => {
    const res = await fetch("/api/monitor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_history" }),
    });
    if (res.ok) {
      applyMonitorPayload(await res.json());
      toast.success("Cleared");
    }
  };

  const updateProfile = async (patch: Partial<ProfileData>) => {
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
  };

  const handleCreateToken = async () => {
    const res = await fetch("/api/cli-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: tokenName.trim() || "CLI" }),
    });
    if (!res.ok) {
      toast.error("Failed to create token");
      return;
    }
    const data = await res.json();
    setCreatedPlaintext(data.plaintext);
    setTokens((prev) => [data.token, ...prev]);
  };

  const handleRevokeToken = async (id: string) => {
    const res = await fetch(`/api/cli-tokens?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("Failed to revoke");
      return;
    }
    setTokens((prev) => prev.filter((t) => t.id !== id));
    toast.success("Revoked");
  };

  const handleLogout = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    onOpenChange(false);
    router.push("/login");
    router.refresh();
  };

  // Buttery 60fps inertia smooth wheel scrolling for Settings main panel (0% idle CPU burn)
  const settingsMainScrollRef = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!open) return;
    const el = settingsMainScrollRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let targetTop = el.scrollTop;
    let currentTop = el.scrollTop;
    let lastTs = 0;

    const clampScroll = (v: number) =>
      Math.max(0, Math.min(Math.max(0, el.scrollHeight - el.clientHeight), v));

    const step = (ts: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60;
      lastTs = ts;
      const alpha = 1 - Math.exp(-13.5 * dt);
      currentTop += (targetTop - currentTop) * alpha;

      if (Math.abs(targetTop - currentTop) < 0.35) {
        el.scrollTop = targetTop;
        currentTop = targetTop;
        rafId = null;
        lastTs = 0;
        return;
      }

      el.scrollTop = currentTop;
      rafId = window.requestAnimationFrame(step);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) < 0.01) return;
      // Let nested scrollable containers (e.g. code/select popovers) handle their own wheel
      let node = e.target as HTMLElement | null;
      while (node && node !== el) {
        const style = window.getComputedStyle(node);
        const canScrollY =
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight + 2;
        if (canScrollY) return;
        node = node.parentElement;
      }
      if (el.scrollHeight <= el.clientHeight + 1) return;

      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 28;
      else if (e.deltaMode === 2) dy *= el.clientHeight * 0.85;

      if (rafId === null) {
        currentTop = el.scrollTop;
        targetTop = el.scrollTop;
      }
      targetTop = clampScroll(targetTop + dy * 0.96);
      if (rafId === null) {
        lastTs = 0;
        rafId = window.requestAnimationFrame(step);
      }
    };

    const onManualScroll = () => {
      if (rafId === null) {
        currentTop = el.scrollTop;
        targetTop = el.scrollTop;
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", onManualScroll, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onManualScroll);
    };
  }, [open, activeTab]);

  React.useEffect(() => {
    if (!open) return;
    const el = settingsMainScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [open, activeTab]);

  if (!open) return null;

  const activeNavMeta =
    SETTINGS_NAV.find((n) => n.id === activeTab) ?? SETTINGS_NAV[0];

  const keybindGroups: KeybindGroup[] = ["Navigation", "Chat", "Workspace"];
  const activeKeybindQuery = (keybindFilter || sidebarSearch).trim().toLowerCase();

  return (
    <div
      data-settings-view="true"
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground md:flex-row"
    >
      {/* Left Settings Sidebar (top strip on mobile, left rail on desktop) */}
      <aside className="flex w-full shrink-0 flex-col border-b border-border bg-sidebar px-3 py-3 select-none md:w-[236px] md:border-r md:border-b-0 md:py-4">
        <div className="flex items-center justify-between gap-2 px-1">
          <h1 className="text-[18px] font-semibold tracking-tight text-foreground">
            Settings
          </h1>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Back to workspace"
            title="Back"
            className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeft className="size-4" />
          </button>
        </div>

        {/* Sidebar Search */}
        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={sidebarSearch}
            onChange={(e) => setSidebarSearch(e.target.value)}
            placeholder="Search settings..."
            aria-label="Search settings"
            className="pl-9 pr-10 text-xs"
          />
          {sidebarSearch && (
            <button
              type="button"
              onClick={() => setSidebarSearch("")}
              aria-label="Clear search"
              className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        {/* Categories */}
        <nav
          aria-label="Settings sections"
          className="no-scrollbar mt-3 flex flex-row gap-1 overflow-x-auto pb-1 md:flex-1 md:flex-col md:space-y-0.5 md:overflow-x-visible md:overflow-y-auto md:pb-0"
        >
          {filteredNav.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none md:w-full",
                  isActive
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
          {filteredNav.length === 0 && (
            <div className="px-3 py-3 text-xs text-muted-foreground">
              No matches
            </div>
          )}
        </nav>
      </aside>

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
                onClick={handleResetPersonalization}
                className="gap-1.5 text-xs"
              >
                <RotateCcw className="size-3.5" />
                <span>Reset ({personalization.traits.length} active)</span>
              </Button>
            )}
            {activeTab === "keybinds" && customizedKeybindCount > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={handleResetAllKeybinds}
                className="gap-1.5 text-xs"
              >
                <RotateCcw className="size-3.5" />
                <span>Reset all ({customizedKeybindCount})</span>
              </Button>
            )}
          </div>

          <AnimatePresence mode="wait" initial={false}>
            {/* APPEARANCE TAB */}
            {activeTab === "appearance" && (
              <motion.div
                key="appearance"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-3"
              >
                <CardSectionHeading>Theme</CardSectionHeading>

                <Card className="divide-y divide-border">
                  {/* Theme Swatches Row */}
                  <div className="space-y-4 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <Palette className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-0.5">
                          <CardTitle>Color scheme</CardTitle>
                          <CardDescription>
                            Choose a dark, light, or custom palette for the whole app.
                          </CardDescription>
                        </div>
                      </div>

                      <Select
                        value={themeFilter}
                        onValueChange={(val) =>
                          setThemeFilter(val as "all" | "dark" | "light" | "custom")
                        }
                      >
                        <SelectTrigger className="w-[156px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end">
                          <SelectItem value="all">Color Themes</SelectItem>
                          <SelectItem value="dark">Dark</SelectItem>
                          <SelectItem value="light">Light</SelectItem>
                          <SelectItem value="custom">Custom</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Inline Custom Theme Builder */}
                    {showCustomThemeForm && (
                      <div className="space-y-3 rounded-xl border border-border bg-background p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <CardTitle>Custom Theme</CardTitle>
                          <div className="inline-flex rounded-lg border border-input bg-card p-1">
                            {(["dark", "light"] as const).map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setCustomThemeMode(m)}
                                className={cn(
                                  "min-h-9 rounded-md px-3 text-xs font-medium capitalize transition-colors",
                                  customThemeMode === m
                                    ? "bg-secondary text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-5">
                          <Input
                            value={customThemeName}
                            onChange={(e) => setCustomThemeName(e.target.value)}
                            placeholder="Theme name"
                            className="text-xs sm:col-span-1"
                          />
                          {(
                            [
                              { label: "Bg", val: customBg, set: setCustomBg },
                              { label: "Card", val: customSurface, set: setCustomSurface },
                              { label: "Accent", val: customAccent, set: setCustomAccent },
                              { label: "Text", val: customText, set: setCustomText },
                            ] as const
                          ).map((swatch) => (
                            <label
                              key={swatch.label}
                              className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 text-xs text-muted-foreground hover:border-control-border-hover"
                            >
                              <span>{swatch.label}</span>
                              <input
                                type="color"
                                value={swatch.val}
                                onChange={(e) => swatch.set(e.target.value)}
                                className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                              />
                            </label>
                          ))}
                        </div>

                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setShowCustomThemeForm(false)}
                            className="text-xs"
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            onClick={handleSaveCustomTheme}
                            className="text-xs"
                          >
                            Save
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* 3-Column Theme Swatch Grid */}
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      <button
                        type="button"
                        onClick={() => setShowCustomThemeForm((v) => !v)}
                        className="flex min-h-[72px] flex-col justify-between gap-2 rounded-xl border border-input bg-background p-2.5 text-left transition-colors duration-150 hover:border-control-border-hover hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex h-6 w-full items-center justify-center rounded-md bg-secondary text-muted-foreground">
                          <Plus className="size-4" />
                        </div>
                        <span className="text-xs font-medium text-foreground">
                          Add Custom Theme
                        </span>
                      </button>

                      {visibleThemes.map((preset) => {
                        const isSelected = appearance.themeId === preset.id;
                        return (
                          <div
                            key={preset.id}
                            className={cn(
                              "group relative rounded-xl border p-2.5 transition-colors duration-150",
                              isSelected
                                ? "border-foreground bg-secondary/50 ring-1 ring-foreground/25"
                                : "border-border bg-background hover:border-control-border-hover hover:bg-secondary/35"
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => updateAppearance({ themeId: preset.id })}
                              className="flex min-h-[54px] w-full flex-col justify-between gap-2 text-left focus-visible:outline-none"
                            >
                              <div className="grid h-6 w-full grid-cols-4 overflow-hidden rounded-md border border-border">
                                {preset.swatches.map((hex, i) => (
                                  <span
                                    key={`${preset.id}-${i}`}
                                    style={{ backgroundColor: hex }}
                                    className="block h-full w-full"
                                  />
                                ))}
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-medium text-foreground">
                                  {preset.name}
                                </span>
                                {isSelected && (
                                  <Check className="size-3.5 shrink-0 text-foreground" />
                                )}
                              </div>
                            </button>
                            {preset.isCustom && (
                              <button
                                type="button"
                                aria-label={`Delete ${preset.name}`}
                                onClick={() => handleDeleteCustomTheme(preset.id)}
                                className="absolute right-1.5 top-1.5 hidden size-8 items-center justify-center rounded-md bg-background/90 text-muted-foreground hover:text-destructive group-hover:flex"
                              >
                                <X className="size-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Interface Grid Row */}
                  <CardRow>
                    <div className="flex items-start gap-3">
                      <Grid2X2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="space-y-0.5">
                        <CardTitle>Interface Grid</CardTitle>
                        <CardDescription>Show a subtle grid overlay across the workspace.</CardDescription>
                      </div>
                    </div>
                    <SettingsSwitch
                      ariaLabel="Interface Grid"
                      checked={appearance.interfaceGrid}
                      onToggle={() =>
                        updateAppearance({ interfaceGrid: !appearance.interfaceGrid })
                      }
                    />
                  </CardRow>

                  {/* App Font Row */}
                  <div className="space-y-3 p-4">
                    <div className="flex items-start gap-3">
                      <Type className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="space-y-0.5">
                        <CardTitle>App Font</CardTitle>
                        <CardDescription>
                          Active font:{" "}
                          {APP_FONT_PRESETS.find((f) => f.id === appearance.fontId)?.name ||
                            "Inter"}
                        </CardDescription>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pl-7">
                      {APP_FONT_PRESETS.map((font) => {
                        const isSelected = appearance.fontId === font.id;
                        return (
                          <button
                            key={font.id}
                            type="button"
                            title={font.name}
                            onClick={() => updateAppearance({ fontId: font.id })}
                            className={cn(
                              "relative flex size-12 flex-col items-center justify-center rounded-lg border text-[16px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isSelected
                                ? "border-foreground bg-secondary text-foreground"
                                : "border-input bg-background text-muted-foreground hover:border-control-border-hover hover:text-foreground"
                            )}
                            style={{ fontFamily: font.stack }}
                          >
                            {isSelected && (
                              <span className="absolute left-1 top-1 flex size-3.5 items-center justify-center rounded-full bg-foreground text-background">
                                <Check className="size-2.5" />
                              </span>
                            )}
                            <span>Aa</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </Card>
              </motion.div>
            )}

            {/* PERSONALIZATION TAB */}
            {activeTab === "personalization" && (
              <motion.div
                key="personalization"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-6"
              >
                {/* Communication Swatch Cards (mirrors Appearance Color scheme) */}
                <div className="space-y-3">
                  <CardSectionHeading>Communication</CardSectionHeading>

                  <Card>
                    <div className="space-y-4 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                          <div className="space-y-0.5">
                            <CardTitle>Communication style</CardTitle>
                            <CardDescription>
                              Select two or more traits to combine Bitter AI&apos;s voice and formatting.
                            </CardDescription>
                          </div>
                        </div>

                        <div className="inline-flex rounded-lg border border-input bg-background p-1">
                          {PERSONALIZATION_PRESETS.map((preset) => {
                            const isActivePreset =
                              detectMatchingPresetId(personalization) === preset.id;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() =>
                                  commitPersonalization(
                                    applyPersonalizationPreset(personalization, preset.id),
                                    { silent: true }
                                  )
                                }
                                className={cn(
                                  "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors duration-150",
                                  isActivePreset
                                    ? "bg-secondary text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 3-Column Style Swatch Grid */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {PERSONALIZATION_TRAITS.map((trait) => {
                          const isSelected = personalization.traits.includes(trait.id);
                          return (
                            <button
                              key={trait.id}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => handleTogglePersonalizationTrait(trait.id)}
                              className={cn(
                                "flex flex-col justify-between gap-2 rounded-xl border p-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                isSelected
                                  ? "border-foreground bg-secondary/50 ring-1 ring-foreground/25"
                                  : "border-border bg-background hover:border-control-border-hover hover:bg-secondary/35"
                              )}
                            >
                              <div className="flex h-7 w-full flex-col justify-center gap-1 rounded-md border border-border bg-card px-2">
                                {trait.wireWidths.map((w, idx) => (
                                  <span
                                    key={`${trait.id}-wire-${idx}`}
                                    style={{ width: `${w}%` }}
                                    className={cn(
                                      "block h-[3px] rounded-full",
                                      idx === 0 ? "bg-foreground/35" : "bg-foreground/15"
                                    )}
                                  />
                                ))}
                              </div>
                              <div className="space-y-0.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate text-xs font-medium text-foreground">
                                    {trait.label}
                                  </span>
                                  {isSelected && (
                                    <Check className="size-3.5 shrink-0 text-foreground" />
                                  )}
                                </div>
                                <p className="text-[11.5px] leading-snug text-muted-foreground">
                                  {trait.description}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </Card>
                </div>

                {/* Output & Delivery */}
                <div className="space-y-3">
                  <CardSectionHeading>Output &amp; Delivery</CardSectionHeading>

                  <Card className="divide-y divide-border">
                    {/* Response Length */}
                    <CardRow className="flex-wrap">
                      <div className="flex items-start gap-3">
                        <AlignLeft className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-0.5">
                          <CardTitle>Response length</CardTitle>
                          <CardDescription>
                            Control how concise or thorough explanations are outside code blocks.
                          </CardDescription>
                        </div>
                      </div>
                      <div className="inline-flex rounded-lg border border-input bg-background p-1">
                        {(
                          [
                            { id: "short", label: "Short" },
                            { id: "balanced", label: "Balanced" },
                            { id: "detailed", label: "Detailed" },
                          ] as const satisfies ReadonlyArray<{ id: ResponseLength; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              commitPersonalization(
                                { ...personalization, responseLength: opt.id },
                                { silent: true }
                              )
                            }
                            className={cn(
                              "min-h-8 rounded-md px-3 text-xs font-medium transition-colors duration-150",
                              personalization.responseLength === opt.id
                                ? "bg-secondary text-foreground"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </CardRow>

                    {/* Default Language */}
                    <CardRow className="flex-wrap">
                      <div className="flex items-start gap-3">
                        <Globe className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-0.5">
                          <CardTitle>Language</CardTitle>
                          <CardDescription>
                            Default reply language when you do not request a specific one.
                          </CardDescription>
                        </div>
                      </div>
                      <Select
                        value={personalization.language}
                        onValueChange={(val) =>
                          commitPersonalization(
                            { ...personalization, language: val as ResponseLanguage },
                            { silent: true }
                          )
                        }
                      >
                        <SelectTrigger className="w-[168px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end">
                          <SelectItem value="auto">Match prompt</SelectItem>
                          <SelectItem value="indotech">Indo-Tech</SelectItem>
                          <SelectItem value="id">Indonesian</SelectItem>
                          <SelectItem value="en">English</SelectItem>
                        </SelectContent>
                      </Select>
                    </CardRow>

                    {/* Live Updates */}
                    <CardRow className="flex-wrap">
                      <div className="flex items-start gap-3">
                        <Activity className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-0.5">
                          <CardTitle>Live updates</CardTitle>
                          <CardDescription>
                            Short progress notes shown above agent steps during multi-step work.
                          </CardDescription>
                        </div>
                      </div>
                      <div className="inline-flex rounded-lg border border-input bg-background p-1">
                        {(
                          [
                            { id: "off", label: "Off" },
                            { id: "brief", label: "Brief" },
                            { id: "detailed", label: "Detailed" },
                          ] as const satisfies ReadonlyArray<{
                            id: LiveUpdateVerbosity;
                            label: string;
                          }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              commitPersonalization(
                                { ...personalization, liveUpdate: opt.id },
                                { silent: true }
                              )
                            }
                            className={cn(
                              "min-h-8 rounded-md px-3 text-xs font-medium transition-colors duration-150",
                              personalization.liveUpdate === opt.id
                                ? "bg-secondary text-foreground"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </CardRow>

                    {/* Custom Style Instruction */}
                    <div className="space-y-3 p-4">
                      <div className="flex items-start gap-3">
                        <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-0.5">
                          <CardTitle>Custom style instruction</CardTitle>
                          <CardDescription>
                            Optional guidance always combined with your selected traits.
                          </CardDescription>
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        value={personalization.customInstructions}
                        onChange={(e) =>
                          setPersonalization((prev) => ({
                            ...prev,
                            customInstructions: e.target.value,
                          }))
                        }
                        placeholder="Add custom communication rules (optional)..."
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                      />
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={savingPersonalization}
                          onClick={handleSaveCustomInstructions}
                          className="text-xs"
                        >
                          {savingPersonalization && <Loader2 className="size-3.5 animate-spin" />}
                          <span>Save</span>
                        </Button>
                      </div>
                    </div>
                  </Card>
                </div>
              </motion.div>
            )}

            {/* AGENT TAB */}
            {activeTab === "agent" && (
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
                  {/* Personalization Shortcut */}
                  <CardRow>
                    <div className="space-y-0.5">
                      <CardTitle>Communication &amp; output style</CardTitle>
                      <CardDescription>
                        {personalization.traits.length} combined traits active. Manage voice, formatting, and language in Personalization.
                      </CardDescription>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setActiveTab("personalization")}
                      className="text-xs"
                    >
                      Customize
                    </Button>
                  </CardRow>

                  {/* Auto-Spawn Sub-Agents */}
                  <div className="p-4">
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
                        onToggle={() => {
                          const next = !autoSubagentsEnabled;
                          setAutoSubagentsEnabled(next);
                          void updateAgentPrefs({ autoSubagentsEnabled: next });
                        }}
                      />
                    </div>
                  </div>

                  {/* Auto Memory */}
                  <div className="space-y-3 p-4">
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-0.5">
                        <CardTitle>Auto-memory</CardTitle>
                        <CardDescription>Remember your working preferences locally.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Auto-memory"
                        checked={autoMemoryEnabled}
                        onToggle={() => {
                          const next = !autoMemoryEnabled;
                          setAutoMemoryEnabled(next);
                          void updateAgentPrefs({ autoMemoryEnabled: next });
                        }}
                      />
                    </div>

                    {autoMemoryEnabled && (
                      <div className="space-y-2.5">
                        <textarea
                          rows={3}
                          value={globalMemoryDraft}
                          onChange={(e) => setGlobalMemoryDraft(e.target.value)}
                          placeholder="Global notes..."
                          className="w-full rounded-lg border border-input bg-background px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                        />
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={savingMemory}
                            onClick={handleSaveGlobalMemory}
                            className="text-xs"
                          >
                            {savingMemory && <Loader2 className="size-3.5 animate-spin" />}
                            <span>Save</span>
                          </Button>
                        </div>

                        {/* Global Behavioral Habits (~/.bitter-ai/HABITS.md) */}
                        <div className="space-y-2 border-t border-border/60 pt-3">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-medium text-foreground">
                                Global Habits (HABITS.md)
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                Scope-filtered recurring workflows across all sessions ([global] or [project:...]).
                              </p>
                            </div>
                            <span className="font-mono text-[10.5px] text-muted-foreground">
                              {habitsList.filter((h) => h.status === "confirmed").length} active
                            </span>
                          </div>

                          {habitsList.length > 0 && (
                            <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border/70 bg-background/60 p-2">
                              {habitsList.map((h) => (
                                <div
                                  key={h.id}
                                  className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11.5px] hover:bg-secondary/50"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="mr-1.5 rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                                      {h.scope}
                                    </span>
                                    <span className="text-foreground/90">{h.action}</span>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1">
                                    {h.status === "candidate" && (
                                      <button
                                        type="button"
                                        disabled={savingHabits}
                                        onClick={() => void handleHabitAction("confirm_habit", h.id)}
                                        className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-foreground hover:bg-secondary/80"
                                      >
                                        Enable
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={savingHabits}
                                      aria-label="Remove habit"
                                      onClick={() => void handleHabitAction("delete_habit", h.id)}
                                      className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                                    >
                                      ×
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <textarea
                            rows={3}
                            value={habitsDraft}
                            onChange={(e) => setHabitsDraft(e.target.value)}
                            placeholder="- [global | trigger:after_build | safety:auto] Automatically run smoke test after build succeeds."
                            className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                          />
                          <div className="flex justify-end">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={savingHabits}
                              onClick={handleSaveHabits}
                              className="text-xs"
                            >
                              {savingHabits && <Loader2 className="size-3.5 animate-spin" />}
                              <span>Save Habits</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </Card>

                {/* Official Search & Visual Research APIs */}
                <Card className="divide-y divide-border/70 p-0">
                  <div className="space-y-1 p-4">
                    <CardTitle>Search &amp; Visual APIs</CardTitle>
                    <CardDescription>
                      Optional official API keys to boost Deep Research accuracy and enable Reverse Image Search. Keys stay stored locally in ~/.bitter-ai.
                    </CardDescription>
                  </div>
                  {(
                    [
                      {
                        provider: "tavily" as const,
                        label: "Tavily Search API",
                        desc: "High-precision web & news results fused into Deep Research.",
                        placeholder: "tvly-...",
                      },
                      {
                        provider: "brave" as const,
                        label: "Brave Search API",
                        desc: "Independent global & regional web/news index with direct URLs.",
                        placeholder: "BSA...",
                      },
                      {
                        provider: "serpapi" as const,
                        label: "Google Lens (SerpAPI)",
                        desc: "Public reverse image search for articles, objects, and origins.",
                        placeholder: "SerpAPI key...",
                      },
                      {
                        provider: "tineye" as const,
                        label: "TinEye API",
                        desc: "Exact & cropped image match (supports URLs and local uploads).",
                        placeholder: "TinEye API key...",
                      },
                    ]
                  ).map((item) => {
                    const status = searchKeys.find((k) => k.provider === item.provider);
                    const draft = searchKeyDrafts[item.provider] ?? "";
                    const isSaving = savingSearchKey === item.provider;
                    return (
                      <div key={item.provider} className="space-y-2 p-4">
                        <div className="flex items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-foreground">
                                {item.label}
                              </span>
                              {status?.configured ? (
                                <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-[10px] text-foreground/80">
                                  {status.source === "env" ? "Env" : "Active"} · {status.masked}
                                </span>
                              ) : (
                                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                                  Optional
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground">{item.desc}</p>
                          </div>
                          {status?.configured && status.source === "settings" && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isSaving}
                              onClick={() => handleSaveSearchKey(item.provider, "")}
                              className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                            >
                              Clear
                            </Button>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="password"
                            value={draft}
                            onChange={(e) =>
                              setSearchKeyDrafts((prev) => ({
                                ...prev,
                                [item.provider]: e.target.value,
                              }))
                            }
                            placeholder={
                              status?.configured ? "Paste new key to replace..." : item.placeholder
                            }
                            className="h-8 flex-1 font-mono text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isSaving || !draft.trim()}
                            onClick={() => handleSaveSearchKey(item.provider, draft)}
                            className="h-8 px-3 text-xs"
                          >
                            {isSaving && <Loader2 className="mr-1 size-3 animate-spin" />}
                            Save
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </Card>
              </motion.div>
            )}

            {/* PROVIDERS TAB */}
            {activeTab === "providers" && (
              <motion.div
                key="providers"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
              >
                <ProvidersSection
                  onOpenCustomProvider={() => {
                    setInternalCustomSignal((n) => n + 1);
                    setActiveTab("model");
                  }}
                  onModelsUpdated={onModelsUpdated}
                />
              </motion.div>
            )}

            {/* MODELS & GATEWAYS TAB */}
            {activeTab === "model" && (
              <motion.div
                key="model"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-6"
              >
                <section className="space-y-2.5">
                  <CardSectionHeading>Defaults</CardSectionHeading>

                  <Card className="divide-y divide-border">
                    <CardRow className="flex-wrap sm:flex-nowrap">
                      <div className="space-y-0.5">
                        <CardTitle>Default model</CardTitle>
                        <CardDescription>Model selected automatically for new chats.</CardDescription>
                      </div>
                      <Select
                        value={
                          profile.default_model === "fast"
                            ? "balanced"
                            : profile.default_model
                        }
                        onValueChange={(value) => updateProfile({ default_model: value })}
                      >
                        <SelectTrigger className="w-full sm:w-[250px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end" className="max-w-[320px]">
                          <SelectItem value="smartest">
                            <span className="block max-w-[260px] truncate">
                              {(() => {
                                const best = pickSmartestModel(models);
                                return best ? `Smartest (${best.name})` : "Smartest";
                              })()}
                            </span>
                          </SelectItem>
                          <SelectItem value="balanced">Balanced</SelectItem>
                          {models.slice(0, 14).map((m) => (
                            <SelectItem key={m.id} value={`custom:${m.id}`}>
                              <span className="block max-w-[260px] truncate">
                                {m.name}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </CardRow>

                    <CardRow className="flex-wrap sm:flex-nowrap">
                      <div className="space-y-0.5">
                        <CardTitle>Thinking effort</CardTitle>
                        <CardDescription>Reasoning depth applied to complex tasks.</CardDescription>
                      </div>
                      <Select
                        value={defaultEffort}
                        onValueChange={(val: EffortLevel) => {
                          setDefaultEffort(val);
                          onDefaultEffortChange?.(val);
                          void updateAgentPrefs({ defaultEffort: val });
                        }}
                      >
                        <SelectTrigger className="w-full sm:w-[156px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end">
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="max">Max</SelectItem>
                        </SelectContent>
                      </Select>
                    </CardRow>
                  </Card>
                </section>

                {/* Built-in Primary Gateway */}
                {gatewayInfo && (
                  <section className="space-y-2.5">
                    <CardSectionHeading>Local Engine</CardSectionHeading>
                    <Card className="space-y-3 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <CardTitle className="flex items-center gap-2">
                            <span
                              className={cn(
                                "size-2 rounded-full",
                                gatewayInfo.connected ? "bg-positive" : "bg-destructive"
                              )}
                            />
                            <span>
                              {gatewayInfo.mode === "custom"
                                ? "Custom Gateway"
                                : gatewayInfo.mode === "embedded"
                                  ? "Built-in FreeLLMAPI"
                                  : "Local FreeLLMAPI"}
                            </span>
                          </CardTitle>
                          <CardDescription className="font-mono">
                            {gatewayInfo.connected
                              ? `${gatewayInfo.readyModelsCount} models ready`
                              : "Offline"}
                          </CardDescription>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="icon-lg"
                            variant="outline"
                            disabled={savingGateway}
                            title="Refresh"
                            aria-label="Refresh gateway"
                            onClick={handleTestGateway}
                          >
                            <RefreshCw
                              className={cn("size-4", savingGateway && "animate-spin")}
                            />
                          </Button>
                          {gatewayInfo.mode !== "custom" && (
                            <a
                              href={gatewayInfo.dashboardUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
                            >
                              <span>Dashboard</span>
                              <ExternalLink className="size-3.5 text-muted-foreground" />
                            </a>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setShowGatewayForm((v) => !v)}
                            className="text-xs"
                          >
                            {showGatewayForm ? "Close" : "Configure"}
                          </Button>
                        </div>
                      </div>

                      {showGatewayForm && (
                        <div className="space-y-3 border-t border-border pt-3.5">
                          <div className="flex flex-wrap gap-1.5">
                            {[
                              { label: "9Router", url: "http://localhost:20128/v1" },
                              { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
                              {
                                label: "Google AI Studio",
                                url: "https://generativelanguage.googleapis.com/v1beta/openai",
                              },
                              { label: "Groq", url: "https://api.groq.com/openai/v1" },
                              { label: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1" },
                              { label: "Mistral", url: "https://api.mistral.ai/v1" },
                            ].map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => setCustomGatewayUrl(preset.url)}
                                className="min-h-9 rounded-md border border-input bg-secondary/60 px-2.5 font-mono text-xs text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <Input
                              value={customGatewayUrl}
                              onChange={(e) => setCustomGatewayUrl(e.target.value)}
                              placeholder="Base URL"
                              className="font-mono text-xs"
                            />
                            <Input
                              type="password"
                              value={customGatewayKey}
                              onChange={(e) => setCustomGatewayKey(e.target.value)}
                              placeholder="API key"
                              className="font-mono text-xs"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            {gatewayInfo.hasCustomOverride ? (
                              <Button
                                type="button"
                                variant="ghost"
                                disabled={savingGateway}
                                onClick={handleResetGateway}
                                className="text-xs text-muted-foreground hover:text-foreground"
                              >
                                Reset
                              </Button>
                            ) : (
                              <span />
                            )}
                            <Button
                              type="button"
                              disabled={savingGateway}
                              onClick={handleSaveGatewayOverride}
                              className="text-xs"
                            >
                              {savingGateway && <Loader2 className="size-3.5 animate-spin" />}
                              <span>Save</span>
                            </Button>
                          </div>
                        </div>
                      )}
                    </Card>
                  </section>
                )}

                {/* Gateways */}
                {gatewayInfo && (
                  <section className="space-y-2.5">
                    <CardSectionHeading>Free Routers & Gateways</CardSectionHeading>
                    <GatewaysSection
                      gatewayInfo={gatewayInfo}
                      openCustomFormSignal={
                        (openCustomProviderSignal ?? 0) + internalCustomSignal
                      }
                      onGatewayInfoChange={setGatewayInfo}
                      onModelsUpdated={onModelsUpdated}
                    />
                  </section>
                )}
              </motion.div>
            )}

            {/* MONITOR TAB */}
            {activeTab === "monitor" && (
              <motion.div
                key="monitor"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-6"
              >
                <section className="space-y-2.5">
                  <CardSectionHeading>Screen & Control</CardSectionHeading>

                  <Card className="divide-y divide-border">
                    <CardRow>
                      <div className="space-y-0.5">
                        <CardTitle>Background monitor</CardTitle>
                        <CardDescription>Track active windows locally on this PC.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Background monitor"
                        checked={monitorSettings.enabled}
                        disabled={savingMonitor}
                        onToggle={() => updateMonitor({ enabled: !monitorSettings.enabled })}
                      />
                    </CardRow>

                    <CardRow>
                      <div className="space-y-0.5">
                        <CardTitle>Visual screenshots</CardTitle>
                        <CardDescription>Keep the latest capture in memory only.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Visual screenshots"
                        checked={monitorSettings.captureScreenshots}
                        disabled={savingMonitor}
                        onToggle={() =>
                          updateMonitor({
                            captureScreenshots: !monitorSettings.captureScreenshots,
                          })
                        }
                      />
                    </CardRow>

                    <CardRow>
                      <div className="space-y-0.5">
                        <CardTitle>Share screen context</CardTitle>
                        <CardDescription>Include active window context in chat prompts.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Share screen context"
                        checked={monitorSettings.includeInChat}
                        disabled={savingMonitor}
                        onToggle={() =>
                          updateMonitor({ includeInChat: !monitorSettings.includeInChat })
                        }
                      />
                    </CardRow>

                    <CardRow>
                      <div className="space-y-0.5">
                        <CardTitle>Device control</CardTitle>
                        <CardDescription>Allow /control-device desktop actions.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Device control"
                        checked={monitorSettings.allowAppControl !== false}
                        disabled={savingMonitor}
                        onToggle={() =>
                          updateMonitor({
                            allowAppControl: monitorSettings.allowAppControl === false,
                          })
                        }
                      />
                    </CardRow>

                    <CardRow>
                      <div className="space-y-0.5">
                        <CardTitle>Error assistant</CardTitle>
                        <CardDescription>Show a quiet toast when window errors appear.</CardDescription>
                      </div>
                      <SettingsSwitch
                        ariaLabel="Error assistant"
                        checked={Boolean(monitorSettings.ambientAssistant)}
                        disabled={savingMonitor}
                        onToggle={() =>
                          updateMonitor({
                            ambientAssistant: !monitorSettings.ambientAssistant,
                          })
                        }
                      />
                    </CardRow>

                    <CardRow className="flex-wrap sm:flex-nowrap">
                      <div className="space-y-0.5">
                        <CardTitle className="flex items-center gap-2">
                          <span
                            className={cn(
                              "size-2 rounded-full",
                              cdpStatus?.connected ? "bg-positive" : "bg-muted-foreground"
                            )}
                          />
                          <span>Browser CDP</span>
                        </CardTitle>
                        <CardDescription>
                          {cdpStatus?.connected
                            ? `${cdpStatus.browser || "Browser"} · ${cdpStatus.tabCount} tabs connected`
                            : "Background tab control on port 9222."}
                        </CardDescription>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant={cdpStatus?.connected ? "outline" : "secondary"}
                          disabled={enablingCdp}
                          onClick={() => void handleEnableBrowserCdp("brave")}
                          className="text-xs"
                        >
                          {enablingCdp && <Loader2 className="size-3.5 animate-spin" />}
                          <span>{cdpStatus?.connected ? "Reconnect Brave" : "Brave"}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={enablingCdp}
                          onClick={() => void handleEnableBrowserCdp("chrome")}
                          className="text-xs"
                        >
                          <span>Chrome</span>
                        </Button>
                      </div>
                    </CardRow>

                    <CardRow className="flex-wrap sm:flex-nowrap">
                      <CardTitle>Capture interval</CardTitle>
                      <div className="inline-flex gap-1.5">
                        {([5, 10, 20, 30] as const).map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            disabled={savingMonitor}
                            onClick={() => updateMonitor({ intervalSec: sec })}
                            className={cn(
                              "min-h-11 min-w-11 rounded-lg border px-3 font-mono text-xs transition-colors",
                              monitorSettings.intervalSec === sec
                                ? "border-foreground bg-secondary font-medium text-foreground"
                                : "border-input text-muted-foreground hover:border-control-border-hover hover:text-foreground"
                            )}
                          >
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </CardRow>
                  </Card>
                </section>

                {/* Snapshots */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <CardSectionHeading>Snapshots</CardSectionHeading>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={capturingNow}
                        onClick={handleCaptureNow}
                        className="gap-1.5 text-xs"
                      >
                        {capturingNow ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Camera className="size-3.5" />
                        )}
                        <span>Capture</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={monitorHistory.length === 0 && !latestVisual}
                        onClick={handleClearMonitorHistory}
                        className="gap-1.5 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                        <span>Clear</span>
                      </Button>
                    </div>
                  </div>

                  {latestVisual?.screenshotDataUrl && (
                    <Card className="overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={latestVisual.screenshotDataUrl}
                        alt="Latest snapshot"
                        className="max-h-48 w-full object-cover"
                      />
                      <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
                        <span className="truncate font-medium text-foreground">
                          {latestVisual.activeApp}
                          {latestVisual.activeTitle ? ` · ${latestVisual.activeTitle}` : ""}
                        </span>
                        <span className="shrink-0 font-mono text-xs">
                          {latestVisual.capturedAt.slice(11, 19)}
                        </span>
                      </div>
                    </Card>
                  )}

                  {monitorHistory.length > 0 && (
                    <Card className="max-h-40 divide-y divide-border overflow-y-auto">
                      {monitorHistory.slice(0, 8).map((item) => (
                        <div
                          key={item.id}
                          className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-xs"
                        >
                          <span className="truncate text-text-secondary">
                            <span className="font-medium text-foreground">{item.activeApp}</span>
                            {item.activeTitle ? ` · ${item.activeTitle}` : ""}
                          </span>
                          <span className="shrink-0 font-mono text-xs text-muted-foreground">
                            {item.capturedAt.slice(11, 19)}
                          </span>
                        </div>
                      ))}
                    </Card>
                  )}
                </section>
              </motion.div>
            )}

            {/* KEYBINDS TAB */}
            {activeTab === "keybinds" && (
              <motion.div
                key="keybinds"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="relative w-full max-w-[280px]">
                    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={keybindFilter}
                      onChange={(e) => setKeybindFilter(e.target.value)}
                      placeholder="Filter shortcuts"
                      aria-label="Filter shortcuts"
                      className="pl-9 text-xs"
                    />
                  </div>
                  <span className="text-xs text-muted-foreground">
                    Click any shortcut to rebind
                  </span>
                </div>

                {pendingConflict && (
                  <Card className="flex flex-wrap items-center justify-between gap-3 border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
                    <span className="text-foreground">
                      <span className="font-mono font-medium">
                        {formatChordTokens(pendingConflict.chord, isMac).join(" + ")}
                      </span>{" "}
                      is already used by{" "}
                      <span className="font-medium">
                        {pendingConflict.conflictDef.label}
                      </span>
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleSwapConflict}
                        className="text-xs"
                      >
                        Swap
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setPendingConflict(null)}
                        className="text-xs"
                      >
                        Cancel
                      </Button>
                    </div>
                  </Card>
                )}

                {keybindGroups.map((group) => {
                  const groupItems = KEYBIND_DEFINITIONS.filter((def) => {
                    if (def.group !== group) return false;
                    if (!activeKeybindQuery) return true;
                    const chordStr = formatChordTokens(keybinds[def.id], isMac)
                      .join("+")
                      .toLowerCase();
                    return (
                      def.label.toLowerCase().includes(activeKeybindQuery) ||
                      chordStr.includes(activeKeybindQuery) ||
                      group.toLowerCase().includes(activeKeybindQuery)
                    );
                  });

                  if (groupItems.length === 0) return null;

                  return (
                    <section key={group} className="space-y-2.5">
                      <CardSectionHeading>{group}</CardSectionHeading>

                      <Card className="divide-y divide-border">
                        {groupItems.map((def) => {
                          const currentChord = keybinds[def.id] || "";
                          const isRecording = recordingId === def.id;
                          const isModified = currentChord !== def.defaultChord;
                          const tokensList = formatChordTokens(currentChord, isMac);

                          return (
                            <CardRow key={def.id} className="flex-wrap sm:flex-nowrap">
                              <div className="flex items-center gap-2">
                                <CardTitle>{def.label}</CardTitle>
                                {isModified && (
                                  <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                    Custom
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPendingConflict(null);
                                    setRecordingId((prev) =>
                                      prev === def.id ? null : def.id
                                    );
                                  }}
                                  className={cn(
                                    "inline-flex min-h-11 min-w-[104px] items-center justify-center gap-1 rounded-lg border px-3 py-1.5 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    isRecording
                                      ? "animate-pulse border-foreground bg-secondary text-foreground"
                                      : "border-input bg-background text-foreground hover:border-control-border-hover hover:bg-secondary/60"
                                  )}
                                >
                                  {isRecording ? (
                                    <span className="font-medium">Press keys...</span>
                                  ) : tokensList.length > 0 ? (
                                    tokensList.map((tok, idx) => (
                                      <kbd
                                        key={`${def.id}-${idx}`}
                                        className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
                                      >
                                        {tok}
                                      </kbd>
                                    ))
                                  ) : (
                                    <span className="text-muted-foreground">Unbound</span>
                                  )}
                                </button>

                                {isModified && (
                                  <Button
                                    type="button"
                                    size="icon-lg"
                                    variant="ghost"
                                    aria-label={`Reset ${def.label}`}
                                    title="Reset"
                                    onClick={() => handleResetSingleKeybind(def.id)}
                                    className="text-muted-foreground hover:text-foreground"
                                  >
                                    <RotateCcw className="size-4" />
                                  </Button>
                                )}

                                {currentChord && !isRecording && (
                                  <Button
                                    type="button"
                                    size="icon-lg"
                                    variant="ghost"
                                    aria-label={`Clear ${def.label}`}
                                    title="Unbind"
                                    onClick={() => handleClearKeybind(def.id)}
                                    className="text-muted-foreground hover:text-destructive"
                                  >
                                    <X className="size-4" />
                                  </Button>
                                )}
                              </div>
                            </CardRow>
                          );
                        })}
                      </Card>
                    </section>
                  );
                })}
              </motion.div>
            )}

            {/* TOKENS TAB */}
            {activeTab === "tokens" && (
              <motion.div
                key="tokens"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-3"
              >
                <CardSectionHeading>CLI Tokens</CardSectionHeading>

                <Card className="space-y-4 p-4">
                  <div className="flex min-w-0 max-w-[460px] gap-2">
                    <Input
                      value={tokenName}
                      onChange={(e) => setTokenName(e.target.value)}
                      placeholder="Device name"
                      className="min-w-0 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      className="shrink-0 text-xs"
                      onClick={handleCreateToken}
                    >
                      <Plus className="size-4" />
                      <span>Create</span>
                    </Button>
                  </div>

                  <AnimatePresence initial={false}>
                    {createdPlaintext && (
                      <motion.div
                        key="created-token"
                        {...presets.collapse}
                        className="overflow-hidden"
                      >
                        <div className="min-w-0 rounded-xl border border-input bg-background p-3.5">
                          <p className="text-xs font-medium text-foreground">
                            Shown once — copy this token now.
                          </p>
                          <div className="mt-2 flex min-w-0 items-center gap-2">
                            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                              {createdPlaintext}
                            </code>
                            <CopyButton
                              value={createdPlaintext}
                              variant="outline"
                              size="sm"
                              copyLabel="Copy"
                              copiedLabel="Copied"
                              successTone="neutral"
                              className="min-h-11 shrink-0 px-3 text-xs"
                            >
                              Copy
                            </CopyButton>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="divide-y divide-border rounded-xl border border-border bg-background">
                    {loadingTokens ? (
                      <p className="p-3.5 text-xs text-muted-foreground">Loading...</p>
                    ) : tokens.length === 0 ? (
                      <p className="p-3.5 text-xs text-muted-foreground">No active tokens</p>
                    ) : (
                      <AnimatePresence initial={false}>
                        {tokens.map((t, idx) => (
                          <motion.div
                            key={t.id}
                            layout
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.96 }}
                            transition={{
                              ...springs.smooth,
                              delay: staggerDelay(idx, 0.025),
                            }}
                            className="flex min-h-12 items-center justify-between px-4 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-foreground">{t.name}</span>
                              <span className="ml-2 font-mono text-xs text-muted-foreground">
                                {t.token_prefix}
                              </span>
                            </div>
                            <Button
                              type="button"
                              size="icon-lg"
                              variant="ghost"
                              aria-label={`Revoke ${t.name}`}
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => handleRevokeToken(t.id)}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </motion.div>
                        ))}
                      </AnimatePresence>
                    )}
                  </div>
                </Card>
              </motion.div>
            )}

            {/* ACCOUNT TAB */}
            {activeTab === "account" && (
              <motion.div
                key="account"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="space-y-3"
              >
                <CardSectionHeading>Profile</CardSectionHeading>

                <Card>
                  <CardRow className="flex-wrap sm:flex-nowrap">
                    <div className="space-y-0.5">
                      <CardDescription>Active profile</CardDescription>
                      <CardTitle className="text-sm">
                        {profile.name || "Bitter AI User"}
                      </CardTitle>
                    </div>
                    <Button type="button" variant="outline" onClick={handleLogout} className="text-xs">
                      <LogOut className="size-4" />
                      <span>Sign out</span>
                    </Button>
                  </CardRow>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
