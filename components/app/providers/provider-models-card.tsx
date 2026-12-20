"use client";

import * as React from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { ProviderToggleSwitch } from "./provider-toggle-switch";
import type { ProviderHubItem, ProviderHubModelItem } from "./types";

interface ProviderModelsCardProps {
  provider: ProviderHubItem;
  models: ProviderHubModelItem[];
  busyAction: string | null;
  onToggleModelVisibility: (id: string, modelId: string, visible: boolean) => void;
  onInstallAgyCli: () => void;
}

export function ProviderModelsCard({
  provider,
  models,
  busyAction,
  onToggleModelVisibility,
  onInstallAgyCli,
}: ProviderModelsCardProps) {
  const visibleModelCount = models.filter((m) => m.visible).length;

  return (
    <section className="space-y-2.5">
      <CardSectionHeading>Models</CardSectionHeading>
      <Card className="overflow-hidden">
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Models</CardTitle>
            <CardDescription>
              {visibleModelCount} of {models.length} models shown in the model picker.
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="secondary"
            disabled={busyAction === "model___all__"}
            onClick={() =>
              onToggleModelVisibility(provider.id, "__all__", visibleModelCount === 0)
            }
            className="shrink-0 text-xs"
          >
            {visibleModelCount === 0 ? "Show all" : "Hide all"}
          </Button>
        </CardRow>

        {provider.id === "gemini" && !provider.agyInstalled && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-secondary/45 px-4 py-3 text-xs">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium text-foreground">
                Unlock all Google AI Pro / Antigravity models (~20 models)
              </p>
              <p className="text-muted-foreground">
                Antigravity CLI (<code className="font-mono text-foreground">agy</code>) is not
                installed on this PC yet, so Gemini only shows 4 legacy fallback models.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busyAction === "install"}
              onClick={onInstallAgyCli}
              className="shrink-0 text-xs"
            >
              {busyAction === "install" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              <span>Install Antigravity CLI</span>
            </Button>
          </div>
        )}

        <div className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border">
          {models.map((model) => (
            <div
              key={model.id}
              className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="truncate text-sm font-medium text-foreground">
                  {model.label}
                </div>
                {model.label !== model.id && (
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {model.id}
                  </div>
                )}
              </div>
              <ProviderToggleSwitch
                checked={model.visible}
                disabled={busyAction === `model_${model.id}`}
                label={`Show ${model.label} in model picker`}
                onChange={(next) =>
                  onToggleModelVisibility(provider.id, model.id, next)
                }
              />
            </div>
          ))}
        </div>
      </Card>
    </section>
  );
}
