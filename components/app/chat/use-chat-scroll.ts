"use client";

import * as React from "react";
import { type SmoothScrollHandle, type SmoothScrollState } from "@/components/ui/smooth-scroll-area";
import { type MinimapItem } from "@/components/app/chat-minimap";
import type { ChatPaneProps } from "./chat-types";
import type { AskSelection } from "./use-ask-selection";

export function useChatScroll(
  props: ChatPaneProps,
  isStreamingThisConv: boolean,
  isNearBottomRef: React.RefObject<boolean>,
  setSelectionPopup: AskSelection["setSelectionPopup"],
) {
  const { activeConversation, isStreaming, streamingText, messages, streamingTools, streamingSteps, viewMode } = props;
  const [activeMsgId, setActiveMsgId] = React.useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = React.useState(false);
  const [streamStartedAt, setStreamStartedAt] = React.useState<number | null>(null);
  const streamRevealedLenRef = React.useRef(0);
  const [finishedRevealIds, setFinishedRevealIds] = React.useState<Record<string, boolean>>({});
  const chatScrollRef = React.useRef<SmoothScrollHandle | null>(null);
  const msgRefs = React.useRef<Map<string, HTMLElement>>(new Map());

  const handleStreamRevealProgress = React.useCallback(() => {
    if (!isNearBottomRef.current) return;
    chatScrollRef.current?.scrollToBottom(false);
  }, [isNearBottomRef]);

  const handleLiveRevealedLength = React.useCallback((len: number) => {
    streamRevealedLenRef.current = len;
  }, []);

  React.useEffect(() => {
    streamRevealedLenRef.current = 0;
  }, [activeConversation?.id]);

  React.useEffect(() => {
    if (isStreaming) {
      if (!streamingText) {
        streamRevealedLenRef.current = 0;
      }
      setStreamStartedAt((prev) => prev ?? Date.now());
    } else {
      setStreamStartedAt(null);
    }
  }, [isStreaming, streamingText]);

  // Split static message minimap from live streaming preview so every text delta
  // never re-runs markdown regex across all 50+ historical messages!
  const staticMinimapState = React.useMemo(() => {
    let turnNum = 0;
    const list: MinimapItem[] = messages.map((msg) => {
      if (msg.role === "user") turnNum += 1;
      const tools = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const rawSnippet = (msg.content || "").slice(0, 320);
      const clean = rawSnippet
        .replace(/```[\s\S]*?```/g, "[code]")
        .replace(/[`#>*_~\-|]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const fallbackTool =
        tools[0]?.kind === "write_file"
          ? `Diff: ${tools[0].path}`
          : tools[0]?.kind === "run_command"
            ? `$ ${tools[0].command}`
            : "";
      return {
        id: msg.id,
        role: msg.role === "user" ? "user" : "assistant",
        turnLabel: `#${Math.max(1, turnNum)}`,
        preview: (clean || fallbackTool || "(message)").slice(0, 96),
        hasTools: tools.length > 0,
      };
    });
    return { list, turnNum };
  }, [messages]);

  const streamPreviewHead = isStreamingThisConv ? streamingText.slice(0, 140) : "";
  const minimapItems = React.useMemo<MinimapItem[]>(() => {
    if (!isStreamingThisConv) return staticMinimapState.list;
    const streamPreview = streamPreviewHead
      .replace(/```[\s\S]*?```/g, "[code]")
      .replace(/[`#>*_~\-|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return [
      ...staticMinimapState.list,
      {
        id: "__streaming__",
        role: "assistant",
        turnLabel: `#${Math.max(1, staticMinimapState.turnNum)}`,
        preview: (streamPreview || "Responding...").slice(0, 96),
        hasTools: streamingTools.length > 0 || streamingSteps.length > 0,
      },
    ];
  }, [
    staticMinimapState,
    isStreamingThisConv,
    streamPreviewHead,
    streamingTools.length,
    streamingSteps.length,
  ]);

  const lastMinimapScanAtRef = React.useRef(0);

  const handleChatScrollChange = React.useCallback(
    (state: SmoothScrollState) => {
      isNearBottomRef.current = state.isNearBottom;
      const shouldShow = !state.isNearBottom && state.scrollHeight - state.clientHeight > 80;
      setShowScrollToBottom((prev) => (prev === shouldShow ? prev : shouldShow));
      setSelectionPopup((prev) => (prev ? null : prev));
      if (minimapItems.length === 0) return;

      const wrap = chatScrollRef.current?.getElement();
      if (!wrap) return;

      const maxScroll = Math.max(0, state.scrollHeight - state.clientHeight);
      if (maxScroll > 20 && maxScroll - state.scrollTop < 28) {
        const lastId = minimapItems[minimapItems.length - 1]?.id ?? null;
        setActiveMsgId((prev) => (prev === lastId ? prev : lastId));
        return;
      }

      // Throttle DOM layout measurement to max ~8Hz so 60/120/144fps scroll never forces reflow every frame
      const now = performance.now();
      if (now - lastMinimapScanAtRef.current < 120) return;
      lastMinimapScanAtRef.current = now;

      const wrapRect = wrap.getBoundingClientRect();
      let candidate = minimapItems[0]?.id ?? null;
      for (const item of minimapItems) {
        const el = msgRefs.current.get(item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top - wrapRect.top <= 140) {
          candidate = item.id;
        } else {
          break;
        }
      }
      setActiveMsgId((prev) => (prev === candidate ? prev : candidate));
    },
    [isNearBottomRef, minimapItems, setSelectionPopup]
  );

  const handleMinimapJump = React.useCallback((id: string, immediate = false) => {
    const el = msgRefs.current.get(id);
    if (el) {
      chatScrollRef.current?.scrollToElement(el, -24, immediate);
    }
    setActiveMsgId(id);
  }, []);

  const handleScrollToBottom = React.useCallback(() => {
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    chatScrollRef.current?.scrollToBottom(true);
    const lastId = minimapItems[minimapItems.length - 1]?.id ?? null;
    if (lastId) setActiveMsgId(lastId);
  }, [isNearBottomRef, minimapItems]);

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    const raf = window.requestAnimationFrame(() => {
      chatScrollRef.current?.scrollToBottom(true);
      const lastId = minimapItems[minimapItems.length - 1]?.id ?? null;
      if (lastId) setActiveMsgId(lastId);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeConversation?.id, viewMode]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    if (!isNearBottomRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      chatScrollRef.current?.scrollToBottom(false);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isNearBottomRef, viewMode, messages.length, streamingText, streamingTools.length, streamingSteps.length]);

  return {
    activeMsgId, showScrollToBottom, streamStartedAt, streamRevealedLenRef, finishedRevealIds, setFinishedRevealIds,
    chatScrollRef, msgRefs, handleStreamRevealProgress, handleLiveRevealedLength,
    minimapItems, handleChatScrollChange, handleMinimapJump, handleScrollToBottom,
  };
}

export type ChatScrollState = ReturnType<typeof useChatScroll>;
