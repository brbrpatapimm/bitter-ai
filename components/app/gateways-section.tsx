"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  TablerAlertCircleFilledIcon,
  TablerBoltFilledIcon,
  TablerCircleCheckFilledIcon,
  TablerKeyFilledIcon,
  TablerPlugFilledIcon,
  TablerRefreshFilledIcon,
  TablerServerFilledIcon,
} from "@/components/ui/tabler-icons";

export interface GatewayProviderItem {
  id: string;
  name: string;
  description: string;
  category?: "local" | "free" | "paid" | "custom";
  tag?: "Local" | "Free" | "Paid" | "Custom";
  requiresKey?: boolean;
  requiresAccountId?: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
  defaultBaseUrl?: string;
  baseUrl: string;
  accountId?: string;
  enabled: boolean;
  connected?: boolean;
  hasKey: boolean;
  keyPreview: string;
  curatedModelsCount: number;
  modelsCount?: number;
  selectedModels?: string[];
  availableModels?: string[];
  isCustom?: boolean;
  protocol?: "openai" | "anthropic";
  manualModels?: string[];
  includeInAutoPool?: boolean;
  maxConcurrency?: number;
  autoOrderIndex?: number;
  rateLimited?: boolean;
  customHeaders?: Record<string, string>;
}

export interface GatewayInfoPayload {
  mode: "custom" | "embedded" | "env";
  baseUrl: string;
  dashboardUrl: string;
  connected: boolean;
  readyModelsCount: number;
  hasCustomOverride: boolean;
  autoOrder?: string[];
  cloudProviders?: GatewayProviderItem[];
}

interface PresetCardMeta {
  id: string;
  name: string;
  tag: "Local" | "Free";
  group: "local" | "free";
  defaultBaseUrl: string;
  requiresKey: boolean;
  requiresAccountId?: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
}

const PRESET_CARDS: readonly PresetCardMeta[] = [
  {
    id: "9router",
    name: "9Router",
    tag: "Local",
    group: "local",
    defaultBaseUrl: "http://localhost:20128/v1",
    requiresKey: false,
    docsUrl: "https://github.com/decolua/9router",
  },
  {
    id: "ollama",
    name: "Ollama / LM Studio",
    tag: "Local",
    group: "local",
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    docsUrl: "https://ollama.com",
  },
  {
    id: "openrouter",
    name: "OpenRouter Free",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    dataPolicyUrl: "https://openrouter.ai/privacy",
  },
  {
    id: "groq",
    name: "Groq",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    dataPolicyUrl: "https://www.groq.com/privacy-policy",
  },
  {
    id: "gemini",
    name: "Google AI Studio",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresKey: true,
    dataPolicyUrl: "https://ai.google.dev/gemini-api/docs/privacy",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    requiresKey: true,
    dataPolicyUrl: "https://www.nvidia.com/en-us/about-nvidia/privacy-policy/",
  },
  {
    id: "mistral",
    name: "Mistral",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresKey: true,
    dataPolicyUrl: "https://mistral.ai/privacy/",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1",
    requiresKey: true,
    requiresAccountId: true,
    dataPolicyUrl: "https://developers.cloudflare.com/workers-ai/platform/data-usage/",
  },
];

