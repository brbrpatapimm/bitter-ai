"use client";

import * as React from "react";
import { ExternalLink, Eye, EyeOff, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  TablerAlertCircleFilledIcon,
  TablerBoltFilledIcon,
  TablerCircleCheckFilledIcon,
  TablerKeyFilledIcon,
  TablerServerFilledIcon,
} from "@/components/ui/tabler-icons";
import type { useGatewaysState } from "./use-gateways-state";
import { GatewayFormModelsAndAdvanced } from "./gateway-form-advanced";
import { OllamaBackendSelector, Router9DetectCard } from "./gateway-local-cards";

type GatewaysState = ReturnType<typeof useGatewaysState>;

function resolveHeaderMeta(state: GatewaysState) {
  const { isCustomMode, editingCustomId, activeProviderMeta, activePresetMeta, nameDraft } = state;
  const isLocal = activeProviderMeta?.category === "local" || activePresetMeta?.group === "local";
  const policyUrl = activeProviderMeta?.dataPolicyUrl || activePresetMeta?.dataPolicyUrl;
  const tag = activeProviderMeta?.tag || activePresetMeta?.tag;
  const isFree = !isCustomMode && tag === "Free";
  const title = isCustomMode
    ? editingCustomId
      ? "Edit provider"
      : "Custom provider"
    : activeProviderMeta?.name || activePresetMeta?.name || nameDraft;
  return { isCustomMode, isLocal, policyUrl, tag, isFree, title };
}

function GatewayFormHeader({ state }: { state: GatewaysState }) {
  const { isCustomMode, isLocal, policyUrl, tag, isFree, title } = resolveHeaderMeta(state);
  const icon = isCustomMode ? (
    <TablerKeyFilledIcon className="text-foreground" />
  ) : isLocal ? (
    <TablerServerFilledIcon className="text-foreground" />
  ) : (
    <TablerBoltFilledIcon className="text-foreground" />
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <span className="truncate text-sm font-medium text-foreground">{title}</span>
        {!isCustomMode && (
          <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
            {tag}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        {policyUrl && (
          <a
            href={policyUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            <span>Data policy</span>
            <ExternalLink className="size-3.5" />
          </a>
        )}
        {isFree && <span className="text-xs text-muted-foreground">Limits vary</span>}
      </div>
    </div>
  );
}

function GatewayCredentialInputs({ state, errorMessageId }: { state: GatewaysState; errorMessageId: string }) {
  const {
    isCustomMode, resolvedFormProviderId, activeProviderMeta, activePresetMeta,
    nameDraft, setNameDraft, urlDraft, setUrlDraft, accountIdDraft, setAccountIdDraft,
    keyDraft, setKeyDraft, showKey, setShowKey, fetchingModels, handleFetchModels,
  } = state;
  const showApiKeyField =
    isCustomMode || resolvedFormProviderId === "9router" || activeProviderMeta?.requiresKey || activePresetMeta?.requiresKey;

  return (
    <>
      {isCustomMode && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="gw-custom-name" className="text-xs font-medium text-foreground">Name</Label>
            <Input
              id="gw-custom-name"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Gateway name"
              className="text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gw-custom-url" className="text-xs font-medium text-foreground">Base URL</Label>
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

      {!isCustomMode && resolvedFormProviderId === "cloudflare" && (
        <div className="space-y-1.5">
          <Label htmlFor="gw-account-id" className="text-xs font-medium text-foreground">Account ID</Label>
          <Input
            id="gw-account-id"
            value={accountIdDraft}
            onChange={(e) => {
              const val = e.target.value;
              setAccountIdDraft(val);
              if (val.trim()) setUrlDraft(`https://api.cloudflare.com/client/v4/accounts/${val.trim()}/ai/v1`);
            }}
            placeholder="Account ID"
            className="font-mono text-xs"
          />
        </div>
      )}

      {showApiKeyField && (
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
                placeholder={activeProviderMeta?.hasKey ? "Saved key" : "Paste key"}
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
              {fetchingModels ? <Loader2 className="size-4 animate-spin" /> : "Connect"}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export function GatewayForm({ state }: { state: GatewaysState }) {
  const errorMessageId = React.useId();
  const { isCustomMode, activePresetId, fetchResult, savingForm, closeForm, handleSaveForm } = state;

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-4">
      <GatewayFormHeader state={state} />
      {!isCustomMode && activePresetId === "9router" && <Router9DetectCard state={state} />}
      {!isCustomMode && activePresetId === "ollama" && <OllamaBackendSelector state={state} />}

      <GatewayCredentialInputs state={state} errorMessageId={errorMessageId} />

      <div id={errorMessageId} aria-live="polite" className="min-h-5">
        {fetchResult && (
          <div className={cn("flex items-center gap-1.5 text-xs", fetchResult.ok ? "text-foreground" : "text-destructive")}>
            {fetchResult.ok ? (
              <TablerCircleCheckFilledIcon className="size-4 text-positive" />
            ) : (
              <TablerAlertCircleFilledIcon className="size-4 text-destructive" />
            )}
            <span>{fetchResult.message}</span>
          </div>
        )}
      </div>

      <GatewayFormModelsAndAdvanced
        fetchedModels={state.fetchedModels}
        selectedModels={state.selectedModels}
        setSelectedModels={state.setSelectedModels}
        showModelSearch={state.showModelSearch}
        setShowModelSearch={state.setShowModelSearch}
        modelSearchQuery={state.modelSearchQuery}
        setModelSearchQuery={state.setModelSearchQuery}
        showAdvanced={state.showAdvanced}
        setShowAdvanced={state.setShowAdvanced}
        isCustomMode={state.isCustomMode}
        isPaidForm={state.isPaidForm}
        urlDraft={state.urlDraft}
        setUrlDraft={state.setUrlDraft}
        protocolDraft={state.protocolDraft}
        setProtocolDraft={state.setProtocolDraft}
        concurrencyDraft={state.concurrencyDraft}
        setConcurrencyDraft={state.setConcurrencyDraft}
        autoModeDraft={state.autoModeDraft}
        setAutoModeDraft={state.setAutoModeDraft}
        headersDraft={state.headersDraft}
        setHeadersDraft={state.setHeadersDraft}
      />

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={closeForm} className="text-xs">Cancel</Button>
        <Button type="button" disabled={savingForm} onClick={() => void handleSaveForm()} className="text-xs">
          {savingForm && <Loader2 className="size-3.5 animate-spin" />}
          <span>Save</span>
        </Button>
      </div>
    </div>
  );
}
