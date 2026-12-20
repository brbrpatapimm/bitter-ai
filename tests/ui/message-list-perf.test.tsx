// @vitest-environment jsdom
import * as React from "react";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { MessageData } from "@/lib/types";
import type { ChatStreamEffects, StreamRun } from "@/components/app/shell/chat-stream-context";
import { createProgressEvents } from "@/components/app/shell/chat-stream-progress";

let messageItemRenderCount = 0;

vi.mock("@/components/app/chat/message-item", () => ({
  MessageItem: React.memo(function MockMessageItem({
    msg,
  }: {
    msg: MessageData;
  }) {
    messageItemRenderCount += 1;
    return <div data-testid={`msg-${msg.id}`}>{msg.content}</div>;
  }),
}));

import {
  DEFAULT_VISIBLE_MESSAGE_WINDOW,
  MessageList,
  type MessageListProps,
} from "@/components/app/chat/message-list";

function makeMessages(count: number): MessageData[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m-${i + 1}`,
    conversation_id: "conv-1",
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Turn message ${i + 1}`,
    tool_calls: null,
    model_used: i % 2 === 0 ? null : "mock-model",
    created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
  }));
}

function makeBaseProps(messages: MessageData[]): MessageListProps {
  return {
    messages,
    hasUndoHandler: true,
    activeConvIdForMsgs: "conv-1",
    isDesktop: true,
    localCwd: "C:/repo",
    markdownComponents: {},
    activeUiReferenceId: null,
    isStreaming: false,
    latestStreamedMsgId: null,
    finishedRevealIds: {},
    streamRevealedLenRef: { current: 0 },
    handleStreamRevealProgress: () => {},
    setFinishedRevealIds: () => {},
    runningCommand: false,
    msgHandlersRef: {
      current: {
        openBlankQueueInput: () => {},
      } as MessageListProps["msgHandlersRef"]["current"],
    },
    composerRef: { current: null },
    msgRefs: { current: new Map() },
    setUndoRollbackFiles: () => {},
    setUndoTarget: () => {},
  };
}

afterEach(() => {
  cleanup();
  messageItemRenderCount = 0;
  vi.useRealTimers();
});

describe("Stage 09 — Chat Render Windowing, Streaming Throttle & Lazy RightPanel", () => {
  it("windows 120-message conversations, expands earlier turns on click, and avoids O(N) re-renders on append", () => {
    const initial = makeMessages(120);
    const baseProps = makeBaseProps(initial);

    const { rerender } = render(<MessageList {...baseProps} />);

    // Only the latest DEFAULT_VISIBLE_MESSAGE_WINDOW (80) messages render initially
    expect(messageItemRenderCount).toBe(DEFAULT_VISIBLE_MESSAGE_WINDOW);
    expect(screen.getByRole("button", { name: /Show earlier messages \(40 hidden\)/i })).toBeTruthy();
    expect(screen.queryByTestId("msg-m-1")).toBeNull();
    expect(screen.getByTestId("msg-m-120")).toBeTruthy();

    // Appending 1 new message must NOT re-render all 80 historical MessageItems
    messageItemRenderCount = 0;
    const appended = [
      ...initial,
      {
        id: "m-121",
        conversation_id: "conv-1",
        role: "user" as const,
        content: "Turn message 121",
        tool_calls: null,
        model_used: null,
        created_at: new Date(1_700_000_999_000).toISOString(),
      },
    ];
    rerender(<MessageList {...baseProps} messages={appended} />);
    expect(screen.getByTestId("msg-m-121")).toBeTruthy();
    // Only the new item + previous tail boundary items whose idx/isLast/isOffscreen shifted
    expect(messageItemRenderCount).toBeLessThanOrEqual(4);

    // Clicking "Show earlier messages" reveals the hidden turns cleanly
    fireEvent.click(screen.getByRole("button", { name: /Show earlier messages/i }));
    expect(screen.getByTestId("msg-m-1")).toBeTruthy();
  });

  it("throttles bgSessions updates during rapid streaming deltas and cancels pending flush on abort", () => {
    vi.useFakeTimers();
    const setBgSessions = vi.fn();
    const updateConvStream = vi.fn();
    const controller = new AbortController();

    const run: StreamRun = {
      controller,
      runId: 1,
      targetWorkspaceId: "ws-1",
      fgSessionKey: "fg_1",
      tempUserMsg: makeMessages(1)[0],
      cleanText: "hello",
      attachments: [],
      options: undefined,
      isViewingThisStream: () => true,
      streamKey: "conv-1",
      pendingDeltaChunk: "",
      deltaFlushTimer: null,
      lastBgPreviewAt: 0,
      resolvedConvId: "conv-1",
      streamErrored: false,
      streamErrorDetail: null,
      doneReceived: false,
      terminalLocked: false,
      serverTurnOutcome: null,
      streamTextAccum: "",
      hadDesktopControlTool: false,
      flushPendingDelta() {
        if (run.deltaFlushTimer !== null) {
          window.clearTimeout(run.deltaFlushTimer);
          run.deltaFlushTimer = null;
        }
        if (run.controller.signal.aborted || !run.pendingDeltaChunk) return;
        const batch = run.pendingDeltaChunk;
        run.pendingDeltaChunk = "";
        updateConvStream(run.streamKey, (cur: { text: string }) => ({
          ...cur,
          text: cur.text + batch,
        }));
      },
      cancelPendingDelta() {
        if (run.deltaFlushTimer !== null) {
          window.clearTimeout(run.deltaFlushTimer);
          run.deltaFlushTimer = null;
        }
        run.pendingDeltaChunk = "";
      },
    };
    controller.signal.addEventListener("abort", () => run.cancelPendingDelta(), { once: true });

    const effects = {
      stream: {
        updateConvStream,
        setLiveContextStats: vi.fn(),
        setLiveIntelligenceEvents: vi.fn(),
      },
      background: {
        setBgSessions,
      },
    } as unknown as ChatStreamEffects;

    const handlers = createProgressEvents(effects, run);

    // Emit 100 rapid 64-char deltas within 10ms -> throttled to 1 bgSessions update
    for (let i = 0; i < 100; i++) {
      handlers.delta({ text: "x".repeat(64) });
    }
    expect(setBgSessions).toHaveBeenCalledTimes(1);

    // Abort (Stop) cancels pending delta timer before it can flush
    controller.abort();
    vi.advanceTimersByTime(200);
    expect(updateConvStream).not.toHaveBeenCalled();
    expect(run.pendingDeltaChunk).toBe("");
    expect(run.deltaFlushTimer).toBeNull();
  });

  it("defers Monaco and TerminalPanel bundles via next/dynamic in RightPanel", () => {
    const rightPanelPath = path.resolve(process.cwd(), "components/app/right-panel.tsx");
    const src = fs.readFileSync(rightPanelPath, "utf8");
    expect(src).toContain('import dynamic from "next/dynamic"');
    expect(src).not.toMatch(/^import\s+\{[^}]*TerminalPanel[^}]*\}\s+from/m);
    expect(src).not.toMatch(/^import\s+\{[^}]*RightPanelFilesTab[^}]*\}\s+from/m);
    expect(src).not.toMatch(/^import\s+\{[^}]*RightPanelDiffTab[^}]*\}\s+from/m);
    expect(src).toContain('import("@/components/app/terminal-panel")');
    expect(src).toContain('import("@/components/app/right-panel/files-tab")');
    expect(src).toContain('import("@/components/app/right-panel/diff-tab")');
  });
});
