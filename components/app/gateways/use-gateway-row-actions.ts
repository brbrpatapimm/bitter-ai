"use client";

import * as React from "react";
import { toast } from "sonner";
import type { GatewayInfoPayload, GatewayProviderItem } from "./types";
import { postGatewayAction, type GatewayActionResponse } from "./gateway-actions";

export function useGatewayRowActions(params: {
  autoEligibleList: GatewayProviderItem[];
  expandedRowId: string | null;
  setExpandedRowId: React.Dispatch<React.SetStateAction<string | null>>;
  setAppliesNextRunNotice: React.Dispatch<React.SetStateAction<boolean>>;
  onGatewayInfoChange: (next: GatewayInfoPayload) => void;
  onModelsUpdated?: () => void;
}) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const {
    autoEligibleList,
    expandedRowId,
    setExpandedRowId,
    setAppliesNextRunNotice,
    onGatewayInfoChange,
    onModelsUpdated,
  } = params;

  const runRowMutation = async (
    id: string,
    payload: Record<string, unknown>,
    onSuccess?: (data: GatewayActionResponse) => void
  ) => {
    setBusyId(id);
    try {
      const { ok, data } = await postGatewayAction(payload);
      if (!ok) {
        if (payload.action === "refresh_provider_models") toast.error(data.error || "Refresh failed");
        return;
      }
      onGatewayInfoChange(data);
      onModelsUpdated?.();
      onSuccess?.(data);
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshRow = (id: string) =>
    runRowMutation(id, { action: "refresh_provider_models", id }, (data) => {
      if (data.refreshed?.ok) toast.success(`Refreshed · ${data.refreshed.count} models`);
      else toast.error(data.refreshed?.message || "Refresh failed");
    });

  const handleRemoveRow = (id: string) =>
    runRowMutation(id, { action: "remove_cloud_provider", id }, () => {
      setAppliesNextRunNotice(true);
      if (expandedRowId === id) setExpandedRowId(null);
      toast.success("Gateway removed");
    });

  const handleToggleRowAuto = (item: GatewayProviderItem) => {
    if (item.category === "paid") return;
    return runRowMutation(
      item.id,
      { action: "update_provider_settings", id: item.id, includeInAutoPool: !item.includeInAutoPool },
      () => setAppliesNextRunNotice(true)
    );
  };

  const handleToggleRowEnabled = (item: GatewayProviderItem) =>
    runRowMutation(
      item.id,
      { action: "update_provider_settings", id: item.id, enabled: !item.enabled },
      () => setAppliesNextRunNotice(true)
    );

  const handleMoveAutoOrder = (id: string, delta: -1 | 1) => {
    const ids = autoEligibleList.map((p) => p.id);
    const idx = ids.indexOf(id);
    const swapIdx = idx + delta;
    if (idx < 0 || swapIdx < 0 || swapIdx >= ids.length) return;
    const nextIds = [...ids];
    [nextIds[idx], nextIds[swapIdx]] = [nextIds[swapIdx], nextIds[idx]];
    return runRowMutation(id, { action: "reorder_auto_providers", order: nextIds }, () =>
      setAppliesNextRunNotice(true)
    );
  };

  return {
    busyId,
    handleRefreshRow,
    handleRemoveRow,
    handleToggleRowAuto,
    handleToggleRowEnabled,
    handleMoveAutoOrder,
  };
}
