"use client";

import * as React from "react";
import { motion } from "motion/react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  GatewaysSection,
  type GatewayInfoPayload,
} from "@/components/app/gateways-section";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { springs } from "@/lib/motion";
import { pickSmartestModel, type AvailableModel } from "@/lib/models";
import type { EffortLevel, ProfileData } from "@/lib/types";

const GATEWAY_PRESETS = [
  { label: "9Router", url: "http://localhost:20128/v1" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  {
    label: "Google AI Studio",
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  { label: "Groq", url: "https://api.groq.com/openai/v1" },
  { label: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1" },
  { label: "Mistral", url: "https://api.mistral.ai/v1" },
] as const;

interface ModelTabProps {
  profile: ProfileData;
  models: AvailableModel[];
  defaultEffort: EffortLevel;
  gatewayInfo: GatewayInfoPayload | null;
  showGatewayForm: boolean;
  customGatewayUrl: string;
  customGatewayKey: string;
  savingGateway: boolean;
  openCustomFormSignal: number;
  onUpdateDefaultModel: (model: string) => void;
  onChangeDefaultEffort: (effort: EffortLevel) => void;
  onToggleGatewayForm: () => void;
  onCustomGatewayUrlChange: (url: string) => void;
  onCustomGatewayKeyChange: (key: string) => void;
  onTestGateway: () => void;
  onSaveGatewayOverride: () => void;
  onResetGateway: () => void;
  onGatewayInfoChange: (next: GatewayInfoPayload) => void;
  onModelsUpdated?: () => void;
}

export function ModelTab({
  profile,
  models,
  defaultEffort,
  gatewayInfo,
  showGatewayForm,
  customGatewayUrl,
  customGatewayKey,
  savingGateway,
  openCustomFormSignal,
  onUpdateDefaultModel,
  onChangeDefaultEffort,
  onToggleGatewayForm,
  onCustomGatewayUrlChange,
  onCustomGatewayKeyChange,
  onTestGateway,
  onSaveGatewayOverride,
  onResetGateway,
  onGatewayInfoChange,
  onModelsUpdated,
}: ModelTabProps) {
  const bestModel = React.useMemo(() => pickSmartestModel(models), [models]);

  return (
    <motion.div
      key="model"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-6"
    >
      <section className="space-y-2.5">
        <CardSectionHeading>Defaults</CardSectionHeading>

        <Card className="divide-y divide-border">
          <CardRow className="flex-wrap sm:flex-nowrap">
            <div className="space-y-0.5">
              <CardTitle>Default model</CardTitle>
              <CardDescription>Model selected automatically for new chats.</CardDescription>
            </div>
            <Select
              value={profile.default_model === "fast" ? "balanced" : profile.default_model}
              onValueChange={onUpdateDefaultModel}
            >
              <SelectTrigger className="w-full sm:w-[250px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="max-w-[320px]">
                <SelectItem value="smartest">
                  <span className="block max-w-[260px] truncate">
                    {bestModel ? `Smartest (${bestModel.name})` : "Smartest"}
                  </span>
                </SelectItem>
                <SelectItem value="balanced">Balanced</SelectItem>
                {models.slice(0, 14).map((m) => (
                  <SelectItem key={m.id} value={`custom:${m.id}`}>
                    <span className="block max-w-[260px] truncate">{m.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardRow>

          <CardRow className="flex-wrap sm:flex-nowrap">
            <div className="space-y-0.5">
              <CardTitle>Thinking effort</CardTitle>
              <CardDescription>Reasoning depth applied to complex tasks.</CardDescription>
            </div>
            <Select
              value={defaultEffort}
              onValueChange={(val) => onChangeDefaultEffort(val as EffortLevel)}
            >
              <SelectTrigger className="w-full sm:w-[156px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="max">Max</SelectItem>
              </SelectContent>
            </Select>
          </CardRow>
        </Card>
      </section>

      {gatewayInfo && (
        <section className="space-y-2.5">
          <CardSectionHeading>Local Engine</CardSectionHeading>
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <CardTitle className="flex items-center gap-2">
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      gatewayInfo.connected ? "bg-positive" : "bg-destructive"
                    )}
                  />
                  <span>
                    {gatewayInfo.mode === "custom"
                      ? "Custom Gateway"
                      : gatewayInfo.mode === "embedded"
                        ? "Built-in FreeLLMAPI"
                        : "Local FreeLLMAPI"}
                  </span>
                </CardTitle>
                <CardDescription className="font-mono">
                  {gatewayInfo.connected
                    ? `${gatewayInfo.readyModelsCount} models ready`
                    : "Offline"}
                </CardDescription>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="icon-lg"
                  variant="outline"
                  disabled={savingGateway}
                  title="Refresh"
                  aria-label="Refresh gateway"
                  onClick={onTestGateway}
                >
                  <RefreshCw className={cn("size-4", savingGateway && "animate-spin")} />
                </Button>
                {gatewayInfo.mode !== "custom" && (
                  <a
                    href={gatewayInfo.dashboardUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
                  >
                    <span>Dashboard</span>
                    <ExternalLink className="size-3.5 text-muted-foreground" />
                  </a>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={onToggleGatewayForm}
                  className="text-xs"
                >
                  {showGatewayForm ? "Close" : "Configure"}
                </Button>
              </div>
            </div>

            {showGatewayForm && (
              <div className="space-y-3 border-t border-border pt-3.5">
                <div className="flex flex-wrap gap-1.5">
                  {GATEWAY_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onCustomGatewayUrlChange(preset.url)}
                      className="min-h-9 rounded-md border border-input bg-secondary/60 px-2.5 font-mono text-xs text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <Input
                    value={customGatewayUrl}
                    onChange={(e) => onCustomGatewayUrlChange(e.target.value)}
                    placeholder="Base URL"
                    className="font-mono text-xs"
                  />
                  <Input
                    type="password"
                    value={customGatewayKey}
                    onChange={(e) => onCustomGatewayKeyChange(e.target.value)}
                    placeholder="API key"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  {gatewayInfo.hasCustomOverride ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={savingGateway}
                      onClick={onResetGateway}
                      className="text-xs text-muted-foreground hover:text-foreground"
                    >
                      Reset
                    </Button>
                  ) : (
                    <span />
                  )}
                  <Button
                    type="button"
                    disabled={savingGateway}
                    onClick={onSaveGatewayOverride}
                    className="text-xs"
                  >
                    {savingGateway && <Loader2 className="size-3.5 animate-spin" />}
                    <span>Save</span>
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </section>
      )}

      {gatewayInfo && (
        <section className="space-y-2.5">
          <CardSectionHeading>Free Routers &amp; Gateways</CardSectionHeading>
          <GatewaysSection
            gatewayInfo={gatewayInfo}
            openCustomFormSignal={openCustomFormSignal}
            onGatewayInfoChange={onGatewayInfoChange}
            onModelsUpdated={onModelsUpdated}
          />
        </section>
      )}
    </motion.div>
  );
}
