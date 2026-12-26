import { extractAutoLearnedHabits } from "@/lib/agent-brain";
import { listAllSkills } from "@/lib/skills-store";
import { classifyChatTurnIntent } from "@/lib/chat/intent-router";
import { getSuppressedSkillNames } from "@/lib/memory-index";
import { appendMemoryNote, readAgentPreferences } from "@/lib/agent-context";
import { resolveMemoryWorkspaceKey } from "@/lib/memory/workspace-identity";

import type { ChatRequestPayload } from "@/lib/chat/request-schema";

interface CollectTurnContextInput {
  isLocalMode: boolean;
  localCwd: string;
  mcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  fileRows: { path: string; content: string; }[];
  liveCatalog: { models: import("@/lib/models").AvailableModel[]; live: boolean; };
  attachments: ChatRequestPayload["attachments"] extends infer T ? NonNullable<T> : never;
  message: string;
  historyRows: ({ id: string; role: string; content: string; tool_calls: unknown; } | { role: string; content: string; tool_calls: null; })[];
  canUseLocalFs: boolean;
  isPlanMode: boolean;
  workspaceId: string | undefined;
}

export function collectTurnContext({
  isLocalMode,
  localCwd,
  mcpBindings,
  fileRows,
  liveCatalog,
  attachments,
  message,
  historyRows,
  canUseLocalFs,
  isPlanMode,
  workspaceId,
}: CollectTurnContextInput) {
  const suppressedSkills = getSuppressedSkillNames();
  const enabledSkills = listAllSkills(isLocalMode ? localCwd : undefined).filter(
    (s) => s.enabled && !suppressedSkills.has(s.slug) && !suppressedSkills.has(s.name)
  );
  const mcpBindingMap = new Map(mcpBindings.map((b) => [b.functionName, b]));

  const workspaceFiles = (fileRows ?? []) as Array<{ path: string; content: string }>;
  const fileMap = new Map(workspaceFiles.map((f) => [f.path, f.content]));
  const liveIds = liveCatalog.models.map((m) => m.id);
  const hasImageAttachments = attachments.some(
    (a) =>
      a.kind === "image" &&
      typeof a.dataUrl === "string" &&
      a.dataUrl.startsWith("data:image/")
  );

  const intent = classifyChatTurnIntent({
    message,
    historyRows: (historyRows ?? []) as Array<{
      role?: string | null;
      content?: string | null;
      tool_calls?: unknown;
    }>,
    canUseLocalFs,
    isPlanMode,
    hasImageAttachments,
    hasAnyAttachments: attachments.length > 0,
  });
  const {
    turnMode,
    controlCmd,
    controlDeviceAuthorized,
    isExplicitControlSession,
    isDesktopControlTurn,
    isActiveDesktopContext,
    isVaneSearchTurn,
    autoDeepResearch,
    isDeepCoding,
    recentContextText,
  } = intent;

  // Auto-learn durable user preferences, corrections & contact aliases automatically
  const agentPrefs = readAgentPreferences();
  if (agentPrefs.autoMemoryEnabled && message.trim()) {
    const prevAssistantRow = (historyRows ?? []).find((r) => r.role === "assistant");
    const learned = extractAutoLearnedHabits(message, String(prevAssistantRow?.content || ""));
    const autoLearnWorkspaceKey = resolveMemoryWorkspaceKey({
      workspaceId,
      localCwd,
      isLocalMode: isLocalMode && canUseLocalFs,
    });
    for (const h of learned) {
      appendMemoryNote(h.note, h.scope, autoLearnWorkspaceKey || undefined);
    }
  }

  return {
    hasImageAttachments,
    liveIds,
    isDeepCoding,
    enabledSkills,
    recentContextText,
    isDesktopControlTurn,
    isActiveDesktopContext,
    autoDeepResearch,
    agentPrefs,
    controlCmd,
    intent,
    controlDeviceAuthorized,
    isExplicitControlSession,
    turnMode,
    workspaceFiles,
    fileMap,
    isVaneSearchTurn,
    mcpBindingMap,
  };
}