function parseHeadersText(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function serializeHeadersText(headers?: Record<string, string>): string {
  if (!headers) return "";
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

interface GatewaysSectionProps {
  gatewayInfo: GatewayInfoPayload;
  openCustomFormSignal?: number;
  onGatewayInfoChange: (next: GatewayInfoPayload) => void;
  onModelsUpdated?: () => void;
}

export function GatewaysSection({
  gatewayInfo,
  openCustomFormSignal,
  onGatewayInfoChange,
  onModelsUpdated,
}: GatewaysSectionProps) {
  const providers = React.useMemo(
    () => gatewayInfo.cloudProviders ?? [],
    [gatewayInfo.cloudProviders]
  );
  const providerById = React.useMemo(
    () => new Map(providers.map((p) => [p.id, p])),
    [providers]
  );

  const connectedProviders = React.useMemo(() => {
    const list = providers.filter((p) => p.connected);
    const tierRank = (p: GatewayProviderItem) => {
      if (p.category === "local" || p.tag === "Local") return 0;
      if (p.category === "free" || p.tag === "Free") return 1;
      if (p.category === "custom" || p.isCustom) return 2;
      return 3;
    };
    return [...list].sort((a, b) => {
      const tDiff = tierRank(a) - tierRank(b);
      if (tDiff !== 0) return tDiff;
      const oA = a.autoOrderIndex ?? 999;
      const oB = b.autoOrderIndex ?? 999;
      if (oA !== oB) return oA - oB;
      return a.name.localeCompare(b.name);
    });
  }, [providers]);

  const activeCount = React.useMemo(
    () => connectedProviders.filter((p) => p.enabled).length,
    [connectedProviders]
  );

  // Panel / form navigation state
  const [showAddPicker, setShowAddPicker] = React.useState(false);
  const [showOtherGroup, setShowOtherGroup] = React.useState(false);
  const [activePresetId, setActivePresetId] = React.useState<string | null>(null);
  const [editingCustomId, setEditingCustomId] = React.useState<string | null>(null);
  const [isCustomMode, setIsCustomMode] = React.useState(false);
  const [expandedRowId, setExpandedRowId] = React.useState<string | null>(null);
  const [appliesNextRunNotice, setAppliesNextRunNotice] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  // Local server toggle inside Ollama / LM Studio preset
  const [localBackendChoice, setLocalBackendChoice] = React.useState<"ollama" | "lmstudio">(
    "ollama"
  );

  // Form fields
  const [nameDraft, setNameDraft] = React.useState("");
  const [urlDraft, setUrlDraft] = React.useState("");
  const [accountIdDraft, setAccountIdDraft] = React.useState("");
  const [keyDraft, setKeyDraft] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [protocolDraft, setProtocolDraft] = React.useState<"openai" | "anthropic">("openai");
  const [autoModeDraft, setAutoModeDraft] = React.useState(true);
  const [concurrencyDraft, setConcurrencyDraft] = React.useState(2);
  const [headersDraft, setHeadersDraft] = React.useState("");
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  // 9Router one-shot detection state
  const [router9Status, setRouter9Status] = React.useState<{
    checking: boolean;
    checked: boolean;
    reachable: boolean;
    requiresKey: boolean;
  }>({ checking: false, checked: false, reachable: false, requiresKey: false });

  // Model fetch & chooser state
  const [fetchingModels, setFetchingModels] = React.useState(false);
  const [fetchResult, setFetchResult] = React.useState<{
    ok: boolean;
    message: string;
    error?: boolean;
  } | null>(null);
  const [fetchedModels, setFetchedModels] = React.useState<string[]>([]);
  const [selectedModels, setSelectedModels] = React.useState<string[]>([]);
  const [showModelSearch, setShowModelSearch] = React.useState(false);
  const [modelSearchQuery, setModelSearchQuery] = React.useState("");
  const [savingForm, setSavingForm] = React.useState(false);

  const lastHandledSignalRef = React.useRef(0);
  const autoFetchDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const resolvedFormProviderId = React.useMemo(() => {
    if (isCustomMode) return editingCustomId;
    if (activePresetId === "ollama") return localBackendChoice;
    return activePresetId;
  }, [activePresetId, editingCustomId, isCustomMode, localBackendChoice]);

  const activePresetMeta = React.useMemo(
    () =>
      activePresetId
        ? PRESET_CARDS.find((c) => c.id === activePresetId) ?? null
        : null,
    [activePresetId]
  );

  const activeProviderMeta = React.useMemo(
    () => (resolvedFormProviderId ? providerById.get(resolvedFormProviderId) : undefined),
    [providerById, resolvedFormProviderId]
  );

  const isPaidForm = activeProviderMeta?.category === "paid";

  const closeForm = React.useCallback(() => {
    if (autoFetchDebounceRef.current) {
      clearTimeout(autoFetchDebounceRef.current);
      autoFetchDebounceRef.current = null;
    }
    setActivePresetId(null);
    setEditingCustomId(null);
    setIsCustomMode(false);
    setShowAdvanced(false);
    setShowKey(false);
    setFetchResult(null);
    setFetchedModels([]);
    setSelectedModels([]);
    setShowModelSearch(false);
    setModelSearchQuery("");
  }, []);

  const run9RouterDetect = React.useCallback(async () => {
    setRouter9Status({ checking: true, checked: false, reachable: false, requiresKey: false });
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "detect_9router" }),
      });
      const data = (await res.json()) as {
        reachable?: boolean;
        requiresKey?: boolean;
        models?: string[];
      };
      const reachable = Boolean(data.reachable);
      const models = Array.isArray(data.models) ? data.models : [];
      setRouter9Status({
        checking: false,
        checked: true,
        reachable,
        requiresKey: Boolean(data.requiresKey),
      });
      if (reachable && models.length > 0) {
        setFetchedModels(models);
        setSelectedModels((prev) => (prev.length > 0 ? prev : models));
        setFetchResult({
          ok: true,
          message: `Detected · ${models.length} model${models.length === 1 ? "" : "s"}`,
        });
      } else if (reachable) {
        setFetchResult({ ok: true, message: "Detected" });
      } else {
        setFetchResult({ ok: false, message: "Not running", error: true });
      }
    } catch {
      setRouter9Status({ checking: false, checked: true, reachable: false, requiresKey: false });
      setFetchResult({ ok: false, message: "Not running", error: true });
    }
  }, []);

  const openPresetForm = React.useCallback(
    (presetId: string) => {
      closeForm();
      setShowAddPicker(false);
      setIsCustomMode(false);
      setActivePresetId(presetId);

      const initialId = presetId === "lmstudio" ? "lmstudio" : presetId;
      if (presetId === "lmstudio") {
        setActivePresetId("ollama");
        setLocalBackendChoice("lmstudio");
      } else if (presetId === "ollama") {
        setLocalBackendChoice("ollama");
      }

      const existing = providerById.get(initialId);
      const cardMeta = PRESET_CARDS.find((c) => c.id === initialId);

      setNameDraft(existing?.name || cardMeta?.name || initialId);
      setUrlDraft(
        existing?.baseUrl ||
          (initialId === "cloudflare"
            ? ""
            : cardMeta?.defaultBaseUrl || existing?.defaultBaseUrl || "")
      );
      setAccountIdDraft(existing?.accountId || "");
      setKeyDraft("");
      setProtocolDraft(existing?.protocol === "anthropic" ? "anthropic" : "openai");
      setAutoModeDraft(
        existing?.category === "paid"
          ? false
          : existing?.includeInAutoPool ?? true
      );
      setConcurrencyDraft(
        existing?.maxConcurrency ?? (existing?.category === "local" ? 4 : 2)
      );
      setHeadersDraft(serializeHeadersText(existing?.customHeaders));
      setShowAdvanced(Boolean(existing?.customHeaders));

      const existingModels = existing?.availableModels ?? [];
      setFetchedModels(existingModels);
      setSelectedModels(
        existing?.selectedModels && existing.selectedModels.length > 0
          ? existing.selectedModels
          : existingModels
      );
      setShowModelSearch(false);
      setModelSearchQuery("");

      if (initialId === "9router") {
        void run9RouterDetect();
      }
    },
    [closeForm, providerById, run9RouterDetect]
  );

  const openCustomForm = React.useCallback(
    (existing?: GatewayProviderItem) => {
      closeForm();
      setShowAddPicker(false);
      setIsCustomMode(true);
      if (existing) {
        setEditingCustomId(existing.id);
        setNameDraft(existing.name);
        setUrlDraft(existing.baseUrl);
        setProtocolDraft(existing.protocol === "anthropic" ? "anthropic" : "openai");
        setAutoModeDraft(Boolean(existing.includeInAutoPool));
        setConcurrencyDraft(existing.maxConcurrency ?? 2);
        const hText = serializeHeadersText(existing.customHeaders);
        setHeadersDraft(hText);
        setShowAdvanced(Boolean(hText));
        const existingList = existing.availableModels ?? existing.manualModels ?? [];
        setFetchedModels(existingList);
        setSelectedModels(
          existing.selectedModels && existing.selectedModels.length > 0
            ? existing.selectedModels
            : existingList
        );
      } else {
        setEditingCustomId(null);
        setNameDraft("");
        setUrlDraft("");
        setProtocolDraft("openai");
        setAutoModeDraft(false);
        setConcurrencyDraft(2);
        setHeadersDraft("");
        setShowAdvanced(false);
        setFetchedModels([]);
        setSelectedModels([]);
      }
      setKeyDraft("");
      setAccountIdDraft("");
    },
    [closeForm]
  );

  React.useEffect(() => {
    if (
      openCustomFormSignal &&
      openCustomFormSignal !== lastHandledSignalRef.current
    ) {
      lastHandledSignalRef.current = openCustomFormSignal;
      openCustomForm();
    }
  }, [openCustomForm, openCustomFormSignal]);

  const handleFetchModels = React.useCallback(
    async (overrideUrl?: string) => {
      const targetId = resolvedFormProviderId ?? undefined;
      const targetUrl =
        overrideUrl ||
        (targetId === "cloudflare" && accountIdDraft.trim()
          ? `https://api.cloudflare.com/client/v4/accounts/${accountIdDraft.trim()}/ai/v1`
          : urlDraft.trim());

      if (!targetUrl) {
        setFetchResult({
          ok: false,
          error: true,
          message:
            targetId === "cloudflare" ? "Account ID required" : "URL required",
        });
        return null;
      }

      setFetchingModels(true);
      setFetchResult(null);
      try {
        const res = await fetch("/api/gateway", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "fetch_preset_models",
            ...(targetId ? { id: targetId } : {}),
            protocol: protocolDraft,
            baseUrl: targetUrl,
            ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
            ...(accountIdDraft.trim() ? { accountId: accountIdDraft.trim() } : {}),
            customHeaders: parseHeadersText(headersDraft),
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          models?: string[];
          message?: string;
        };
        const modelsList = Array.isArray(data.models) ? data.models : [];
        if (data.ok) {
          setFetchedModels(modelsList);
          setSelectedModels(modelsList);
          setFetchResult({
            ok: true,
            message:
              data.message ||
              `Connected · ${modelsList.length} model${modelsList.length === 1 ? "" : "s"}`,
          });
          return modelsList;
        } else {
          setFetchResult({
            ok: false,
            error: true,
            message: data.message || "Connection failed",
          });
          return null;
        }
      } catch {
        setFetchResult({ ok: false, error: true, message: "Not reachable" });
        return null;
      } finally {
        setFetchingModels(false);
      }
    },
    [
      accountIdDraft,
      headersDraft,
      keyDraft,
      protocolDraft,
      resolvedFormProviderId,
      urlDraft,
    ]
  );

  // Auto-fetch models when user pastes a key into a free cloud preset
  React.useEffect(() => {
    if (isCustomMode || !activePresetId) return;
    if (activePresetId === "9router" || activePresetId === "ollama") return;
    if (activePresetId === "cloudflare" && !accountIdDraft.trim()) return;
    if (keyDraft.trim().length < 10) return;

    if (autoFetchDebounceRef.current) {
      clearTimeout(autoFetchDebounceRef.current);
    }
    autoFetchDebounceRef.current = setTimeout(() => {
      void handleFetchModels();
    }, 550);

    return () => {
      if (autoFetchDebounceRef.current) {
        clearTimeout(autoFetchDebounceRef.current);
      }
    };
  }, [
    accountIdDraft,
    activePresetId,
    handleFetchModels,
    isCustomMode,
    keyDraft,
  ]);

  const handleSaveForm = async () => {
    if (isCustomMode) {
      const cleanName = nameDraft.trim();
      const cleanUrl = urlDraft.trim();
      if (!cleanName || !cleanUrl) {
        setFetchResult({
          ok: false,
          error: true,
          message: !cleanName ? "Name required" : "Base URL required",
        });
        return;
      }
      setSavingForm(true);
      try {
        const res = await fetch("/api/gateway", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_custom_provider",
            ...(editingCustomId ? { id: editingCustomId } : {}),
            name: cleanName,
            protocol: protocolDraft,
            baseUrl: cleanUrl,
            ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
            enabled: true,
            manualModels: selectedModels.length > 0 ? selectedModels : fetchedModels,
            selectedModels,
            lastFetchedModels: fetchedModels,
            includeInAutoPool: autoModeDraft,
            maxConcurrency: concurrencyDraft,
            customHeaders: parseHeadersText(headersDraft),
          }),
        });
        const data = (await res.json()) as GatewayInfoPayload & { error?: string };
        if (!res.ok) {
          setFetchResult({
            ok: false,
            error: true,
            message: data.error || "Save failed",
          });
          return;
        }
        onGatewayInfoChange(data);
        onModelsUpdated?.();
        setAppliesNextRunNotice(true);
        closeForm();
        toast.success(`Saved ${cleanName}`);
      } finally {
        setSavingForm(false);
      }
      return;
    }

    if (!resolvedFormProviderId) return;

    // For local keyless gateways like Ollama/LM Studio, fetch models on Save if none loaded yet
    let modelsToSave = fetchedModels;
    let selectedToSave = selectedModels;
    if (modelsToSave.length === 0 && resolvedFormProviderId !== "9router") {
      const autoFetched = await handleFetchModels();
      if (autoFetched && autoFetched.length > 0) {
        modelsToSave = autoFetched;
        selectedToSave = autoFetched;
      }
    }

    setSavingForm(true);
    try {
      const targetUrl =
        resolvedFormProviderId === "cloudflare" && accountIdDraft.trim()
          ? `https://api.cloudflare.com/client/v4/accounts/${accountIdDraft.trim()}/ai/v1`
          : urlDraft.trim();

      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_preset_provider",
          id: resolvedFormProviderId,
          ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
          ...(targetUrl ? { baseUrl: targetUrl } : {}),
          ...(accountIdDraft.trim() ? { accountId: accountIdDraft.trim() } : {}),
          protocol: protocolDraft,
          enabled: true,
          selectedModels: selectedToSave,
          lastFetchedModels: modelsToSave,
          includeInAutoPool: isPaidForm ? false : autoModeDraft,
          maxConcurrency: concurrencyDraft,
          customHeaders: parseHeadersText(headersDraft),
        }),
      });
      const data = (await res.json()) as GatewayInfoPayload & { error?: string };
      if (!res.ok) {
        setFetchResult({
          ok: false,
          error: true,
          message: data.error || "Save failed",
        });
        return;
      }
      onGatewayInfoChange(data);
      onModelsUpdated?.();
      setAppliesNextRunNotice(true);
      closeForm();
      toast.success("Gateway saved");
    } finally {
      setSavingForm(false);
    }
  };

  const handleRefreshRow = async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh_provider_models", id }),
      });
      const data = (await res.json()) as GatewayInfoPayload & {
        refreshed?: { ok: boolean; count: number; message: string };
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || "Refresh failed");
        return;
      }
      onGatewayInfoChange(data);
      onModelsUpdated?.();
      if (data.refreshed?.ok) {
        toast.success(`Refreshed · ${data.refreshed.count} models`);
      } else {
        toast.error(data.refreshed?.message || "Refresh failed");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveRow = async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove_cloud_provider", id }),
      });
      if (res.ok) {
        const data = (await res.json()) as GatewayInfoPayload;
        onGatewayInfoChange(data);
        onModelsUpdated?.();
        setAppliesNextRunNotice(true);
        if (expandedRowId === id) setExpandedRowId(null);
        toast.success("Gateway removed");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleRowAuto = async (item: GatewayProviderItem) => {
    if (item.category === "paid") return;
    setBusyId(item.id);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_provider_settings",
          id: item.id,
          includeInAutoPool: !item.includeInAutoPool,
        }),
      });
      if (res.ok) {
        onGatewayInfoChange((await res.json()) as GatewayInfoPayload);
        onModelsUpdated?.();
        setAppliesNextRunNotice(true);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleRowEnabled = async (item: GatewayProviderItem) => {
    setBusyId(item.id);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_provider_settings",
          id: item.id,
          enabled: !item.enabled,
        }),
      });
      if (res.ok) {
        onGatewayInfoChange((await res.json()) as GatewayInfoPayload);
        onModelsUpdated?.();
        setAppliesNextRunNotice(true);
      }
    } finally {
      setBusyId(null);
    }
  };

  const autoEligibleList = React.useMemo(
    () =>
      connectedProviders.filter(
        (p) => p.enabled && p.includeInAutoPool && p.category !== "paid"
      ),
    [connectedProviders]
  );

  const handleMoveAutoOrder = async (id: string, delta: -1 | 1) => {
    const ids = autoEligibleList.map((p) => p.id);
    const idx = ids.indexOf(id);
    const swapIdx = idx + delta;
    if (idx < 0 || swapIdx < 0 || swapIdx >= ids.length) return;
    const nextIds = [...ids];
    [nextIds[idx], nextIds[swapIdx]] = [nextIds[swapIdx], nextIds[idx]];

    setBusyId(id);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reorder_auto_providers", order: nextIds }),
      });
      if (res.ok) {
        onGatewayInfoChange((await res.json()) as GatewayInfoPayload);
        onModelsUpdated?.();
        setAppliesNextRunNotice(true);
      }
    } finally {
      setBusyId(null);
    }
  };

  const filteredModels = React.useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((id) => id.toLowerCase().includes(q));
  }, [fetchedModels, modelSearchQuery]);

  const toggleModelSelection = (modelId: string) => {
    setSelectedModels((prev) =>
      prev.includes(modelId)
        ? prev.filter((id) => id !== modelId)
        : [...prev, modelId]
    );
  };

  const showForm = isCustomMode || activePresetId !== null;
  const errorMessageId = React.useId();

  return (
    <Card className="space-y-3 p-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <TablerPlugFilledIcon className="text-foreground" />
          <span className="text-sm font-medium text-foreground">Gateways</span>
          <span className="text-xs text-muted-foreground">
            {activeCount} active
          </span>
          {appliesNextRunNotice && (
            <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
              Applies to next run
            </span>
          )}
        </div>
        <Button
          type="button"
          variant={showAddPicker || showForm ? "secondary" : "outline"}
          onClick={() => {
            if (showForm) {
              closeForm();
            } else {
              setShowAddPicker((v) => !v);
            }
          }}
          className="gap-1.5 text-xs"
        >
          {showAddPicker || showForm ? (
            <X className="size-4" />
          ) : (
            <Plus className="size-4" />
          )}
          <span>{showAddPicker || showForm ? "Close" : "Add"}</span>
        </Button>
      </div>

      {/* Presets Picker (2-tap add flow) */}
      {(showAddPicker || (connectedProviders.length === 0 && !showForm)) && (
        <div className="space-y-3 rounded-xl border border-border bg-background p-3.5">
          {/* Local presets */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <TablerServerFilledIcon className="size-3.5" />
              <span>Local</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {PRESET_CARDS.filter((p) => p.group === "local").map((preset) => {
                const isAdded =
                  preset.id === "ollama"
                    ? Boolean(
                        providerById.get("ollama")?.connected ||
                          providerById.get("lmstudio")?.connected
                      )
                    : Boolean(providerById.get(preset.id)?.connected);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => openPresetForm(preset.id)}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left transition-colors duration-150 ease-out hover:border-control-border-hover hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                  >
                    <span className="truncate text-xs font-medium text-foreground">
                      {preset.name}
                    </span>
                    <span className="shrink-0 rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                      {isAdded ? "Added" : preset.tag}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Free presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <TablerBoltFilledIcon className="size-3.5" />
                <span>Free routers</span>
              </div>
              <span className="text-xs text-muted-foreground">Limits vary</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {PRESET_CARDS.filter((p) => p.group === "free").map((preset) => {
                const isAdded = providerById.get(preset.id)?.connected;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => openPresetForm(preset.id)}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left transition-colors duration-150 ease-out hover:border-control-border-hover hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                  >
                    <span className="truncate text-xs font-medium text-foreground">
                      {preset.name}
                    </span>
                    <span className="shrink-0 rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                      {isAdded ? "Added" : preset.tag}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Other -> Custom provider */}
          <div className="border-t border-border pt-2">
            <button
              type="button"
              onClick={() => setShowOtherGroup((v) => !v)}
              aria-expanded={showOtherGroup}
              className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors duration-150 ease-out hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>Other</span>
              <ChevronDown
                className={cn(
                  "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
                  showOtherGroup && "rotate-180"
                )}
              />
            </button>
            {showOtherGroup && (
              <div className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openCustomForm()}
                  className="w-full justify-between text-xs"
                >
                  <span>Custom provider</span>
                  <Plus className="size-4" />
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Preset / Custom Add & Edit Form */}
      {showForm && (
        <div className="space-y-3 rounded-xl border border-border bg-background p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {isCustomMode ? (
                <TablerKeyFilledIcon className="text-foreground" />
              ) : activeProviderMeta?.category === "local" ||
                activePresetMeta?.group === "local" ? (
                <TablerServerFilledIcon className="text-foreground" />
              ) : (
                <TablerBoltFilledIcon className="text-foreground" />
              )}
              <span className="truncate text-sm font-medium text-foreground">
                {isCustomMode
                  ? editingCustomId
                    ? "Edit provider"
                    : "Custom provider"
                  : activeProviderMeta?.name || activePresetMeta?.name || nameDraft}
              </span>
              {!isCustomMode && (
                <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                  {activeProviderMeta?.tag || activePresetMeta?.tag}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              {activeProviderMeta?.dataPolicyUrl || activePresetMeta?.dataPolicyUrl ? (
                <a
                  href={
                    activeProviderMeta?.dataPolicyUrl || activePresetMeta?.dataPolicyUrl
                  }
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  <span>Data policy</span>
                  <ExternalLink className="size-3.5" />
                </a>
              ) : null}
              {!isCustomMode &&
                (activeProviderMeta?.tag === "Free" ||
                  activePresetMeta?.tag === "Free") && (
                  <span className="text-xs text-muted-foreground">
                    Limits vary
                  </span>
                )}
            </div>
          </div>

          {/* 9Router special one-shot detection card */}
          {!isCustomMode && activePresetId === "9router" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
              <div className="flex items-center gap-2">
                {router9Status.checking ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : router9Status.reachable ? (
                  <TablerCircleCheckFilledIcon className="text-positive" />
                ) : (
                  <TablerAlertCircleFilledIcon className="text-muted-foreground" />
                )}
                <span className="text-xs font-medium text-foreground">
                  {router9Status.checking
                    ? "Checking local"
                    : router9Status.reachable
                      ? "Detected"
                      : "Not running"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {router9Status.reachable ? (
                  <Button
                    type="button"
                    disabled={savingForm}
                    onClick={() => void handleSaveForm()}
                    className="text-xs"
                  >
                    {savingForm && <Loader2 className="size-3.5 animate-spin" />}
                    <span>Connect</span>
                  </Button>
                ) : (
                  <>
                    <a
                      href="https://github.com/decolua/9router"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground hover:border-control-border-hover hover:bg-secondary"
                    >
                      <span>9Router</span>
                      <ExternalLink className="size-3.5" />
                    </a>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={router9Status.checking}
                      onClick={() => void run9RouterDetect()}
                      className="text-xs"
                    >
                      Retry
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Ollama / LM Studio local backend selector */}
          {!isCustomMode && activePresetId === "ollama" && (
            <div className="space-y-2">
              <Label className="text-xs font-medium text-foreground">
                Local runtime
              </Label>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-input bg-card p-1">
                {(
                  [
                    { id: "ollama", label: "Ollama", url: "http://localhost:11434/v1" },
                    { id: "lmstudio", label: "LM Studio", url: "http://localhost:1234/v1" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      const saved = providerById.get(item.id);
                      setLocalBackendChoice(item.id);
                      setUrlDraft(saved?.baseUrl || item.url);
                      setNameDraft(item.label);
                      const modelsList = saved?.availableModels ?? [];
                      setFetchedModels(modelsList);
                      setSelectedModels(
                        saved?.selectedModels && saved.selectedModels.length > 0
                          ? saved.selectedModels
                          : modelsList
                      );
                      setFetchResult(null);
                    }}
                    className={cn(
                      "min-h-10 rounded-md px-3 text-xs font-medium transition-colors duration-150 ease-out motion-reduce:transition-none",
                      localBackendChoice === item.id
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={fetchingModels}
                onClick={() => void handleFetchModels()}
                className="w-full text-xs"
              >
                {fetchingModels && <Loader2 className="size-3.5 animate-spin" />}
                <span>Connect</span>
              </Button>
            </div>
          )}

          {/* Custom provider name & URL */}
          {isCustomMode && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="gw-custom-name" className="text-xs font-medium text-foreground">
                  Name
                </Label>
                <Input
                  id="gw-custom-name"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="Gateway name"
                  className="text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gw-custom-url" className="text-xs font-medium text-foreground">
                  Base URL
                </Label>
                <Input
                  id="gw-custom-url"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  placeholder="https endpoint"
                  aria-describedby={errorMessageId}
                  className="font-mono text-xs"
                />
              </div>
            </div>
          )}

          {/* Cloudflare Account ID */}
          {!isCustomMode && resolvedFormProviderId === "cloudflare" && (
            <div className="space-y-1.5">
              <Label htmlFor="gw-account-id" className="text-xs font-medium text-foreground">
                Account ID
              </Label>
              <Input
                id="gw-account-id"
                value={accountIdDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setAccountIdDraft(val);
                  if (val.trim()) {
                    setUrlDraft(
                      `https://api.cloudflare.com/client/v4/accounts/${val.trim()}/ai/v1`
                    );
                  }
                }}
                placeholder="Account ID"
                className="font-mono text-xs"
              />
            </div>
          )}

          {/* API Key field */}
          {(isCustomMode ||
            resolvedFormProviderId === "9router" ||
            activeProviderMeta?.requiresKey ||
            activePresetMeta?.requiresKey) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="gw-api-key" className="text-xs font-medium text-foreground">
                  {resolvedFormProviderId === "cloudflare" ? "API token" : "API key"}
                </Label>
                {(isCustomMode || resolvedFormProviderId === "9router") && (
                  <span className="text-xs text-muted-foreground">Optional</span>
                )}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Input
                    id="gw-api-key"
                    type={showKey ? "text" : "password"}
                    value={keyDraft}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder={
                      activeProviderMeta?.hasKey ? "Saved key" : "Paste key"
                    }
                    aria-describedby={errorMessageId}
                    className="pr-11 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? "Hide key" : "Show key"}
                    className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={fetchingModels}
                  onClick={() => void handleFetchModels()}
                  className="shrink-0 text-xs"
                >
                  {fetchingModels ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    "Connect"
                  )}
                </Button>
              </div>
            </div>
          )}

          {/* Inline validation / connection status */}
          <div id={errorMessageId} aria-live="polite" className="min-h-5">
            {fetchResult && (
              <div
                className={cn(
                  "flex items-center gap-1.5 text-xs",
                  fetchResult.ok ? "text-foreground" : "text-destructive"
                )}
              >
                {fetchResult.ok ? (
                  <TablerCircleCheckFilledIcon className="size-4 text-positive" />
                ) : (
                  <TablerAlertCircleFilledIcon className="size-4 text-destructive" />
                )}
                <span>{fetchResult.message}</span>
              </div>
            )}
          </div>

          {/* Fetched Models Chooser */}
          {fetchedModels.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  Models ({selectedModels.length}/{fetchedModels.length})
                </span>
                <div className="flex items-center gap-1.5">
                  {fetchedModels.length > 6 && (
                    <Button
                      type="button"
                      size="sm"
                      variant={showModelSearch ? "secondary" : "ghost"}
                      onClick={() => {
                        setShowModelSearch((v) => !v);
                        if (showModelSearch) setModelSearchQuery("");
                      }}
                      className="gap-1.5 text-xs"
                    >
                      <Search className="size-3.5" />
                      <span>Search</span>
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedModels(fetchedModels)}
                    className="min-h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedModels([])}
                    className="min-h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    None
                  </button>
                </div>
              </div>

              {showModelSearch && fetchedModels.length > 6 && (
                <Input
                  value={modelSearchQuery}
                  onChange={(e) => setModelSearchQuery(e.target.value)}
                  placeholder="Search models"
                  className="font-mono text-xs"
                />
              )}

              <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
                {filteredModels.map((modelId) => {
                  const checked = selectedModels.includes(modelId);
                  return (
                    <label
                      key={modelId}
                      className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-xs hover:bg-secondary/60"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModelSelection(modelId)}
                        className="size-4 accent-foreground"
                      />
                      <span className="truncate font-mono text-foreground">
                        {modelId}
                      </span>
                    </label>
                  );
                })}
                {filteredModels.length === 0 && (
                  <div className="py-2 text-center text-xs text-muted-foreground">
                    No match
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Advanced disclosure */}
          <div className="border-t border-border pt-2">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>Advanced</span>
              <ChevronDown
                className={cn(
                  "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
                  showAdvanced && "rotate-180"
                )}
              />
            </button>

            {showAdvanced && (
              <div className="mt-2 space-y-3 rounded-lg border border-border bg-card p-3">
                {!isCustomMode && (
                  <div className="space-y-1.5">
                    <Label htmlFor="gw-adv-url" className="text-xs font-medium text-foreground">
                      Base URL
                    </Label>
                    <Input
                      id="gw-adv-url"
                      value={urlDraft}
                      onChange={(e) => setUrlDraft(e.target.value)}
                      placeholder="Endpoint URL"
                      className="font-mono text-xs"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-foreground">
                      API format
                    </Label>
                    <div className="grid grid-cols-2 rounded-lg border border-input bg-background p-1">
                      {(["openai", "anthropic"] as const).map((proto) => (
                        <button
                          key={proto}
                          type="button"
                          onClick={() => setProtocolDraft(proto)}
                          className={cn(
                            "min-h-9 rounded-md px-2 text-xs font-medium transition-colors duration-150",
                            protocolDraft === proto
                              ? "bg-secondary text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {proto === "openai" ? "OpenAI" : "Anthropic"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="gw-adv-cap" className="text-xs font-medium text-foreground">
                      Concurrency
                    </Label>
                    <Input
                      id="gw-adv-cap"
                      type="number"
                      min={1}
                      max={16}
                      value={concurrencyDraft}
                      onChange={(e) =>
                        setConcurrencyDraft(
                          Math.max(1, Math.min(16, Number(e.target.value) || 2))
                        )
                      }
                      className="font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="flex min-h-12 items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
                  <span className="text-xs font-medium text-foreground">
                    Auto mode
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-label="Auto mode"
                    aria-checked={isPaidForm ? false : autoModeDraft}
                    disabled={isPaidForm}
                    onClick={() => setAutoModeDraft((v) => !v)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-end rounded-lg disabled:opacity-45"
                  >
                    <span
                      className={cn(
                        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150",
                        (isPaidForm ? false : autoModeDraft)
                          ? "border-foreground bg-foreground"
                          : "border-input bg-secondary hover:border-control-border-hover"
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block size-4.5 rounded-full transition-transform duration-150",
                          (isPaidForm ? false : autoModeDraft)
                            ? "translate-x-5.5 bg-background"
                            : "translate-x-0.5 bg-muted-foreground"
                        )}
                      />
                    </span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="gw-adv-headers" className="text-xs font-medium text-foreground">
                      Headers
                    </Label>
                    <span className="text-xs text-muted-foreground">Optional</span>
                  </div>
                  <textarea
                    id="gw-adv-headers"
                    rows={2}
                    value={headersDraft}
                    onChange={(e) => setHeadersDraft(e.target.value)}
                    placeholder="Header: Value"
                    className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Save / Cancel */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              onClick={closeForm}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={savingForm}
              onClick={() => void handleSaveForm()}
              className="text-xs"
            >
              {savingForm && <Loader2 className="size-3.5 animate-spin" />}
              <span>Save</span>
            </Button>
          </div>
        </div>
      )}

      {/* Connected List */}
      {connectedProviders.length > 0 ? (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
          {connectedProviders.map((cp) => {
            const isExpanded = expandedRowId === cp.id;
            const isBusy = busyId === cp.id;
            const statusText = !cp.enabled
              ? "Paused"
              : cp.rateLimited
                ? "Rate limited"
                : "Ready";
            const dotClass = !cp.enabled
              ? "bg-muted-foreground"
              : cp.rateLimited
                ? "bg-amber-400"
                : "bg-positive";
            const autoIdx = autoEligibleList.findIndex((item) => item.id === cp.id);
            const panelId = `gw-row-panel-${cp.id}`;

            return (
              <div key={cp.id}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={panelId}
                  onClick={() =>
                    setExpandedRowId((prev) => (prev === cp.id ? null : cp.id))
                  }
                  className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
                    <span className="truncate text-sm font-medium text-foreground">
                      {cp.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {cp.modelsCount ?? cp.curatedModelsCount} models
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                      {cp.tag || (cp.isCustom ? "Custom" : "Free")}
                    </span>
                    {cp.hasKey && cp.keyPreview && (
                      <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground">
                        {cp.keyPreview}
                      </span>
                    )}
                    <span className="hidden text-xs text-muted-foreground sm:inline">
                      {statusText}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-4 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
                        isExpanded && "rotate-180"
                      )}
                    />
                  </div>
                </button>

                {isExpanded && (
                  <div
                    id={panelId}
                    className="space-y-3 border-t border-border bg-card px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {cp.baseUrl}
                      </span>
                      {cp.dataPolicyUrl ? (
                        <a
                          href={cp.dataPolicyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-9 items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          <span>Data policy</span>
                          <ExternalLink className="size-3" />
                        </a>
                      ) : cp.tag === "Free" ? (
                        <span className="text-xs text-muted-foreground">
                          Limits vary
                        </span>
                      ) : null}
                    </div>

                    {/* Auto mode switch + Reorder */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-foreground">
                          Auto mode
                        </span>
                        {cp.category === "paid" && (
                          <span className="text-xs text-muted-foreground">
                            Manual only
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {autoIdx >= 0 && autoEligibleList.length > 1 && (
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              disabled={isBusy || autoIdx === 0}
                              aria-label="Move up"
                              onClick={() => void handleMoveAutoOrder(cp.id, -1)}
                            >
                              <ChevronUp className="size-4" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              disabled={
                                isBusy || autoIdx === autoEligibleList.length - 1
                              }
                              aria-label="Move down"
                              onClick={() => void handleMoveAutoOrder(cp.id, 1)}
                            >
                              <ChevronDown className="size-4" />
                            </Button>
                          </div>
                        )}
                        <button
                          type="button"
                          role="switch"
                          aria-label={`Auto mode for ${cp.name}`}
                          aria-checked={
                            cp.category === "paid"
                              ? false
                              : Boolean(cp.includeInAutoPool)
                          }
                          disabled={isBusy || cp.category === "paid"}
                          onClick={() => void handleToggleRowAuto(cp)}
                          className="inline-flex min-h-11 min-w-11 items-center justify-end rounded-lg disabled:opacity-45"
                        >
                          <span
                            className={cn(
                              "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150",
                              cp.includeInAutoPool && cp.category !== "paid"
                                ? "border-foreground bg-foreground"
                                : "border-input bg-secondary hover:border-control-border-hover"
                            )}
                          >
                            <span
                              className={cn(
                                "inline-block size-4.5 rounded-full transition-transform duration-150",
                                cp.includeInAutoPool && cp.category !== "paid"
                                  ? "translate-x-5.5 bg-background"
                                  : "translate-x-0.5 bg-muted-foreground"
                              )}
                            />
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* Row actions */}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleRefreshRow(cp.id)}
                        className="gap-1.5 text-xs"
                      >
                        {isBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <TablerRefreshFilledIcon className="size-3.5" />
                        )}
                        <span>Refresh</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() =>
                          cp.isCustom
                            ? openCustomForm(cp)
                            : openPresetForm(cp.id)
                        }
                        className="text-xs"
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => void handleToggleRowEnabled(cp)}
                        className="text-xs text-muted-foreground hover:text-foreground"
                      >
                        {cp.enabled ? "Pause" : "Enable"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => void handleRemoveRow(cp.id)}
                        className="text-xs text-muted-foreground hover:text-destructive"
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        !showForm && (
          <div className="px-2 py-2 text-center text-xs text-muted-foreground">
            No gateways connected yet.
          </div>
        )
      )}
    </Card>
  );
}
