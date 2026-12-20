"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { ProviderToggleSwitch } from "./provider-toggle-switch";
import type { ProviderHubItem } from "./types";

interface ProviderUsageCardProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  onSetDefault: (id: string) => void;
  onToggleEnabled: (id: string, enabled: boolean) => void;
}

export function ProviderUsageCard({
  provider,
  busyAction,
  onSetDefault,
  onToggleEnabled,
}: ProviderUsageCardProps) {
  return (
    <section className="space-y-2.5">
      <CardSectionHeading>Use</CardSectionHeading>
      <Card className="divide-y divide-border">
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Default for new agents</CardTitle>
            <CardDescription>
              New agents start with {provider.name}.
            </CardDescription>
          </div>

          {provider.isDefault ? (
            <span className="inline-flex min-h-9 items-center rounded-lg border border-border bg-secondary px-3 text-xs font-medium text-foreground">
              Default
            </span>
          ) : (
            <Button
              type="button"
              variant="secondary"
              onClick={() => onSetDefault(provider.id)}
              className="shrink-0 text-xs"
            >
              Set as default
            </Button>
          )}
        </CardRow>

        <CardRow>
          <CardTitle>Use {provider.name}</CardTitle>
          <ProviderToggleSwitch
            checked={provider.enabled}
            disabled={busyAction === "toggle"}
            label={`Use ${provider.name}`}
            onChange={(next) => onToggleEnabled(provider.id, next)}
          />
        </CardRow>
      </Card>
    </section>
  );
}
