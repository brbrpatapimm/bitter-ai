"use client";

import * as React from "react";
import { toast } from "sonner";
import { PRESET_CARDS, parseHeadersText, type GatewayInfoPayload, type GatewayProviderItem } from "./types";
import {
  buildCustomFormDraft,
  buildCustomSavePayload,
  buildPresetFormDraft,
  buildPresetSavePayload,
  postGatewayAction,
  resolveTargetGatewayUrl,
  sortConnectedProviders,
  type GatewayFormDraftValues,
} from "./gateway-actions";
import { useGatewayRowActions } from "./use-gateway-row-actions";

export function useGatewaysState({
  gatewayInfo,
  openCustomFormSignal,
  onGatewayInfoChange,
  onModelsUpdated,
}: {
  gatewayInfo: GatewayInfoPayload;
  openCustomFormSignal?: number;
  onGatewayInfoChange: (next: GatewayInfoPayload) => void;
  onModelsUpdated?: () => void;
}) {
  const providers = React.useMemo(() => gatewayInfo.cloudProviders ?? [], [gatewayInfo.cloudProviders]);
  const providerById = React.useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const connectedProviders = React.useMemo(() => sortConnectedProviders(providers), [providers]);
  const activeCount = React.useMemo(() => connectedProviders.filter((p) => p.enabled).length, [connectedProviders]);
  const autoEligibleList = React.useMemo(
    () => connectedProviders.filter((p) => p.enabled && p.includeInAutoPool && p.category !== "paid"),
    [connectedProviders]
  );

  const [showAddPicker, setShowAddPicker] = React.useState(false);
  const [showOtherGroup, setShowOtherGroup] = React.useState(false);
  const [activePresetId, setActivePresetId] = React.useState<string | null>(null);
  const [editingCustomId, setEditingCustomId] = React.useState<string | null>(null);
  const [isCustomMode, setIsCustomMode] = React.useState(false);
  const [expandedRowId, setExpandedRowId] = React.useState<string | null>(null);
  const [appliesNextRunNotice, setAppliesNextRunNotice] = React.useState(false);
  const [localBackendChoice, setLocalBackendChoice] = React.useState<"ollama" | "lmstudio">("ollama");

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

  const [router9Status, setRouter9Status] = React.useState({
    checking: false, checked: false, reachable: false, requiresKey: false,
  });
  const [fetchingModels, setFetchingModels] = React.useState(false);
  const [fetchResult, setFetchResult] = React.useState<{ ok: boolean; message: string; error?: boolean } | null>(null);
  const [fetchedModels, setFetchedModels] = React.useState<string[]>([]);
  const [selectedModels, setSelectedModels] = React.useState<string[]>([]);
  const [showModelSearch, setShowModelSearch] = React.useState(false);
  const [modelSearchQuery, setModelSearchQuery] = React.useState("");
  const [savingForm, setSavingForm] = React.useState(false);

  const lastHandledSignalRef = React.useRef(0);
  const autoFetchDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const resolvedFormProviderId = isCustomMode
    ? editingCustomId
    : activePresetId === "ollama"
      ? localBackendChoice
      : activePresetId;
  const activePresetMeta = activePresetId ? (PRESET_CARDS.find((c) => c.id === activePresetId) ?? null) : null;
  const activeProviderMeta = resolvedFormProviderId ? providerById.get(resolvedFormProviderId) : undefined;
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

  const applyDraft = React.useCallback((draft: GatewayFormDraftValues) => {
    setEditingCustomId(draft.editingCustomId);
    setNameDraft(draft.name);
    setUrlDraft(draft.url);
    setAccountIdDraft(draft.accountId);
    setKeyDraft("");
    setProtocolDraft(draft.protocol);
    setAutoModeDraft(draft.autoMode);
    setConcurrencyDraft(draft.concurrency);
    setHeadersDraft(draft.headers);
    setShowAdvanced(draft.showAdvanced);
    setFetchedModels(draft.fetchedModels);
    setSelectedModels(draft.selectedModels);
    setShowModelSearch(false);
    setModelSearchQuery("");
  }, []);

  const run9RouterDetect = React.useCallback(async () => {
    setRouter9Status({ checking: true, checked: false, reachable: false, requiresKey: false });
    try {
      const { data } = await postGatewayAction({ action: "detect_9router" });
      const reachable = Boolean(data.reachable);
      const models = Array.isArray(data.models) ? data.models : [];
      setRouter9Status({ checking: false, checked: true, reachable, requiresKey: Boolean(data.requiresKey) });
      if (reachable && models.length > 0) {
        setFetchedModels(models);
        setSelectedModels((prev) => (prev.length > 0 ? prev : models));
        setFetchResult({ ok: true, message: `Detected · ${models.length} model${models.length === 1 ? "" : "s"}` });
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
      setActivePresetId(presetId === "lmstudio" ? "ollama" : presetId);
      if (presetId === "lmstudio" || presetId === "ollama") setLocalBackendChoice(presetId);
      applyDraft(buildPresetFormDraft(presetId, providerById.get(presetId)));
      if (presetId === "9router") void run9RouterDetect();
    },
    [applyDraft, closeForm, providerById, run9RouterDetect]
  );

  const openCustomForm = React.useCallback(
    (existing?: GatewayProviderItem) => {
      closeForm();
      setShowAddPicker(false);
      setIsCustomMode(true);
      applyDraft(buildCustomFormDraft(existing));
    },
    [applyDraft, closeForm]
  );

  React.useEffect(() => {
    if (openCustomFormSignal && openCustomFormSignal !== lastHandledSignalRef.current) {
      lastHandledSignalRef.current = openCustomFormSignal;
      openCustomForm();
    }
  }, [openCustomForm, openCustomFormSignal]);

  const handleFetchModels = React.useCallback(
    async (overrideUrl?: string) => {
      const targetId = resolvedFormProviderId ?? undefined;
      const targetUrl = resolveTargetGatewayUrl(targetId, accountIdDraft, urlDraft, overrideUrl);
      if (!targetUrl) {
        setFetchResult({ ok: false, error: true, message: targetId === "cloudflare" ? "Account ID required" : "URL required" });
        return null;
      }

      setFetchingModels(true);
      setFetchResult(null);
      try {
        const { data } = await postGatewayAction({
          action: "fetch_preset_models",
          ...(targetId ? { id: targetId } : {}),
          protocol: protocolDraft,
          baseUrl: targetUrl,
          ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
          ...(accountIdDraft.trim() ? { accountId: accountIdDraft.trim() } : {}),
          customHeaders: parseHeadersText(headersDraft),
        });
        const modelsList = Array.isArray(data.models) ? data.models : [];
        if (data.ok) {
          setFetchedModels(modelsList);
          setSelectedModels(modelsList);
          setFetchResult({
            ok: true,
            message: data.message || `Connected · ${modelsList.length} model${modelsList.length === 1 ? "" : "s"}`,
          });
          return modelsList;
        }
        setFetchResult({ ok: false, error: true, message: data.message || "Connection failed" });
        return null;
      } catch {
        setFetchResult({ ok: false, error: true, message: "Not reachable" });
        return null;
      } finally {
        setFetchingModels(false);
      }
    },
    [accountIdDraft, headersDraft, keyDraft, protocolDraft, resolvedFormProviderId, urlDraft]
  );

  React.useEffect(() => {
    if (isCustomMode || !activePresetId || activePresetId === "9router" || activePresetId === "ollama") return;
    if (activePresetId === "cloudflare" && !accountIdDraft.trim()) return;
    if (keyDraft.trim().length < 10) return;

    if (autoFetchDebounceRef.current) clearTimeout(autoFetchDebounceRef.current);
    autoFetchDebounceRef.current = setTimeout(() => void handleFetchModels(), 550);
    return () => {
      if (autoFetchDebounceRef.current) clearTimeout(autoFetchDebounceRef.current);
    };
  }, [accountIdDraft, activePresetId, handleFetchModels, isCustomMode, keyDraft]);

  const submitSavePayload = async (payload: Record<string, unknown>, successMsg: string) => {
    setSavingForm(true);
    try {
      const { ok, data } = await postGatewayAction(payload);
      if (!ok) {
        setFetchResult({ ok: false, error: true, message: data.error || "Save failed" });
        return;
      }
      onGatewayInfoChange(data);
      onModelsUpdated?.();
      setAppliesNextRunNotice(true);
      closeForm();
      toast.success(successMsg);
    } finally {
      setSavingForm(false);
    }
  };

  const handleSaveForm = async () => {
    if (isCustomMode) {
      const cleanName = nameDraft.trim();
      const cleanUrl = urlDraft.trim();
      if (!cleanName || !cleanUrl) {
        setFetchResult({ ok: false, error: true, message: !cleanName ? "Name required" : "Base URL required" });
        return;
      }
      await submitSavePayload(
        buildCustomSavePayload({
          editingCustomId, name: cleanName, url: cleanUrl, protocol: protocolDraft, keyDraft,
          selectedModels, fetchedModels, autoModeDraft, concurrencyDraft, headersDraft,
        }),
        `Saved ${cleanName}`
      );
      return;
    }

    if (!resolvedFormProviderId) return;
    let modelsToSave = fetchedModels;
    let selectedToSave = selectedModels;
    if (modelsToSave.length === 0 && resolvedFormProviderId !== "9router") {
      const autoFetched = await handleFetchModels();
      if (autoFetched?.length) {
        modelsToSave = autoFetched;
        selectedToSave = autoFetched;
      }
    }
    const targetUrl = resolveTargetGatewayUrl(resolvedFormProviderId, accountIdDraft, urlDraft);
    await submitSavePayload(
      buildPresetSavePayload({
        id: resolvedFormProviderId, keyDraft, targetUrl, accountIdDraft, protocol: protocolDraft,
        selectedModels: selectedToSave, fetchedModels: modelsToSave, isPaidForm, autoModeDraft, concurrencyDraft, headersDraft,
      }),
      "Gateway saved"
    );
  };

  const {
    busyId,
    handleRefreshRow,
    handleRemoveRow,
    handleToggleRowAuto,
    handleToggleRowEnabled,
    handleMoveAutoOrder,
  } = useGatewayRowActions({
    autoEligibleList,
    expandedRowId,
    setExpandedRowId,
    setAppliesNextRunNotice,
    onGatewayInfoChange,
    onModelsUpdated,
  });

  return {
    providerById, connectedProviders, activeCount, autoEligibleList,
    showAddPicker, setShowAddPicker, showOtherGroup, setShowOtherGroup,
    activePresetId, editingCustomId, isCustomMode, expandedRowId, setExpandedRowId,
    appliesNextRunNotice, busyId, localBackendChoice, setLocalBackendChoice,
    nameDraft, setNameDraft, urlDraft, setUrlDraft, accountIdDraft, setAccountIdDraft,
    keyDraft, setKeyDraft, showKey, setShowKey, protocolDraft, setProtocolDraft,
    autoModeDraft, setAutoModeDraft, concurrencyDraft, setConcurrencyDraft,
    headersDraft, setHeadersDraft, showAdvanced, setShowAdvanced,
    router9Status, fetchingModels, fetchResult, setFetchResult,
    fetchedModels, setFetchedModels, selectedModels, setSelectedModels,
    showModelSearch, setShowModelSearch, modelSearchQuery, setModelSearchQuery,
    savingForm, resolvedFormProviderId, activePresetMeta, activeProviderMeta, isPaidForm,
    closeForm, run9RouterDetect, openPresetForm, openCustomForm,
    handleFetchModels, handleSaveForm, handleRefreshRow, handleRemoveRow,
    handleToggleRowAuto, handleToggleRowEnabled, handleMoveAutoOrder,
  };
}
