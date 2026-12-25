import { NextResponse } from "next/server";
import { parseModelSelection, resolveDesktopFastModelChain, resolveModelChain, resolveVisionModelChain } from "@/lib/models";
import { buildDiverseFailoverBackups } from "@/lib/model-failover";
import { getKnownProviderSecrets } from "@/lib/cloud-providers";
import { countTrackedRepoFiles } from "@/lib/subagents";
import { classifyToolProfile } from "@/lib/token-optimizer";
import { filterModelChainForLocalPrivacy } from "@/lib/local-llm-hub";
import { classifyTurnComplexity, resolveInstantFastModelChain } from "@/lib/complexity-router";
import type { EffortLevel } from "@/lib/types";

import type { ChatRequestPayload } from "@/lib/chat/request-schema";

interface ResolveTurnModelsInput {
  effectivePreset: string;
  liveCatalog: { models: import("@/lib/models").AvailableModel[]; live: boolean; };
  hasImageAttachments: boolean;
  liveIds: string[];
  isDeepCoding: boolean;
  canUseLocalFs: boolean;
  localCwd: string;
  historyRows: ({ id: string; role: string; content: string; tool_calls: unknown; } | { role: string; content: string; tool_calls: null; })[];
  message: string;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  recentContextText: string;
  isDesktopControlTurn: boolean;
  isActiveDesktopContext: boolean;
  isPlanMode: boolean;
  autoDeepResearch: boolean;
  attachments: ChatRequestPayload["attachments"] extends infer T ? NonNullable<T> : never;
  mcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  agentPrefs: import("@/lib/agent-context").AgentPreferences;
  controlCmd: import("@/lib/mouse-control").ParsedControlDeviceCommand;
  intent: import("@/lib/chat/intent-router").ChatTurnIntentResult;
  requestedEffort: "low" | "medium" | "high" | "max" | undefined;
}

export function resolveTurnModels({
  effectivePreset,
  liveCatalog,
  hasImageAttachments,
  liveIds,
  isDeepCoding,
  canUseLocalFs,
  localCwd,
  historyRows,
  message,
  enabledSkills,
  recentContextText,
  isDesktopControlTurn,
  isActiveDesktopContext,
  isPlanMode,
  autoDeepResearch,
  attachments,
  mcpBindings,
  agentPrefs,
  controlCmd,
  intent,
  requestedEffort,
}: ResolveTurnModelsInput) {
  const resolveInitialCandidates = () => {
    const parsedSelection = parseModelSelection(effectivePreset);
    const isExplicitModelSelection =
      parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);

    const buildExplicitWithFailoverChain = (primaryModel: string): string[] => {
      // Honor explicit model selection strictly by default; only append cross-provider
      // backups when the user explicitly opts into cross-provider fallback.
      if (!agentPrefs.subagentRouting?.allowCrossProviderFallback) {
        return [primaryModel];
      }
      const smartBackups = resolveModelChain("smartest", liveCatalog.models);
      const balancedBackups = resolveModelChain("balanced", liveCatalog.models);
      // Keep user's explicit model strictly first; guarantee provider-diverse backups
      // so a transient rate limit on one provider seamlessly falls back across healthy providers.
      const diverseBackups = buildDiverseFailoverBackups(
        primaryModel,
        [...smartBackups, ...balancedBackups],
        6
      );
      return [primaryModel, ...diverseBackups];
    };

    const baseModelChain =
      isExplicitModelSelection && parsedSelection.customModel
        ? buildExplicitWithFailoverChain(parsedSelection.customModel)
        : hasImageAttachments
          ? resolveVisionModelChain(effectivePreset, liveIds)
          : isDeepCoding && (effectivePreset === "balanced" || effectivePreset === "auto")
            ? resolveModelChain("smartest", liveCatalog.models)
            : resolveModelChain(effectivePreset, liveCatalog.models);
    return { baseModelChain, isExplicitModelSelection };
  };
  const { baseModelChain, isExplicitModelSelection } = resolveInitialCandidates();
  const knownSecrets = getKnownProviderSecrets();

  const trackedRepoFilesForRouting = canUseLocalFs ? countTrackedRepoFiles(localCwd) : 0;
  const hasPriorToolsInConv = (historyRows ?? []).some((row) => {
    const tc = (row as { tool_calls?: unknown }).tool_calls;
    return Array.isArray(tc) && tc.length > 0;
  });
  const preDirectSlash = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  const hasPreDirectSkill = Boolean(
    preDirectSlash?.[1] &&
    enabledSkills.some((s) => s.slug.toLowerCase() === preDirectSlash[1].toLowerCase())
  );
  const classifiedToolProfile = classifyToolProfile({
    message,
    recentContext: recentContextText,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isPlanMode,
    isDeepCoding,
    autoDeepResearch,
    hasAttachments: attachments.length > 0,
    hasImageAttachments,
    hasDirectSkill: hasPreDirectSkill,
    hasRelevantMcp: mcpBindings.length > 0,
  });

  const earlyComplexity = classifyTurnComplexity({
    message,
    historyCount: (historyRows ?? []).length,
    toolProfile: classifiedToolProfile,
    isDeepCoding,
    isDesktopControlTurn,
    autoDeepResearch,
    hasAttachments: attachments.length > 0,
    hasDirectSkill: hasPreDirectSkill,
    repoFileCount: trackedRepoFilesForRouting,
    hasLocalWorkspace: canUseLocalFs,
    hasPriorTools: hasPriorToolsInConv,
  });

  // ALWAYS honor an explicitly selected model verbatim (never silently downgrade `-high` to `-low`).
  // Auto fast-routing applies ONLY to auto presets (`balanced` / `smartest`), never explicit picks.
  const rawModelChain =
    isDesktopControlTurn && !isExplicitModelSelection
      ? resolveDesktopFastModelChain(liveCatalog.models, baseModelChain)
      : earlyComplexity.tier === "instant" && !isExplicitModelSelection
        ? resolveInstantFastModelChain(liveCatalog.models, baseModelChain)
        : baseModelChain;

  // Strict Air-Gapped / Local-Only Privacy Mode enforcement (zero cloud leakage):
  const modelChain = agentPrefs.localOnlyPrivacyMode
    ? filterModelChainForLocalPrivacy(rawModelChain, liveCatalog.models)
    : rawModelChain;

  if (agentPrefs.localOnlyPrivacyMode && modelChain.length === 0) {
    return NextResponse.json(
      {
        error:
          "Local-Only Privacy Mode is active, but no local offline LLM engine was detected on 127.0.0.1 (Ollama :11434, LM Studio :1234, llama.cpp :8080, or Atomic Chat :1337). Start a local model engine or disable Privacy Mode in Overview -> Intelligence.",
      },
      { status: 503 }
    );
  }

  // Structural desktop-continuation flag (explicit /control-device or real desktop tool used on prior turn).
  // Never downgrade effort or blind the core brain based solely on fragile language-keyword guesses.
  const isExplicitDesktopFastTurn =
    controlCmd.invoked || intent.previousTurnUsedDesktopTools;

  const effectiveEffort: EffortLevel = isExplicitDesktopFastTurn
    ? "low"
    : requestedEffort
      ? requestedEffort
      : earlyComplexity.tier === "instant" && !isExplicitModelSelection
        ? "low"
        : isDeepCoding
          ? "high"
          : agentPrefs.defaultEffort;

  return {
    classifiedToolProfile,
    effectiveEffort,
    modelChain,
    isExplicitDesktopFastTurn,
    earlyComplexity,
    isExplicitModelSelection,
    knownSecrets,
  };
}
