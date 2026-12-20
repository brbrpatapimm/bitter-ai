"use client";

import * as React from "react";
import { fetchProvidersHub } from "./provider-helpers";
import type {
  BrowserOAuthWait,
  CodexDesktopWait,
  CopilotOAuthFlow,
  InlineStatus,
  ProviderHubItem,
  ProviderHubResponse,
  RuntimeNote,
} from "./types";
import {
  useBrowserOAuthPoll,
  useCliLoginPoll,
  useCopilotOAuthPoll,
} from "./use-provider-oauth-polling";
import {
  useAgyLoginPoll,
  useCodexDesktopPoll,
} from "./use-provider-desktop-polling";
import { useProviderOAuthActions } from "./use-provider-oauth-actions";
import { useProviderCliActions } from "./use-provider-cli-actions";
import { useProviderCrudActions } from "./use-provider-crud-actions";

export function useProviderHubState(onModelsUpdated?: () => void) {
  const [loading, setLoading] = React.useState(true);
  const [defaultProviderId, setDefaultProviderId] = React.useState("gemini");
  const [providers, setProviders] = React.useState<ProviderHubItem[]>([]);
  const [search, setSearch] = React.useState("");
  const [showMoreProviders, setShowMoreProviders] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const [showKeyForm, setShowKeyForm] = React.useState(false);
  const [apiKeyDraft, setApiKeyDraft] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [baseUrlDraft, setBaseUrlDraft] = React.useState("");
  const [showAdvancedEndpoint, setShowAdvancedEndpoint] = React.useState(false);
  const [showEnvForm, setShowEnvForm] = React.useState(false);
  const [envKeyDraft, setEnvKeyDraft] = React.useState("");
  const [envValueDraft, setEnvValueDraft] = React.useState("");
  const [runtimeNote, setRuntimeNote] = React.useState<RuntimeNote | null>(null);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [inlineStatus, setInlineStatus] = React.useState<InlineStatus | null>(null);

  const [oauthFlow, setOauthFlow] = React.useState<CopilotOAuthFlow | null>(null);
  const [waitingForCliLogin, setWaitingForCliLogin] = React.useState<string | null>(null);
  const [waitingForBrowserOAuth, setWaitingForBrowserOAuth] =
    React.useState<BrowserOAuthWait | null>(null);
  const [showGoogleOAuthSetup, setShowGoogleOAuthSetup] = React.useState(false);
  const [googleRedirectUri, setGoogleRedirectUri] = React.useState("");
  const [googleClientIdDraft, setGoogleClientIdDraft] = React.useState("");
  const [googleClientSecretDraft, setGoogleClientSecretDraft] = React.useState("");
  const [googleProjectIdDraft, setGoogleProjectIdDraft] = React.useState("");

  const [agyConnecting, setAgyConnecting] = React.useState(false);
  const [codexDesktopWaiting, setCodexDesktopWaiting] =
    React.useState<CodexDesktopWait | null>(null);
  const [confirmDisconnectProvider, setConfirmDisconnectProvider] =
    React.useState<ProviderHubItem | null>(null);
  const [confirmAgySwitch, setConfirmAgySwitch] = React.useState(false);

  const applyHub = React.useCallback((hub: ProviderHubResponse) => {
    setDefaultProviderId(hub.defaultProviderId || "gemini");
    setProviders(Array.isArray(hub.providers) ? hub.providers : []);
  }, []);

  const loadHub = React.useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const data = await fetchProvidersHub();
        if (data) applyHub(data);
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [applyHub]
  );

  React.useEffect(() => {
    void loadHub();
  }, [loadHub]);

  useCopilotOAuthPoll({
    oauthFlow,
    applyHub,
    setOauthFlow,
    setInlineStatus,
    onModelsUpdated,
  });

  useCliLoginPoll({
    waitingForCliLogin,
    applyHub,
    setWaitingForCliLogin,
    setInlineStatus,
    onModelsUpdated,
  });

  useBrowserOAuthPoll({
    waitingForBrowserOAuth,
    applyHub,
    setWaitingForBrowserOAuth,
    setShowGoogleOAuthSetup,
    setInlineStatus,
    onModelsUpdated,
  });

  useAgyLoginPoll({
    agyConnecting,
    applyHub,
    loadHub,
    setAgyConnecting,
    setInlineStatus,
    onModelsUpdated,
  });

  useCodexDesktopPoll({
    codexDesktopWaiting,
    applyHub,
    loadHub,
    setCodexDesktopWaiting,
    setInlineStatus,
    onModelsUpdated,
  });

  const selectedProvider = React.useMemo(
    () => (selectedId ? providers.find((p) => p.id === selectedId) ?? null : null),
    [providers, selectedId]
  );

  const openProviderDetail = React.useCallback((item: ProviderHubItem) => {
    setSelectedId(item.id);
    setShowKeyForm(false);
    setApiKeyDraft("");
    setShowKey(false);
    setBaseUrlDraft(item.baseUrl || "");
    setShowAdvancedEndpoint(false);
    setShowEnvForm(false);
    setEnvKeyDraft("");
    setEnvValueDraft("");
    setRuntimeNote(null);
    setInlineStatus(null);
    setOauthFlow(null);
    setWaitingForCliLogin(null);
    setWaitingForBrowserOAuth(null);
    setShowGoogleOAuthSetup(false);
    setGoogleProjectIdDraft(item.oauthProjectId || "");
    setAgyConnecting(Boolean(item.id === "gemini" && item.agyLoginActive));
    setCodexDesktopWaiting(null);
    setConfirmDisconnectProvider(null);
  }, []);

  const closeProviderDetail = React.useCallback(() => {
    setSelectedId(null);
    setOauthFlow(null);
    setWaitingForCliLogin(null);
    setWaitingForBrowserOAuth(null);
    setCodexDesktopWaiting(null);
  }, []);

  const oauthActions = useProviderOAuthActions({
    providers,
    googleClientIdDraft,
    googleClientSecretDraft,
    googleProjectIdDraft,
    applyHub,
    setBusyAction,
    setInlineStatus,
    setOauthFlow,
    setWaitingForBrowserOAuth,
    setShowGoogleOAuthSetup,
    setGoogleRedirectUri,
    setGoogleClientSecretDraft,
    setAgyConnecting,
    setCodexDesktopWaiting,
    onModelsUpdated,
  });

  const cliActions = useProviderCliActions({
    applyHub,
    setBusyAction,
    setInlineStatus,
    setRuntimeNote,
    setWaitingForCliLogin,
    setCodexDesktopWaiting,
    setConfirmAgySwitch,
    setShowKeyForm,
    onStartAgyLogin: oauthActions.handleStartAgyLogin,
    onStartCodexDesktopLogin: oauthActions.handleStartCodexDesktopLogin,
    onStartGoogleOAuth: oauthActions.handleStartGoogleOAuth,
    onStartOpenRouterOAuth: oauthActions.handleStartOpenRouterOAuth,
    onStartCopilotOAuth: oauthActions.handleStartCopilotOAuth,
    onModelsUpdated,
  });

  const crudActions = useProviderCrudActions({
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
  });

  return {
    loading,
    defaultProviderId,
    providers,
    search,
    setSearch,
    showMoreProviders,
    setShowMoreProviders,
    selectedProvider,
    openProviderDetail,
    closeProviderDetail,
    loadHub,
    busyAction,
    inlineStatus,
    runtimeNote,
    showKeyForm,
    setShowKeyForm,
    apiKeyDraft,
    setApiKeyDraft,
    showKey,
    setShowKey,
    baseUrlDraft,
    setBaseUrlDraft,
    showAdvancedEndpoint,
    setShowAdvancedEndpoint,
    showEnvForm,
    setShowEnvForm,
    envKeyDraft,
    setEnvKeyDraft,
    envValueDraft,
    setEnvValueDraft,
    oauthFlow,
    setOauthFlow,
    waitingForCliLogin,
    setWaitingForCliLogin,
    waitingForBrowserOAuth,
    setWaitingForBrowserOAuth,
    showGoogleOAuthSetup,
    setShowGoogleOAuthSetup,
    googleRedirectUri,
    setGoogleRedirectUri,
    googleClientIdDraft,
    setGoogleClientIdDraft,
    googleClientSecretDraft,
    setGoogleClientSecretDraft,
    googleProjectIdDraft,
    setGoogleProjectIdDraft,
    agyConnecting,
    codexDesktopWaiting,
    setCodexDesktopWaiting,
    confirmDisconnectProvider,
    setConfirmDisconnectProvider,
    confirmAgySwitch,
    setConfirmAgySwitch,
    ...oauthActions,
    ...cliActions,
    ...crudActions,
  };
}

export type ProviderHubController = ReturnType<typeof useProviderHubState>;
