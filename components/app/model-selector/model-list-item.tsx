"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { stripProviderNamespace, type AvailableModel } from "@/lib/models";

interface ModelListItemProps {
  model: AvailableModel;
  selected: boolean;
  showProviderBadge?: boolean;
  onSelect: (modelId: string) => void;
}

export function ModelListItem({
  model,
  selected,
  showProviderBadge = false,
  onSelect,
}: ModelListItemProps) {
  const statusDotClass =
    model.available === false
      ? "bg-muted-foreground/25"
      : model.executionStatus === "exhausted"
        ? "bg-muted-foreground/50"
        : "bg-foreground/80";

  return (
    <DropdownMenuItem
      onSelect={() => onSelect(`custom:${model.id}`)}
      className="flex items-center justify-between gap-2 text-xs"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)} />
        <span
          className={cn(
            "truncate font-mono",
            model.available === false && "text-muted-foreground"
          )}
        >
          {stripProviderNamespace(model.id)}
        </span>
        {showProviderBadge &&
          model.providerName &&
          model.providerId &&
          model.providerId !== "freellmapi" && (
            <span className="shrink-0 rounded border border-border px-1 py-0 text-[9px] text-muted-foreground">
              {model.providerName}
            </span>
          )}
      </div>
      {selected && <Check className="size-3.5 shrink-0 text-espresso" />}
    </DropdownMenuItem>
  );
}
