"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardDescription, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AvailableModel } from "@/lib/models";
import { SettingsSwitch } from "./settings-switch";
import type {
  SubagentRoleKey,
  SubagentRoutingMode,
  SubagentRoutingState,
} from "./settings-types";

const INHERIT_VALUE = "__inherit__";

const ROLE_OPTIONS: Array<{ key: SubagentRoleKey; label: string }> = [
  { key: "planner", label: "Planner" },
  { key: "explorer", label: "Explorer" },
  { key: "coder", label: "Coder" },
  { key: "reviewer", label: "Reviewer" },
  { key: "verifier", label: "Verifier" },
];

interface SubagentRoutingSectionProps {
  models: AvailableModel[];
  routing: SubagentRoutingState;
  disabled?: boolean;
  onUpdate: (patch: Partial<SubagentRoutingState>) => void;
  onReset: () => void;
}

export function SubagentRoutingSection({
  models,
  routing,
  disabled,
  onUpdate,
  onReset,
}: SubagentRoutingSectionProps) {
  const modelIds = React.useMemo(() => new Set(models.map((m) => m.id)), [models]);
  const isDefault =
    routing.mode === "inherit_parent" &&
    !routing.allowCrossProviderFallback &&
    Object.values(routing.roleModels ?? {}).every((v) => !v?.trim()) &&
    (!routing.allowedFallbackModels || routing.allowedFallbackModels.length === 0);

  return (
    <div className="space-y-3 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <CardTitle className="text-[13px]">Sub-agent model routing</CardTitle>
          <CardDescription>
            Keep sub-agents on your active session model, let Bitter pick tiered models, or assign per role.
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Select
            disabled={disabled}
            value={routing.mode}
            onValueChange={(value) =>
              onUpdate({ mode: value as SubagentRoutingMode })
            }
          >
            <SelectTrigger aria-label="Sub-agent routing mode" className="h-8 w-[180px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="inherit_parent">Inherit parent (default)</SelectItem>
              <SelectItem value="auto">Auto (tiered)</SelectItem>
              <SelectItem value="custom">Custom per role</SelectItem>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || isDefault}
            onClick={onReset}
            className="h-8 gap-1 px-2 text-xs text-muted-foreground"
            title="Reset sub-agent routing to default"
          >
            <RotateCcw className="size-3.5" />
            <span>Reset</span>
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="text-xs font-medium text-foreground">Allow cross-provider fallback</div>
          <CardDescription>
            Off by default to prevent silent failover to unrelated providers.
          </CardDescription>
        </div>
        <SettingsSwitch
          ariaLabel="Allow cross-provider fallback"
          checked={routing.allowCrossProviderFallback}
          disabled={disabled}
          onToggle={() =>
            onUpdate({ allowCrossProviderFallback: !routing.allowCrossProviderFallback })
          }
        />
      </div>

      {routing.mode === "custom" && (
        <div className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-background/40 p-3">
          {ROLE_OPTIONS.map(({ key, label }) => {
            const current = routing.roleModels?.[key]?.trim() || "";
            const isMissing = Boolean(current && !modelIds.has(current));
            return (
              <div key={key} className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-muted-foreground">{label}</span>
                <Select
                  disabled={disabled}
                  value={current || INHERIT_VALUE}
                  onValueChange={(value) =>
                    onUpdate({
                      roleModels: {
                        [key]: value === INHERIT_VALUE ? "" : value,
                      },
                    })
                  }
                >
                  <SelectTrigger
                    aria-label={`${label} sub-agent model`}
                    className="h-8 w-full max-w-[260px] text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end" className="max-w-[320px]">
                    <SelectItem value={INHERIT_VALUE}>Use session model</SelectItem>
                    {isMissing && (
                      <SelectItem value={current}>
                        <span className="block max-w-[260px] truncate">
                          {current} (unavailable)
                        </span>
                      </SelectItem>
                    )}
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        <span className="block max-w-[260px] truncate">
                          {m.name}
                          {m.available === false ? " (unavailable)" : ""}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
