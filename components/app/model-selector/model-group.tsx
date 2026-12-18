"use client";

import * as React from "react";
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import type { AvailableModel } from "@/lib/models";
import { ModelListItem } from "./model-list-item";

interface ModelGroupSubmenuProps {
  label: string;
  models: AvailableModel[];
  selectedCustomModel?: string | null;
  showProviderBadge?: boolean;
  truncateLabel?: boolean;
  onSelect: (value: string) => void;
}

export function ModelGroupSubmenu({
  label,
  models,
  selectedCustomModel,
  showProviderBadge = false,
  truncateLabel = false,
  onSelect,
}: ModelGroupSubmenuProps) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className={truncateLabel ? "truncate" : undefined}>{label}</span>
        <span className="ml-auto mr-1 font-mono text-[10px] text-muted-foreground">
          {models.length}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-68 p-1"
        onWheel={(e) => e.stopPropagation()}
      >
        <div
          data-lenis-prevent="true"
          className="max-h-[260px] overflow-x-hidden overflow-y-auto overscroll-contain pr-0.5"
        >
          {models.map((m) => (
            <ModelListItem
              key={m.id}
              model={m}
              selected={selectedCustomModel === m.id}
              showProviderBadge={showProviderBadge}
              onSelect={onSelect}
            />
          ))}
        </div>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
