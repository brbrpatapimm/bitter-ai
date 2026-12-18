"use client";

import * as React from "react";
import {
  MODEL_PRESETS,
  isNonAgentOrLowQualityModel,
  parseModelSelection,
  pickSmartestModel,
  scoreModelForDisplay,
  shouldHideModelInPicker,
  stripProviderNamespace,
  type AvailableModel,
} from "@/lib/models";

export interface ModelGatewayGroup {
  id: string;
  name: string;
  models: AvailableModel[];
}

function getAvailabilityRank(model: AvailableModel): number {
  if (model.available === false) return 3;
  if (model.executionStatus === "exhausted") return 2;
  if (model.executionStatus === "ready") return 0;
  return 1;
}

export function sortPickerModels(models: AvailableModel[]): AvailableModel[] {
  const scoreMap = new Map<string, number>();
  models.forEach((m, idx) => {
    scoreMap.set(m.id, scoreModelForDisplay(m, idx));
  });
  return [...models].sort((a, b) => {
    const tierDiff = getAvailabilityRank(a) - getAvailabilityRank(b);
    if (tierDiff !== 0) return tierDiff;
    return (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0);
  });
}

export function groupModelsByGateway(sortedModels: AvailableModel[]): ModelGatewayGroup[] {
  const groups = new Map<string, ModelGatewayGroup>();
  for (const m of sortedModels) {
    const pid = m.providerId || "freellmapi";
    const pname = m.providerName || (pid === "freellmapi" ? "FreeLLMAPI" : pid);
    let entry = groups.get(pid);
    if (!entry) {
      entry = { id: pid, name: pname, models: [] };
      groups.set(pid, entry);
    }
    entry.models.push(m);
  }
  return Array.from(groups.values());
}

export function useModelSelection(
  value: string,
  models: AvailableModel[],
  activeModelUsed?: string | null
) {
  const parsed = parseModelSelection(value);

  const pickerVisibleModels = React.useMemo(
    () => models.filter((m) => !shouldHideModelInPicker(m)),
    [models]
  );

  const cleanestAutoModels = React.useMemo(
    () => models.filter((m) => !isNonAgentOrLowQualityModel(m.id)),
    [models]
  );

  const smartestModel = React.useMemo(
    () => pickSmartestModel(cleanestAutoModels),
    [cleanestAutoModels]
  );

  const sortedSpecificModels = React.useMemo(
    () => sortPickerModels(pickerVisibleModels),
    [pickerVisibleModels]
  );

  const gatewayGroups = React.useMemo(
    () => groupModelsByGateway(sortedSpecificModels),
    [sortedSpecificModels]
  );

  const activeSmartestLabel = React.useMemo(() => {
    if (parsed.preset !== "smartest") return null;
    if (
      activeModelUsed &&
      activeModelUsed !== "auto" &&
      !activeModelUsed.startsWith("auto:")
    ) {
      const matched = pickerVisibleModels.find((m) => m.id === activeModelUsed);
      return matched?.name || stripProviderNamespace(activeModelUsed);
    }
    return smartestModel?.name || smartestModel?.id || null;
  }, [parsed.preset, activeModelUsed, pickerVisibleModels, smartestModel]);

  const customDisplayName = React.useMemo(() => {
    if (parsed.preset !== "custom" || !parsed.customModel) return null;
    const matched = models.find((m) => m.id === parsed.customModel);
    return matched?.name || stripProviderNamespace(parsed.customModel);
  }, [parsed.preset, parsed.customModel, models]);

  const label =
    parsed.preset === "custom"
      ? customDisplayName || "Custom"
      : MODEL_PRESETS[parsed.preset].label;

  return {
    parsed,
    smartestModel,
    sortedSpecificModels,
    gatewayGroups,
    activeSmartestLabel,
    label,
  };
}
