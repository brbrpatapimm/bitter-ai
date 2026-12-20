"use client";

import * as React from "react";
import { Check, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { McpServerClient, PopularMcpPresetClient } from "./types";

interface McpPresetsSectionProps {
  presets: PopularMcpPresetClient[];
  servers: McpServerClient[];
  installingPresetId: string | null;
  onOpenCustomDialog: () => void;
  onQuickAddPreset: (preset: PopularMcpPresetClient) => void;
}

export function McpPresetsSection({
  presets,
  servers,
  installingPresetId,
  onOpenCustomDialog,
  onQuickAddPreset,
}: McpPresetsSectionProps) {
  if (presets.length === 0) return null;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">
          Quick-Add Popular MCP Presets
        </h2>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onOpenCustomDialog}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <Plus className="size-3" />
          <span>Custom HTTP / Stdio</span>
        </Button>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {presets.slice(0, 12).map((preset) => {
          const alreadyAdded = servers.some(
            (s) => s.id === preset.id || s.name.toLowerCase() === preset.name.toLowerCase()
          );
          const isAdding = installingPresetId === preset.id;
          return (
            <div
              key={preset.id}
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3 transition-colors hover:border-control-border-hover hover:bg-secondary/20"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-medium text-foreground">
                    {preset.name}
                  </span>
                  <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[9.5px]">
                    {preset.category}
                  </Badge>
                </div>
                <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                  {preset.description}
                </p>
                {preset.requiresSetupNote && (
                  <p className="font-mono text-[10px] text-text-secondary">
                    Setup: {preset.requiresSetupNote}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-border pt-2">
                <span className="font-mono text-[10px] uppercase text-muted-foreground">
                  {preset.transport}
                </span>
                {alreadyAdded ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-positive">
                    <Check className="size-3" />
                    <span>Added</span>
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={isAdding}
                    onClick={() => onQuickAddPreset(preset)}
                    className="h-6 gap-1 px-2 text-[11px]"
                  >
                    {isAdding ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Plus className="size-3" />
                    )}
                    <span>{preset.requiresSetupNote ? "Configure" : "Add & Test"}</span>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
