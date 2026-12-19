import type { AgentExecutionMode } from "@/lib/types";

import type { ChatStreamEffects, StreamRun } from "./chat-stream-context";

export async function requestChatStream(effects: ChatStreamEffects, run: StreamRun, currentConvId: string | null, effectiveExecMode: AgentExecutionMode, skipAutoPlanForTurn: boolean) {
  const { controller, runId, targetWorkspaceId, cleanText, attachments, options } = run;
  const { wsMetaMap } = effects.workspace;
  const { selectedModel, effortLevel } = effects.model;
  const { isDesktop, terminalMode, localCwd, defaultLocalDir } = effects.desktop;
  const clientRequestId = `${targetWorkspaceId}_${runId}_${Date.now()}`;
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify({
      conversationId: currentConvId ?? undefined,
      workspaceId: targetWorkspaceId,
      clientRequestId,
      message: cleanText,
      attachments:
        attachments.length > 0
          ? attachments.map((a) => ({
            name: a.name,
            mimeType: a.mimeType,
            size: a.size,
            kind: a.kind,
            dataUrl: a.dataUrl,
            textContent: a.textContent,
          }))
          : undefined,
      modelPreset: options?.modelPresetOverride ?? selectedModel,
      executionMode: effectiveExecMode,
      skipAutoPlan: skipAutoPlanForTurn,
      fromQueue: Boolean(options?.fromQueue),
      queueItemId: options?.queueItemId,
      effort: effortLevel,
      localContext:
        isDesktop && terminalMode === "local"
          ? {
            enabled: true,
            cwd: wsMetaMap[targetWorkspaceId]?.localPath || localCwd || defaultLocalDir,
          }
          : undefined,
    }),
  });

  if (!res.ok || !res.body) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `HTTP ${res.status}`);
  }
  return res.body;
}
