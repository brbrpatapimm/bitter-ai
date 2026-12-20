import "server-only";

import type OpenAI from "openai";
import {
  resetAgyAcpDaemon,
  sendAcpNotification,
  sendAcpRpc,
  touchAgyDaemonIdleTimer,
} from "./acp-daemon";
import {
  buildReusedPromptBlocks,
  buildUpdatedSessionEntry,
  extractSystemFlags,
  resolveAcpSessionReuse,
} from "./acp-session";
import { computeStableMcpToolSig } from "./acp-tools";
import {
  collectRecentImageBlocks,
  computeConversationAnchor,
} from "./message-utils";
import { formatMessagesToPrompt } from "./prompt-format";
import {
  getIsolatedAcpSandboxDir,
  resolveFastEffortModel,
  sanitizeCliModelArg,
} from "./runtime";
import {
  MAX_WARM_ACP_SESSIONS,
  type AcpPromptBlock,
  type ActiveAcpTurnSession,
  type AgyAcpAttemptOptions,
  type AgyAcpDaemonState,
} from "./types";

export interface OpenAcpSessionParams {
  st: AgyAcpDaemonState;
  model: string;
  messages: unknown[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined;
  reasoningEffort: string | undefined;
  options?: AgyAcpAttemptOptions;
}

export interface PreparedAcpSession {
  sessionId: string;
  reusedSession: boolean;
  promptBlocks: AcpPromptBlock[];
  activeKeyModel: string;
  currentConversationKey: string;
  currentMcpToolSig: string | null;
  sysIsPlanMode: boolean;
  currentResponseControls: string;
  currentTurnId: string;
  prev: ActiveAcpTurnSession | null;
}

function evictOldestIdleSessionIfFull(st: AgyAcpDaemonState): void {
  if (st.sessions.size < MAX_WARM_ACP_SESSIONS) return;
  let oldestKey: string | null = null;
  let oldestTime = Number.POSITIVE_INFINITY;
  for (const [k, sess] of st.sessions.entries()) {
    if (!sess.busy && sess.lastUsedAt < oldestTime) {
      oldestTime = sess.lastUsedAt;
      oldestKey = k;
    }
  }
  if (!oldestKey) return;
  const evicted = st.sessions.get(oldestKey);
  st.sessions.delete(oldestKey);
  if (evicted) {
    void sendAcpRpc(st, "session/close", { sessionId: evicted.sessionId }, 5000).catch(() => {});
  }
}

async function applySessionModel(
  st: AgyAcpDaemonState,
  sessionId: string,
  preferredModel: string,
  originalSafeModel: string
): Promise<void> {
  if (!preferredModel || preferredModel === "auto") return;
  try {
    await sendAcpRpc(st, "session/set_model", { sessionId, modelId: preferredModel }, 10_000);
  } catch {
    if (originalSafeModel && originalSafeModel !== preferredModel) {
      await sendAcpRpc(
        st,
        "session/set_model",
        { sessionId, modelId: originalSafeModel },
        10_000
      ).catch(() => {});
    }
  }
}

export async function openOrReuseAcpSession(
  params: OpenAcpSessionParams
): Promise<PreparedAcpSession> {
  const { st, model, messages, tools, reasoningEffort, options } = params;
  const preferredModel = resolveFastEffortModel(model, reasoningEffort);
  const originalSafeModel = sanitizeCliModelArg(model);
  const activeKeyModel = preferredModel || originalSafeModel || "auto";

  const currentMcpToolSig = computeStableMcpToolSig(tools);
  const { planMode: sysIsPlanMode, responseControls: currentResponseControls } =
    extractSystemFlags(messages);
  const currentConversationKey = options?.conversationId?.trim()
    ? `conv:${options.conversationId.trim()}`
    : `anchor:${computeConversationAnchor(messages)}`;
  const currentTurnId = options?.turnId?.trim() || "";

  const prev = st.sessions.get(currentConversationKey) ?? null;
  const reuseDecision = resolveAcpSessionReuse(prev, {
    messages,
    modelId: activeKeyModel,
    conversationKey: currentConversationKey,
    planMode: sysIsPlanMode,
    mcpToolSig: currentMcpToolSig,
    turnId: currentTurnId,
    forceFreshSession: options?.forceFreshSession,
  });

  if (reuseDecision.reuse && prev) {
    prev.busy = true;
    prev.lastUsedAt = Date.now();
    const promptBlocks = buildReusedPromptBlocks({
      prev,
      deltaMessages: reuseDecision.deltaMessages,
      messages,
      tools,
      responseControls: currentResponseControls,
    });
    return {
      sessionId: prev.sessionId,
      reusedSession: true,
      promptBlocks,
      activeKeyModel,
      currentConversationKey,
      currentMcpToolSig,
      sysIsPlanMode,
      currentResponseControls,
      currentTurnId,
      prev,
    };
  }

  if (prev && !prev.busy) {
    st.sessions.delete(currentConversationKey);
    void sendAcpRpc(st, "session/close", { sessionId: prev.sessionId }, 5000).catch(() => {});
  }

  evictOldestIdleSessionIfFull(st);

  const newSessionRes = (await sendAcpRpc(
    st,
    "session/new",
    { cwd: getIsolatedAcpSandboxDir(), mcpServers: [] },
    15_000
  )) as { sessionId?: string };

  if (!newSessionRes?.sessionId) {
    throw new Error("Antigravity ACP did not return a sessionId");
  }
  const sessionId = newSessionRes.sessionId;
  await applySessionModel(st, sessionId, preferredModel, originalSafeModel);

  const basePromptText = formatMessagesToPrompt(messages, tools, 120_000);
  const promptText = options?.recoveryNotice
    ? `${basePromptText}\n\n${options.recoveryNotice}`
    : basePromptText;
  const initialImages = collectRecentImageBlocks(messages, 2);
  const promptBlocks: AcpPromptBlock[] = [
    { type: "text", text: promptText || "Hello" },
    ...initialImages,
  ];

  return {
    sessionId,
    reusedSession: false,
    promptBlocks,
    activeKeyModel,
    currentConversationKey,
    currentMcpToolSig,
    sysIsPlanMode,
    currentResponseControls,
    currentTurnId,
    prev,
  };
}

export interface FinalizeAcpSessionParams {
  st: AgyAcpDaemonState;
  prepared: PreparedAcpSession;
  messages: unknown[];
  succeeded: boolean;
  timedOutByWatchdog: boolean;
  promptErr: Error | null;
}

export function finalizeAcpSession(params: FinalizeAcpSessionParams): void {
  const { st, prepared, messages, succeeded, timedOutByWatchdog, promptErr } = params;
  const { sessionId, currentConversationKey, reusedSession } = prepared;

  const currentEntry = st.sessions.get(currentConversationKey);
  if (succeeded && (!currentEntry || reusedSession || !currentEntry.busy)) {
    st.sessions.set(
      currentConversationKey,
      buildUpdatedSessionEntry({
        sessionId,
        modelId: prepared.activeKeyModel,
        conversationKey: currentConversationKey,
        planMode: prepared.sysIsPlanMode,
        currentMcpToolSig: prepared.currentMcpToolSig,
        turnId: prepared.currentTurnId,
        messages,
        reusedSession,
        prev: prepared.prev,
        responseControls: prepared.currentResponseControls,
      })
    );
  } else {
    if (currentEntry?.sessionId === sessionId) {
      st.sessions.delete(currentConversationKey);
    }
    const isTimeoutErr =
      timedOutByWatchdog || Boolean(promptErr && /timed out/i.test(promptErr.message));
    const hasOtherActiveSessions = st.sessionListeners.size > 0 || st.pending.size > 0;
    if (isTimeoutErr && !hasOtherActiveSessions) {
      resetAgyAcpDaemon();
    } else {
      if (isTimeoutErr) {
        sendAcpNotification(st, "session/cancel", { sessionId });
      }
      void sendAcpRpc(st, "session/close", { sessionId }, 5000).catch(() => {});
    }
  }
  touchAgyDaemonIdleTimer();
}
