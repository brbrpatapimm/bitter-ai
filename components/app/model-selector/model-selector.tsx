"use client";

import * as React from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MODEL_PRESETS, type AvailableModel } from "@/lib/models";
import { ModelGroupSubmenu } from "./model-group";
import { useModelSelection } from "./use-model-selection";

export interface ModelSelectorProps {
  value: string;
  models: AvailableModel[];
  activeModelUsed?: string | null;
  onChange: (next: string) => void;
  onOpenGatewaySettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  triggerClassName?: string;
}

export function ModelSelector({
  value,
  models,
  activeModelUsed,
  onChange,
  onOpenGatewaySettings,
  onOpenCustomProviderSettings,
  side = "top",
  align = "end",
  triggerClassName,
}: ModelSelectorProps) {
  const {
    parsed,
    smartestModel,
    sortedSpecificModels,
    gatewayGroups,
    activeSmartestLabel,
    label,
  } = useModelSelection(value, models, activeModelUsed);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title={
            activeSmartestLabel
              ? `Smartest · Auto-selected: ${activeSmartestLabel}`
              : label
          }
          className={cn(
            "h-7 gap-1.5 rounded-md px-2.5 text-xs font-normal text-text-secondary hover:text-foreground",
            triggerClassName
          )}
        >
          <span className="max-w-[200px] truncate">
            {label}
            {activeSmartestLabel && (
              <span className="ml-1 text-muted-foreground">
                · {activeSmartestLabel}
              </span>
            )}
          </span>
          <ChevronDown className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} side={side} className="w-68">
        <DropdownMenuLabel>Model presets</DropdownMenuLabel>
        {(["smartest", "balanced"] as const).map((key) => {
          const subtitle =
            key === "smartest" && smartestModel
              ? `Auto → ${smartestModel.name}`
              : MODEL_PRESETS[key].summary;
          return (
            <DropdownMenuItem
              key={key}
              onSelect={() => onChange(key)}
              className="flex items-center justify-between gap-2 py-2"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-foreground">
                  {MODEL_PRESETS[key].label}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {subtitle}
                </div>
              </div>
              {parsed.preset === key && (
                <Check className="size-4 shrink-0 text-espresso" />
              )}
            </DropdownMenuItem>
          );
        })}

        <DropdownMenuSeparator />

        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          By gateway
        </DropdownMenuLabel>
        {gatewayGroups.map((group) => (
          <ModelGroupSubmenu
            key={group.id}
            label={group.name}
            models={group.models}
            selectedCustomModel={parsed.customModel}
            truncateLabel
            onSelect={onChange}
          />
        ))}

        <ModelGroupSubmenu
          label="All models"
          models={sortedSpecificModels}
          selectedCustomModel={parsed.customModel}
          showProviderBadge
          onSelect={onChange}
        />

        {(onOpenCustomProviderSettings || onOpenGatewaySettings) && (
          <>
            <DropdownMenuSeparator />
            {onOpenCustomProviderSettings && (
              <DropdownMenuItem
                onSelect={() => onOpenCustomProviderSettings()}
                className="gap-2 text-xs font-medium text-foreground"
              >
                <Plus className="size-3.5 text-muted-foreground" />
                <span>Custom Provider</span>
              </DropdownMenuItem>
            )}
            {onOpenGatewaySettings && (
              <DropdownMenuItem
                onSelect={() => onOpenGatewaySettings()}
                className="text-xs text-muted-foreground"
              >
                <span>Manage gateways</span>
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
