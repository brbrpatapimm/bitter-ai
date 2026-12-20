"use client";

import * as React from "react";
import { ChevronDown, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TablerBoltFilledIcon, TablerServerFilledIcon } from "@/components/ui/tabler-icons";
import { PRESET_CARDS, type GatewayProviderItem } from "./types";

interface GatewayPresetPickerProps {
  providerById: Map<string, GatewayProviderItem>;
  showOtherGroup: boolean;
  onToggleOtherGroup: () => void;
  onSelectPreset: (id: string) => void;
  onOpenCustom: () => void;
}

export function GatewayPresetPicker({
  providerById,
  showOtherGroup,
  onToggleOtherGroup,
  onSelectPreset,
  onOpenCustom,
}: GatewayPresetPickerProps) {
  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-3.5">
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <TablerServerFilledIcon className="size-3.5" />
          <span>Local</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {PRESET_CARDS.filter((p) => p.group === "local").map((preset) => {
            const isAdded =
              preset.id === "ollama"
                ? Boolean(providerById.get("ollama")?.connected || providerById.get("lmstudio")?.connected)
                : Boolean(providerById.get(preset.id)?.connected);
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left transition-colors duration-150 ease-out hover:border-control-border-hover hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              >
                <span className="truncate text-xs font-medium text-foreground">{preset.name}</span>
                <span className="shrink-0 rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                  {isAdded ? "Added" : preset.tag}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <TablerBoltFilledIcon className="size-3.5" />
            <span>Free routers</span>
          </div>
          <span className="text-xs text-muted-foreground">Limits vary</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {PRESET_CARDS.filter((p) => p.group === "free").map((preset) => {
            const isAdded = providerById.get(preset.id)?.connected;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left transition-colors duration-150 ease-out hover:border-control-border-hover hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              >
                <span className="truncate text-xs font-medium text-foreground">{preset.name}</span>
                <span className="shrink-0 rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                  {isAdded ? "Added" : preset.tag}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-border pt-2">
        <button
          type="button"
          onClick={onToggleOtherGroup}
          aria-expanded={showOtherGroup}
          className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors duration-150 ease-out hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>Other</span>
          <ChevronDown
            className={cn(
              "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
              showOtherGroup && "rotate-180"
            )}
          />
        </button>
        {showOtherGroup && (
          <div className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onOpenCustom}
              className="w-full justify-between text-xs"
            >
              <span>Custom provider</span>
              <Plus className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
