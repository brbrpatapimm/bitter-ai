"use client";

import type * as React from "react";
import { toast } from "sonner";
import { postProviderAction } from "./provider-helpers";
import type {
  InlineStatus,
  ProviderHubItem,
  ProviderHubResponse,
  RuntimeNote,
} from "./types";

interface CrudActionsParams {
  selectedProvider: ProviderHubItem | null;
  apiKeyDraft: string;
  baseUrlDraft: string;
  envKeyDraft: string;
  envValueDraft: string;
  applyHub: (hub: ProviderHubResponse) => void;
  setDefaultProviderId: React.Dispatch<React.SetStateAction<string>>;
  setBusyAction: React.Dispatch<React.SetStateAction<string | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  setRuntimeNote: React.Dispatch<React.SetStateAction<RuntimeNote | null>>;
  setApiKeyDraft: React.Dispatch<React.SetStateAction<string>>;
  setShowKeyForm: React.Dispatch<React.SetStateAction<boolean>>;
  setEnvKeyDraft: React.Dispatch<React.SetStateAction<string>>;
  setEnvValueDraft: React.Dispatch<React.SetStateAction<string>>;
  setShowEnvForm: React.Dispatch<React.SetStateAction<boolean>>;
  setAgyConnecting: React.Dispatch<React.SetStateAction<boolean>>;
  setConfirmDisconnectProvider: React.Dispatch<React.SetStateAction<ProviderHubItem | null>>;
  onModelsUpdated?: () => void;
}

export function useProviderCrudActions(params: CrudActionsParams) {
  const {
    selectedProvider,
    apiKeyDraft,
    baseUrlDraft,
    envKeyDraft,
    envValueDraft,
    applyHub,
    setDefaultProviderId,
    setBusyAction,
    setInlineStatus,
    setRuntimeNote,
    setApiKeyDraft,
    setShowKeyForm,
    setEnvKeyDraft,
    setEnvValueDraft,
    setShowEnvForm,
    setAgyConnecting,
    setConfirmDisconnectProvider,
    onModelsUpdated,
  } = params;

  const handleSetDefault = async (id: string) => {
    setDefaultProviderId(id);
    const { ok, data } = await postProviderAction<ProviderHubResponse>({
      action: "set_default",
      id,
    });
    if (ok) {
      applyHub(data);
      toast.success("Default provider updated");
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    setBusyAction("toggle");
    try {
      const { ok, data } = await postProviderAction<ProviderHubResponse>({
        action: "toggle_enabled",
        id,
        enabled,
      });
      if (ok) {
        applyHub(data);
        onModelsUpdated?.();
        toast.success(enabled ? "Provider enabled" : "Provider disabled");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectApiKey = async () => {
    if (!selectedProvider || !apiKeyDraft.trim()) return;
    setBusyAction("api");
    setInlineStatus(null);
    try {
      const { ok, data } = await postProviderAction<{
        ok?: boolean;
        message?: string;
        error?: string;
        hub?: ProviderHubResponse;
      }>({
        action: "connect_api_key",
        id: selectedProvider.id,
        apiKey: apiKeyDraft.trim(),
        ...(baseUrlDraft.trim() ? { baseUrl: baseUrlDraft.trim() } : {}),
        protocol: selectedProvider.protocol,
      });
      if (!ok || !data.ok) {
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Connection failed",
        });
        return;
      }
      if (data.hub) applyHub(data.hub);
      setApiKeyDraft("");
      setShowKeyForm(false);
      setInlineStatus({ ok: true, message: data.message || "Connected" });
      onModelsUpdated?.();
      toast.success(`${selectedProvider.name} connected`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleModelVisibility = async (
    id: string,
    modelId: string,
    visible: boolean
  ) => {
    setBusyAction(`model_${modelId}`);
    try {
      const { ok, data } = await postProviderAction<ProviderHubResponse>({
        action: "toggle_model_visibility",
        id,
        modelId,
        visible,
      });
      if (ok) {
        applyHub(data);
        onModelsUpdated?.();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckUpdates = async (id: string) => {
    setBusyAction("updates");
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        message?: string;
        updateAvailable?: boolean;
        latestVersion?: string | null;
        hub?: ProviderHubResponse;
      }>({ action: "check_updates", id });
      if (data.hub) applyHub(data.hub);
      setRuntimeNote({
        message: data.message || "Checked",
        updateAvailable: Boolean(data.updateAvailable),
        latestVersion: data.latestVersion,
      });
      if (data.message) toast.success(data.message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveEnvVar = async () => {
    if (!selectedProvider || !envKeyDraft.trim()) return;
    setBusyAction("env_save");
    setInlineStatus(null);
    try {
      const { ok, data } = await postProviderAction<{
        ok?: boolean;
        error?: string;
        hub?: ProviderHubResponse;
      }>({
        action: "save_env_var",
        id: selectedProvider.id,
        key: envKeyDraft.trim(),
        value: envValueDraft.trim(),
      });
      if (!ok || !data.ok) {
        setInlineStatus({ ok: false, message: data.error || "Invalid variable name" });
        return;
      }
      if (data.hub) applyHub(data.hub);
      setEnvKeyDraft("");
      setEnvValueDraft("");
      setShowEnvForm(false);
      toast.success("Variable saved");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteEnvVar = async (id: string, key: string) => {
    setBusyAction(`env_del_${key}`);
    try {
      const { data } = await postProviderAction<{ hub?: ProviderHubResponse }>({
        action: "delete_env_var",
        id,
        key,
      });
      if (data.hub) applyHub(data.hub);
      toast.success(`Removed ${key}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyAction("disconnect");
    try {
      const { ok, data } = await postProviderAction<ProviderHubResponse>({
        action: "disconnect",
        id,
      });
      if (ok) {
        applyHub(data);
        if (id === "gemini") setAgyConnecting(false);
        setInlineStatus({ ok: true, message: "Disconnected" });
        onModelsUpdated?.();
        toast.success("Provider disconnected");
      }
    } finally {
      setConfirmDisconnectProvider(null);
      setBusyAction(null);
    }
  };

  return {
    handleSetDefault,
    handleToggleEnabled,
    handleConnectApiKey,
    handleToggleModelVisibility,
    handleCheckUpdates,
    handleSaveEnvVar,
    handleDeleteEnvVar,
    handleDisconnect,
  };
}
