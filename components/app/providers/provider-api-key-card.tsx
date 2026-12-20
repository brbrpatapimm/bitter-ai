"use client";

import * as React from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProviderHubItem } from "./types";

interface ProviderApiKeyCardProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  showKeyForm: boolean;
  apiKeyDraft: string;
  showKey: boolean;
  baseUrlDraft: string;
  showAdvancedEndpoint: boolean;
  onToggleKeyForm: () => void;
  onChangeApiKey: (value: string) => void;
  onToggleShowKey: () => void;
  onChangeBaseUrl: (value: string) => void;
  onToggleAdvancedEndpoint: () => void;
  onSaveKey: () => void;
}

export function ProviderApiKeyCard({
  provider,
  busyAction,
  showKeyForm,
  apiKeyDraft,
  showKey,
  baseUrlDraft,
  showAdvancedEndpoint,
  onToggleKeyForm,
  onChangeApiKey,
  onToggleShowKey,
  onChangeBaseUrl,
  onToggleAdvancedEndpoint,
  onSaveKey,
}: ProviderApiKeyCardProps) {
  const toggleLabel = showKeyForm
    ? "Close"
    : provider.keyPreview
      ? "Update key"
      : "Add key";

  return (
    <section className="space-y-2.5">
      <CardSectionHeading>API key</CardSectionHeading>
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle className="flex flex-wrap items-center gap-2">
              <span>API key</span>
              {provider.keyPreview && (
                <span className="rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-foreground">
                  {provider.keyPreview}
                </span>
              )}
            </CardTitle>
            <CardDescription>
              {provider.keyPreview
                ? "Encrypted locally on this PC."
                : `Or paste a ${provider.name} API key.`}
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="secondary"
            onClick={onToggleKeyForm}
            className="shrink-0 text-xs"
          >
            {toggleLabel}
          </Button>
        </CardRow>

        {showKeyForm && (
          <div className="space-y-3 border-t border-border px-4 py-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="hub-provider-key" className="text-xs text-muted-foreground">
                API key
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Input
                    id="hub-provider-key"
                    type={showKey ? "text" : "password"}
                    value={apiKeyDraft}
                    onChange={(e) => onChangeApiKey(e.target.value)}
                    placeholder="Paste API key"
                    className="pr-11 font-mono text-xs"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? "Hide key" : "Show key"}
                    onClick={onToggleShowKey}
                    className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <Button
                  type="button"
                  disabled={busyAction === "api" || !apiKeyDraft.trim()}
                  onClick={onSaveKey}
                  className="shrink-0 text-xs"
                >
                  {busyAction === "api" && <Loader2 className="size-4 animate-spin" />}
                  <span>Save key</span>
                </Button>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={onToggleAdvancedEndpoint}
                className="min-h-11 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {showAdvancedEndpoint
                  ? "Hide custom endpoint"
                  : "Custom endpoint (optional)"}
              </button>
              {showAdvancedEndpoint && (
                <div className="mt-1 space-y-1.5">
                  <Label htmlFor="hub-provider-url" className="text-xs text-muted-foreground">
                    Base URL
                  </Label>
                  <Input
                    id="hub-provider-url"
                    value={baseUrlDraft}
                    onChange={(e) => onChangeBaseUrl(e.target.value)}
                    placeholder="https endpoint"
                    className="font-mono text-xs"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
