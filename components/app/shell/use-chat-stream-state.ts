import * as React from "react";
import { type LiveContextStats, type LiveIntelligenceEvent } from "@/components/app/overview-panel";
import type { AgentToolItem, ChatAttachment, PlanStep, StreamingToolTrace, SubagentGroupItem } from "@/lib/types";
import type { PersistedGoalState } from "@/lib/chat/goal-mode";

import type { ConvStreamState } from "./shell-types";

const EMPTY_STREAM_TOOLS: AgentToolItem[] = [];
const EMPTY_STREAM_STEPS: StreamingToolTrace[] = [];
const EMPTY_STREAM_PLAN: PlanStep[] = [];
const EMPTY_STREAM_SUBAGENTS: SubagentGroupItem[] = [];

interface ChatStreamStateOptions {
  activeConversationId: string | null;
}

export function useChatStreamState({
  activeConversationId,
}: ChatStreamStateOptions) {
  const [streamsByConv, setStreamsByConv] = React.useState<Record<string, ConvStreamState>>({});
  const [activeDraftKey, setActiveDraftKey] = React.useState<string | null>(null);
  const activeDraftKeyRef = React.useRef<string | null>(null);

  const [liveContextStats, setLiveContextStats] = React.useState<LiveContextStats | null>(null);
  const [liveIntelligenceEvents, setLiveIntelligenceEvents] = React.useState<LiveIntelligenceEvent[]>([]);
  const [goalStateByConv, setGoalStateByConv] = React.useState<Record<string, PersistedGoalState | null>>({});

  const setGoalStateForConv = React.useCallback((convId: string, next: PersistedGoalState | null) => {
    if (!convId) return;
    setGoalStateByConv((prev) => ({ ...prev, [convId]: next }));
  }, []);

  React.useEffect(() => {
    activeDraftKeyRef.current = activeDraftKey;
  }, [activeDraftKey]);

  const updateConvStream = React.useCallback(
    (key: string, updater: (cur: ConvStreamState) => ConvStreamState) => {
      setStreamsByConv((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        return { ...prev, [key]: updater(cur) };
      });
    },
    []
  );

  const [latestStreamedMsgId, setLatestStreamedMsgId] = React.useState<string | null>(null);
  const [activeModelUsed, setActiveModelUsed] = React.useState<string | null>(null);
  const [fallbackFrom, setFallbackFrom] = React.useState<string | null>(null);
  const [chatError, setChatError] = React.useState<string | null>(null);
  const [rateLimitCountdown, setRateLimitCountdown] = React.useState<number | null>(null);
  const rateLimitAutoRetriedRef = React.useRef(false);
  const rateLimitTimerRef = React.useRef<number | null>(null);

  const cancelAutoRetryCountdown = React.useCallback(() => {
    if (rateLimitTimerRef.current !== null) {
      window.clearInterval(rateLimitTimerRef.current);
      rateLimitTimerRef.current = null;
    }
    setRateLimitCountdown(null);
  }, []);

  React.useEffect(() => {
    return () => {
      if (rateLimitTimerRef.current !== null) {
        window.clearInterval(rateLimitTimerRef.current);
      }
    };
  }, []);
  const lastPromptByConvRef = React.useRef<
    Map<string, { text: string; attachments?: ChatAttachment[] }>
  >(new Map());

  const nextRunIdRef = React.useRef(0);

  const abortByConvRef = React.useRef<Map<string, AbortController>>(new Map());

  const currentStreamKey = activeConversationId ?? activeDraftKey;
  const activeStream = currentStreamKey ? streamsByConv[currentStreamKey] : undefined;
  const isStreaming = Boolean(activeStream);
  const isStopping = Boolean(activeStream?.stopping);
  const streamingConvId = activeStream ? currentStreamKey : null;
  const streamingConvKey = Object.keys(streamsByConv).sort().join("|");
  const streamingConvIds = React.useMemo(
    () => (streamingConvKey ? streamingConvKey.split("|") : []),
    [streamingConvKey]
  );
  const streamingText = activeStream?.text ?? "";
  const streamingStatus = activeStream?.status ?? null;
  const streamingTools = activeStream?.tools ?? EMPTY_STREAM_TOOLS;
  const streamingSteps = activeStream?.steps ?? EMPTY_STREAM_STEPS;
  const streamingPlan = activeStream?.plan ?? EMPTY_STREAM_PLAN;
  const streamingSubagents = activeStream?.subagents ?? EMPTY_STREAM_SUBAGENTS;
  const activeGoalState = currentStreamKey ? (goalStateByConv[currentStreamKey] ?? null) : null;

  const streamsByConvRef = React.useRef(streamsByConv);
  streamsByConvRef.current = streamsByConv;
  const otherConvRunningSubagentsSig = (() => {
    const parts: string[] = [];
    for (const [streamKey, streamState] of Object.entries(streamsByConv)) {
      if (streamKey === currentStreamKey) continue;
      if (!Array.isArray(streamState.subagents) || streamState.subagents.length === 0) continue;
      for (const grp of streamState.subagents) {
        if (!Array.isArray(grp.agents)) continue;
        for (const ag of grp.agents) {
          if (ag?.id && ag.status === "running") {
            parts.push(`${streamKey}:${ag.id}:${ag.stepsCount ?? 0}`);
          }
        }
      }
    }
    return parts.join("|");
  })();

  return {
    streamsByConv,
    setStreamsByConv,
    activeDraftKey,
    setActiveDraftKey,
    activeDraftKeyRef,
    liveContextStats,
    setLiveContextStats,
    liveIntelligenceEvents,
    setLiveIntelligenceEvents,
    goalStateByConv,
    setGoalStateForConv,
    activeGoalState,
    updateConvStream,
    latestStreamedMsgId,
    setLatestStreamedMsgId,
    activeModelUsed,
    setActiveModelUsed,
    fallbackFrom,
    setFallbackFrom,
    chatError,
    setChatError,
    rateLimitCountdown,
    rateLimitAutoRetriedRef,
    cancelAutoRetryCountdown,
    lastPromptByConvRef,
    nextRunIdRef,
    abortByConvRef,
    currentStreamKey,
    isStreaming,
    isStopping,
    streamingConvId,
    streamingConvIds,
    streamingText,
    streamingStatus,
    streamingTools,
    streamingSteps,
    streamingPlan,
    streamingSubagents,
    streamsByConvRef,
    otherConvRunningSubagentsSig,
  };
}
