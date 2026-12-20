"use client";

import * as React from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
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

interface ProviderEnvVarsCardProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  showEnvForm: boolean;
  envKeyDraft: string;
  envValueDraft: string;
  onToggleEnvForm: () => void;
  onChangeEnvKey: (value: string) => void;
  onChangeEnvValue: (value: string) => void;
  onCancelEnvForm: () => void;
  onSaveEnvVar: () => void;
  onDeleteEnvVar: (id: string, key: string) => void;
}

export function ProviderEnvVarsCard({
  provider,
  busyAction,
  showEnvForm,
  envKeyDraft,
  envValueDraft,
  onToggleEnvForm,
  onChangeEnvKey,
  onChangeEnvValue,
  onCancelEnvForm,
  onSaveEnvVar,
  onDeleteEnvVar,
}: ProviderEnvVarsCardProps) {
  return (
    <section className="space-y-2.5">
      <CardSectionHeading>Environment</CardSectionHeading>
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Variables</CardTitle>
            <CardDescription>
              API keys, base URLs, and settings passed to {provider.name}. Changes
              apply on the next turn.
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="secondary"
            onClick={onToggleEnvForm}
            className="shrink-0 text-xs"
          >
            <Plus className="size-4" />
            <span>Add variable</span>
          </Button>
        </CardRow>

        {provider.envVars.length > 0 && (
          <div className="divide-y divide-border border-t border-border">
            {provider.envVars.map((env) => (
              <div
                key={env.key}
                className="flex min-h-12 items-center justify-between gap-3 px-4 py-2"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <code className="truncate font-mono text-xs font-medium text-foreground">
                    {env.key}
                  </code>
                  <span className="font-mono text-xs text-muted-foreground">
                    {env.maskedValue || "••••"}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Delete ${env.key}`}
                  disabled={busyAction === `env_del_${env.key}`}
                  onClick={() => onDeleteEnvVar(provider.id, env.key)}
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {showEnvForm && (
          <div className="space-y-3 border-t border-border px-4 py-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="env-var-key" className="text-xs text-muted-foreground">
                  Key
                </Label>
                <Input
                  id="env-var-key"
                  value={envKeyDraft}
                  onChange={(e) => onChangeEnvKey(e.target.value)}
                  placeholder="BASE_URL"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="env-var-value" className="text-xs text-muted-foreground">
                  Value
                </Label>
                <Input
                  id="env-var-value"
                  type="password"
                  value={envValueDraft}
                  onChange={(e) => onChangeEnvValue(e.target.value)}
                  placeholder="Secret value"
                  className="font-mono text-xs"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={onCancelEnvForm}
                className="text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busyAction === "env_save" || !envKeyDraft.trim()}
                onClick={onSaveEnvVar}
                className="text-xs"
              >
                {busyAction === "env_save" && <Loader2 className="size-4 animate-spin" />}
                <span>Save</span>
              </Button>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
