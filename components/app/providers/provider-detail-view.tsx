"use client";

import * as React from "react";
import { ChevronLeft, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "@/components/ui/provider-logos";
import { getAgentUsageText } from "./provider-helpers";
import { ProviderApiKeyCard } from "./provider-api-key-card";
import { ProviderConfirmModals } from "./provider-confirm-modals";
import { ProviderEnvVarsCard } from "./provider-env-vars-card";
import { ProviderModelsCard } from "./provider-models-card";
import { ProviderRuntimeCard } from "./provider-runtime-card";
import { ProviderSignInCard } from "./provider-signin-card";
import { ProviderUsageCard } from "./provider-usage-card";
import type { ProviderHubItem } from "./types";
import type { ProviderHubController } from "./use-provider-hub-state";

interface ProviderDetailViewProps {
  provider: ProviderHubItem;
  controller: ProviderHubController;
}

export function ProviderDetailView({
  provider,
  controller,
}: ProviderDetailViewProps) {
  const isConnected = provider.connected;
  const isAgyConnectingHere = provider.id === "gemini" && controller.agyConnecting;
  const isCodexConnectingHere =
    provider.id === "chatgpt" && Boolean(controller.codexDesktopWaiting);
  const isConnecting = isAgyConnectingHere || isCodexConnectingHere;
  const agentUsageText = getAgentUsageText(provider.usedByAgentsCount);
  const providerModels = provider.models ?? [];

  const statusDotClass = isConnecting
    ? "animate-pulse bg-action-accent"
    : isConnected
      ? "bg-positive"
      : "bg-muted-foreground";

  const statusText = isConnecting
    ? "Connecting"
    : isConnected
      ? "Connected"
      : "Not connected";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={controller.closeProviderDetail}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          <span>Back to providers</span>
        </button>

        <a
          href={provider.docsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
        >
          <span>Docs</span>
          <ExternalLink className="size-3.5 text-muted-foreground" />
        </a>
      </div>

      <div className="flex items-center gap-3.5">
        <ProviderLogo id={provider.id} size="lg" framed />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-semibold tracking-[-0.015em] text-foreground">
              {provider.name}
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              <span
                className={cn("size-1.5 rounded-full", statusDotClass)}
                aria-hidden="true"
              />
              <span>{statusText}</span>
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {provider.isDefault
              ? `Default for new agents · ${agentUsageText}`
              : `Available for agents · ${agentUsageText}`}
          </p>
        </div>
      </div>

      {controller.inlineStatus && (
        <div
          role="status"
          className={cn(
            "rounded-xl border px-4 py-3 text-xs",
            controller.inlineStatus.ok
              ? "border-border bg-secondary text-foreground"
              : "border-destructive/50 bg-destructive-soft text-destructive-soft-foreground"
          )}
        >
          {controller.inlineStatus.message}
        </div>
      )}

      <ProviderSignInCard
        provider={provider}
        busyAction={controller.busyAction}
        isAgyConnecting={isAgyConnectingHere}
        isCodexConnecting={isCodexConnectingHere}
        oauthFlow={controller.oauthFlow}
        showGoogleOAuthSetup={controller.showGoogleOAuthSetup}
        googleRedirectUri={controller.googleRedirectUri}
        googleClientIdDraft={controller.googleClientIdDraft}
        googleClientSecretDraft={controller.googleClientSecretDraft}
        googleProjectIdDraft={controller.googleProjectIdDraft}
        waitingForBrowserOAuth={controller.waitingForBrowserOAuth}
        waitingForCliLogin={controller.waitingForCliLogin}
        onCancelAgyLogin={() => void controller.handleCancelAgyLogin()}
        onRestartAgyLogin={() => void controller.handleStartAgyLogin(true)}
        onCheckCodexNow={() => void controller.handleImportLocalAuth("chatgpt")}
        onOpenCodexDesktop={() => void controller.handleOpenCodexDesktop()}
        onCancelCodexWait={() => controller.setCodexDesktopWaiting(null)}
        onPrimaryConnect={(p) => void controller.handlePrimaryConnect(p)}
        onRequestAgySwitch={() => controller.setConfirmAgySwitch(true)}
        onToggleGoogleOAuthSetup={() => {
          controller.setGoogleRedirectUri(
            `${window.location.origin}/api/providers/oauth/google/callback`
          );
          controller.setShowGoogleOAuthSetup((v) => !v);
        }}
        onImportLocalAuth={(id) => void controller.handleImportLocalAuth(id)}
        onLaunchCliLogin={(id) => void controller.handleLaunchCliLogin(id)}
        onRefreshStatus={() => void controller.loadHub(true)}
        onRequestDisconnect={(p) => controller.setConfirmDisconnectProvider(p)}
        onCancelOAuthFlow={() => controller.setOauthFlow(null)}
        onChangeGoogleClientId={controller.setGoogleClientIdDraft}
        onChangeGoogleClientSecret={controller.setGoogleClientSecretDraft}
        onChangeGoogleProjectId={controller.setGoogleProjectIdDraft}
        onCancelGoogleOAuthSetup={() => controller.setShowGoogleOAuthSetup(false)}
        onSaveGoogleOAuthAndConnect={() =>
          void controller.handleSaveGoogleOAuthAndConnect()
        }
        onCancelBrowserOAuthWait={() => controller.setWaitingForBrowserOAuth(null)}
        onCancelCliLoginWait={() => controller.setWaitingForCliLogin(null)}
      />

      {provider.authKinds.includes("api") && (
        <ProviderApiKeyCard
          provider={provider}
          busyAction={controller.busyAction}
          showKeyForm={controller.showKeyForm}
          apiKeyDraft={controller.apiKeyDraft}
          showKey={controller.showKey}
          baseUrlDraft={controller.baseUrlDraft}
          showAdvancedEndpoint={controller.showAdvancedEndpoint}
          onToggleKeyForm={() => controller.setShowKeyForm((v) => !v)}
          onChangeApiKey={controller.setApiKeyDraft}
          onToggleShowKey={() => controller.setShowKey((v) => !v)}
          onChangeBaseUrl={controller.setBaseUrlDraft}
          onToggleAdvancedEndpoint={() => controller.setShowAdvancedEndpoint((v) => !v)}
          onSaveKey={() => void controller.handleConnectApiKey()}
        />
      )}

      <ProviderRuntimeCard
        provider={provider}
        runtimeNote={controller.runtimeNote}
        busyAction={controller.busyAction}
        onInstallCli={(id, name) => void controller.handleInstallCli(id, name)}
        onCheckUpdates={(id) => void controller.handleCheckUpdates(id)}
      />

      {isConnected && providerModels.length > 0 && (
        <ProviderModelsCard
          provider={provider}
          models={providerModels}
          busyAction={controller.busyAction}
          onToggleModelVisibility={(id, modelId, visible) =>
            void controller.handleToggleModelVisibility(id, modelId, visible)
          }
          onInstallAgyCli={() =>
            void controller.handleInstallCli("gemini", "Antigravity")
          }
        />
      )}

      <ProviderEnvVarsCard
        provider={provider}
        busyAction={controller.busyAction}
        showEnvForm={controller.showEnvForm}
        envKeyDraft={controller.envKeyDraft}
        envValueDraft={controller.envValueDraft}
        onToggleEnvForm={() => controller.setShowEnvForm((v) => !v)}
        onChangeEnvKey={controller.setEnvKeyDraft}
        onChangeEnvValue={controller.setEnvValueDraft}
        onCancelEnvForm={() => {
          controller.setShowEnvForm(false);
          controller.setEnvKeyDraft("");
          controller.setEnvValueDraft("");
        }}
        onSaveEnvVar={() => void controller.handleSaveEnvVar()}
        onDeleteEnvVar={(id, key) => void controller.handleDeleteEnvVar(id, key)}
      />

      <ProviderUsageCard
        provider={provider}
        busyAction={controller.busyAction}
        onSetDefault={(id) => void controller.handleSetDefault(id)}
        onToggleEnabled={(id, enabled) =>
          void controller.handleToggleEnabled(id, enabled)
        }
      />

      <ProviderConfirmModals
        confirmDisconnectProvider={controller.confirmDisconnectProvider}
        confirmAgySwitch={controller.confirmAgySwitch}
        busyAction={controller.busyAction}
        onCloseDisconnect={() => controller.setConfirmDisconnectProvider(null)}
        onConfirmDisconnect={(id) => void controller.handleDisconnect(id)}
        onCloseAgySwitch={() => controller.setConfirmAgySwitch(false)}
        onUseApiKeyInstead={() => {
          controller.setConfirmAgySwitch(false);
          controller.setShowKeyForm(true);
        }}
        onConfirmAgySwitch={() => {
          controller.setConfirmAgySwitch(false);
          void controller.handleStartAgyLogin(true);
        }}
      />
    </div>
  );
}
