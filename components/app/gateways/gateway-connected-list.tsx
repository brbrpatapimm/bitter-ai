"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, ExternalLink, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TablerRefreshFilledIcon } from "@/components/ui/tabler-icons";
import type { GatewayProviderItem } from "./types";

interface GatewayConnectedListProps {
  connectedProviders: GatewayProviderItem[];
  autoEligibleList: GatewayProviderItem[];
  expandedRowId: string | null;
  busyId: string | null;
  onToggleExpand: (id: string) => void;
  onMoveAutoOrder: (id: string, delta: -1 | 1) => void;
  onToggleAuto: (item: GatewayProviderItem) => void;
  onRefresh: (id: string) => void;
  onEdit: (item: GatewayProviderItem) => void;
  onToggleEnabled: (item: GatewayProviderItem) => void;
  onRemove: (id: string) => void;
}

interface ConnectedGatewayRowProps {
  cp: GatewayProviderItem;
  autoIdx: number;
  autoCount: number;
  isExpanded: boolean;
  isBusy: boolean;
  onToggleExpand: () => void;
  onMoveAutoOrder: (delta: -1 | 1) => void;
  onToggleAuto: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onToggleEnabled: () => void;
  onRemove: () => void;
}

function resolveStatusAppearance(cp: GatewayProviderItem) {
  if (!cp.enabled) return { statusText: "Paused", dotClass: "bg-muted-foreground" };
  if (cp.rateLimited) return { statusText: "Rate limited", dotClass: "bg-amber-400" };
  return { statusText: "Ready", dotClass: "bg-positive" };
}

function ConnectedGatewayRowHeader({
  cp,
  panelId,
  isExpanded,
  onToggleExpand,
}: {
  cp: GatewayProviderItem;
  panelId: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  const { statusText, dotClass } = resolveStatusAppearance(cp);
  const badgeLabel = cp.tag || (cp.isCustom ? "Custom" : "Free");

  return (
    <button
      type="button"
      aria-expanded={isExpanded}
      aria-controls={panelId}
      onClick={onToggleExpand}
      className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
        <span className="truncate text-sm font-medium text-foreground">{cp.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {cp.modelsCount ?? cp.curatedModelsCount} models
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
          {badgeLabel}
        </span>
        {cp.hasKey && cp.keyPreview && (
          <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground">
            {cp.keyPreview}
          </span>
        )}
        <span className="hidden text-xs text-muted-foreground sm:inline">{statusText}</span>
        <ChevronDown
          className={cn(
            "size-4 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
            isExpanded && "rotate-180"
          )}
        />
      </div>
    </button>
  );
}

function ConnectedGatewayAutoBar({
  cp,
  autoIdx,
  autoCount,
  isBusy,
  onMoveAutoOrder,
  onToggleAuto,
}: {
  cp: GatewayProviderItem;
  autoIdx: number;
  autoCount: number;
  isBusy: boolean;
  onMoveAutoOrder: (delta: -1 | 1) => void;
  onToggleAuto: () => void;
}) {
  const isAutoOn = Boolean(cp.includeInAutoPool && cp.category !== "paid");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-foreground">Auto mode</span>
        {cp.category === "paid" && <span className="text-xs text-muted-foreground">Manual only</span>}
      </div>
      <div className="flex items-center gap-1.5">
        {autoIdx >= 0 && autoCount > 1 && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={isBusy || autoIdx === 0}
              aria-label="Move up"
              onClick={() => onMoveAutoOrder(-1)}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={isBusy || autoIdx === autoCount - 1}
              aria-label="Move down"
              onClick={() => onMoveAutoOrder(1)}
            >
              <ChevronDown className="size-4" />
            </Button>
          </div>
        )}
        <button
          type="button"
          role="switch"
          aria-label={`Auto mode for ${cp.name}`}
          aria-checked={isAutoOn}
          disabled={isBusy || cp.category === "paid"}
          onClick={onToggleAuto}
          className="inline-flex min-h-11 min-w-11 items-center justify-end rounded-lg disabled:opacity-45"
        >
          <span
            className={cn(
              "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150",
              isAutoOn ? "border-foreground bg-foreground" : "border-input bg-secondary hover:border-control-border-hover"
            )}
          >
            <span
              className={cn(
                "inline-block size-4.5 rounded-full transition-transform duration-150",
                isAutoOn ? "translate-x-5.5 bg-background" : "translate-x-0.5 bg-muted-foreground"
              )}
            />
          </span>
        </button>
      </div>
    </div>
  );
}

function ConnectedGatewayDetails(props: Omit<ConnectedGatewayRowProps, "isExpanded" | "onToggleExpand"> & { panelId: string }) {
  const { cp, panelId, isBusy, onRefresh, onEdit, onToggleEnabled, onRemove } = props;
  return (
    <div id={panelId} className="space-y-3 border-t border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="truncate font-mono text-xs text-muted-foreground">{cp.baseUrl}</span>
        {cp.dataPolicyUrl ? (
          <a
            href={cp.dataPolicyUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-9 items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            <span>Data policy</span>
            <ExternalLink className="size-3" />
          </a>
        ) : cp.tag === "Free" ? (
          <span className="text-xs text-muted-foreground">Limits vary</span>
        ) : null}
      </div>

      <ConnectedGatewayAutoBar
        cp={cp}
        autoIdx={props.autoIdx}
        autoCount={props.autoCount}
        isBusy={isBusy}
        onMoveAutoOrder={props.onMoveAutoOrder}
        onToggleAuto={props.onToggleAuto}
      />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" disabled={isBusy} onClick={onRefresh} className="gap-1.5 text-xs">
          {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <TablerRefreshFilledIcon className="size-3.5" />}
          <span>Refresh</span>
        </Button>
        <Button type="button" variant="outline" disabled={isBusy} onClick={onEdit} className="text-xs">Edit</Button>
        <Button
          type="button"
          variant="ghost"
          disabled={isBusy}
          onClick={onToggleEnabled}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          {cp.enabled ? "Pause" : "Enable"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={isBusy}
          onClick={onRemove}
          className="text-xs text-muted-foreground hover:text-destructive"
        >
          Remove
        </Button>
      </div>
    </div>
  );
}

function ConnectedGatewayRow(props: ConnectedGatewayRowProps) {
  const panelId = `gw-row-panel-${props.cp.id}`;
  return (
    <div>
      <ConnectedGatewayRowHeader
        cp={props.cp}
        panelId={panelId}
        isExpanded={props.isExpanded}
        onToggleExpand={props.onToggleExpand}
      />
      {props.isExpanded && <ConnectedGatewayDetails {...props} panelId={panelId} />}
    </div>
  );
}

export function GatewayConnectedList(props: GatewayConnectedListProps) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
      {props.connectedProviders.map((cp) => (
        <ConnectedGatewayRow
          key={cp.id}
          cp={cp}
          autoIdx={props.autoEligibleList.findIndex((item) => item.id === cp.id)}
          autoCount={props.autoEligibleList.length}
          isExpanded={props.expandedRowId === cp.id}
          isBusy={props.busyId === cp.id}
          onToggleExpand={() => props.onToggleExpand(cp.id)}
          onMoveAutoOrder={(delta) => props.onMoveAutoOrder(cp.id, delta)}
          onToggleAuto={() => props.onToggleAuto(cp)}
          onRefresh={() => props.onRefresh(cp.id)}
          onEdit={() => props.onEdit(cp)}
          onToggleEnabled={() => props.onToggleEnabled(cp)}
          onRemove={() => props.onRemove(cp.id)}
        />
      ))}
    </div>
  );
}
