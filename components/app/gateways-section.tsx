"use client";

import * as React from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { TablerPlugFilledIcon } from "@/components/ui/tabler-icons";
import type { GatewayInfoPayload, GatewayProviderItem } from "./gateways/types";
import { useGatewaysState } from "./gateways/use-gateways-state";
import { GatewayPresetPicker } from "./gateways/gateway-preset-picker";
import { GatewayForm } from "./gateways/gateway-form";
import { GatewayConnectedList } from "./gateways/gateway-connected-list";

export type { GatewayProviderItem, GatewayInfoPayload };

interface GatewaysSectionProps {
  gatewayInfo: GatewayInfoPayload;
  openCustomFormSignal?: number;
  onGatewayInfoChange: (next: GatewayInfoPayload) => void;
  onModelsUpdated?: () => void;
}

export function GatewaysSection({
  gatewayInfo,
  openCustomFormSignal,
  onGatewayInfoChange,
  onModelsUpdated,
}: GatewaysSectionProps) {
  const state = useGatewaysState({
    gatewayInfo,
    openCustomFormSignal,
    onGatewayInfoChange,
    onModelsUpdated,
  });

  const showForm = state.isCustomMode || state.activePresetId !== null;

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <TablerPlugFilledIcon className="text-foreground" />
          <span className="text-sm font-medium text-foreground">Gateways</span>
          <span className="text-xs text-muted-foreground">{state.activeCount} active</span>
          {state.appliesNextRunNotice && (
            <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] text-foreground">
              Applies to next run
            </span>
          )}
        </div>
        <Button
          type="button"
          variant={state.showAddPicker || showForm ? "secondary" : "outline"}
          onClick={() => {
            if (showForm) state.closeForm();
            else state.setShowAddPicker((v) => !v);
          }}
          className="gap-1.5 text-xs"
        >
          {state.showAddPicker || showForm ? <X className="size-4" /> : <Plus className="size-4" />}
          <span>{state.showAddPicker || showForm ? "Close" : "Add"}</span>
        </Button>
      </div>

      {(state.showAddPicker || (state.connectedProviders.length === 0 && !showForm)) && (
        <GatewayPresetPicker
          providerById={state.providerById}
          showOtherGroup={state.showOtherGroup}
          onToggleOtherGroup={() => state.setShowOtherGroup((v) => !v)}
          onSelectPreset={state.openPresetForm}
          onOpenCustom={() => state.openCustomForm()}
        />
      )}

      {showForm && <GatewayForm state={state} />}

      {state.connectedProviders.length > 0 ? (
        <GatewayConnectedList
          connectedProviders={state.connectedProviders}
          autoEligibleList={state.autoEligibleList}
          expandedRowId={state.expandedRowId}
          busyId={state.busyId}
          onToggleExpand={(id) => state.setExpandedRowId((prev) => (prev === id ? null : id))}
          onMoveAutoOrder={(id, delta) => void state.handleMoveAutoOrder(id, delta)}
          onToggleAuto={(item) => void state.handleToggleRowAuto(item)}
          onRefresh={(id) => void state.handleRefreshRow(id)}
          onEdit={(item) => (item.isCustom ? state.openCustomForm(item) : state.openPresetForm(item.id))}
          onToggleEnabled={(item) => void state.handleToggleRowEnabled(item)}
          onRemove={(id) => void state.handleRemoveRow(id)}
        />
      ) : (
        !showForm && (
          <div className="px-2 py-2 text-center text-xs text-muted-foreground">
            No gateways connected yet.
          </div>
        )
      )}
    </Card>
  );
}
