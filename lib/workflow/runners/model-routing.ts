import "server-only";

import { selectCrossFamilyCriticModel } from "@/lib/adversarial-critic";
import {
  parseModelSelection,
  resolveModelChain,
  type AvailableModel,
} from "@/lib/models";
import { resolveSubagentModelChain } from "@/lib/subagents";
import type { ResolvedWorkflowModels } from "@/lib/workflow/types";

export function resolveWorkflowModelChains(
  requestedModelRaw: string | null | undefined,
  liveModels: AvailableModel[]
): ResolvedWorkflowModels {
  const requestedModel = requestedModelRaw?.trim() || "smartest";
  const parsedSelection = parseModelSelection(requestedModel);
  const isExplicitCustomModel =
    parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);

  const selectedChain = resolveModelChain(requestedModel, liveModels);
  const smartChain = resolveModelChain("smartest", liveModels);
  const balancedChain = resolveModelChain("balanced", liveModels);
  const fastChain = resolveSubagentModelChain(liveModels, balancedChain);

  const effectiveSmart =
    selectedChain.length > 0
      ? selectedChain
      : smartChain.length > 0
        ? smartChain
        : balancedChain;

  // When user explicitly picks a specific LLM in Agent Hub, honor it across ALL stages
  const effectiveFast = isExplicitCustomModel
    ? effectiveSmart
    : fastChain.length > 0
      ? fastChain
      : effectiveSmart;

  const primaryCoderModel = effectiveSmart[0] || "";
  const crossCritic = isExplicitCustomModel
    ? null
    : selectCrossFamilyCriticModel(primaryCoderModel, liveModels, effectiveFast);

  const reviewerChain = isExplicitCustomModel
    ? effectiveSmart
    : crossCritic
      ? [crossCritic.modelId, ...effectiveFast.filter((id) => id !== crossCritic.modelId)]
      : effectiveFast;

  return {
    isExplicitCustomModel,
    effectiveSmart,
    effectiveFast,
    reviewerChain,
    liveModels,
  };
}
