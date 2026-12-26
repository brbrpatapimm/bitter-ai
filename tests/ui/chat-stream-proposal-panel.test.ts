// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createToolEvents } from "@/components/app/shell/chat-stream-tools";
import { useConversationNavigation } from "@/components/app/shell/use-conversation-navigation";
import type { ChatStreamEffects, StreamRun } from "@/components/app/shell/chat-stream-context";

function makeToolHarness(isViewing = true) {
  const setActiveProposalId = vi.fn();
  const setShowEditor = vi.fn();
  const setRightTab = vi.fn();
  const loadWorkspaceFiles = vi.fn(async () => {});
  const updateConvStream = vi.fn();
  const effects = {
    presentation: {
      setActiveQuestion: vi.fn(),
      setActiveProposalId,
      setShowEditor,
      setRightTab,
    },
    stream: { updateConvStream },
    workspace: { loadWorkspaceFiles },
    desktop: { setLocalCwd: vi.fn() },
    terminal: { setTerminalEntries: vi.fn() },
  } as unknown as ChatStreamEffects;
  const run = {
    streamKey: "conv-1",
    targetWorkspaceId: "ws-1",
    isViewingThisStream: () => isViewing,
  } as unknown as StreamRun;
  const handlers = createToolEvents(effects, run);
  return { handlers, setActiveProposalId, setShowEditor, setRightTab, loadWorkspaceFiles, updateConvStream };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("proposal panel auto-open behavior", () => {
  it("opens Review diff tab only for pending proposals in the active stream", () => {
    const h = makeToolHarness(true);
    h.handlers.proposal({ id: "prop-pending", status: "pending", filePath: "a.ts" });

    expect(h.updateConvStream).toHaveBeenCalledOnce();
    expect(h.setActiveProposalId).toHaveBeenCalledWith("prop-pending");
    expect(h.setShowEditor).toHaveBeenCalledWith(true);
    expect(h.setRightTab).toHaveBeenCalledWith("diff");
  });

  it("does not auto-open Review or overwrite activeProposalId for rejected proposals", () => {
    const h = makeToolHarness(true);
    h.handlers.proposal({ id: "prop-rejected", status: "rejected", filePath: "ui-references.html" });

    expect(h.updateConvStream).toHaveBeenCalledOnce();
    expect(h.setActiveProposalId).not.toHaveBeenCalled();
    expect(h.setShowEditor).not.toHaveBeenCalled();
    expect(h.setRightTab).not.toHaveBeenCalled();
  });

  it("refreshes files without auto-opening Review for applied proposals", () => {
    const h = makeToolHarness(true);
    h.handlers.proposal({ id: "prop-applied", status: "applied", filePath: "a.ts" });

    expect(h.loadWorkspaceFiles).toHaveBeenCalledWith("ws-1");
    expect(h.setActiveProposalId).not.toHaveBeenCalled();
    expect(h.setShowEditor).not.toHaveBeenCalled();
    expect(h.setRightTab).not.toHaveBeenCalled();
  });

  it("does not mutate UI panel state for pending proposals in background streams", () => {
    const h = makeToolHarness(false);
    h.handlers.proposal({ id: "prop-bg", status: "pending", filePath: "a.ts" });

    expect(h.updateConvStream).toHaveBeenCalledOnce();
    expect(h.setActiveProposalId).not.toHaveBeenCalled();
    expect(h.setShowEditor).not.toHaveBeenCalled();
    expect(h.setRightTab).not.toHaveBeenCalled();
  });
});

describe("conversation navigation panel reset", () => {
  it("clears activeProposalId and does not force-open editor when selecting a conversation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          conversation: { id: "conv-2", workspace_id: "ws-1", model_preset: "balanced" },
          messages: [{ id: "m1", role: "user", content: "hi" }],
        }),
      }))
    );

    const setShowEditor = vi.fn();
    const setRightTab = vi.fn();
    const setActiveUiReference = vi.fn();
    const setActiveProposalId = vi.fn();

    const { result } = renderHook(() =>
      useConversationNavigation({
        conversation: {
          activeConversationIdRef: { current: "conv-1" },
          setActiveConversationId: vi.fn(),
          setMessages: vi.fn(),
          setConversations: vi.fn(),
        },
        workspace: {
          activeWorkspaceId: "ws-1",
          setActiveWorkspaceId: vi.fn(),
          wsMetaMap: {},
          loadWorkspaceFiles: vi.fn(async () => {}),
        },
        desktop: {
          defaultLocalDir: "",
          isDesktop: false,
          setLocalCwd: vi.fn(),
        },
        model: {
          setExecutionMode: vi.fn(),
          profile: { default_model: "balanced" } as never,
          setSelectedModel: vi.fn(),
        },
        stream: {
          cancelAutoRetryCountdown: vi.fn(),
          activeDraftKeyRef: { current: null },
          setActiveDraftKey: vi.fn(),
          setActiveModelUsed: vi.fn(),
          setFallbackFrom: vi.fn(),
          setChatError: vi.fn(),
          setLatestStreamedMsgId: vi.fn(),
          abortByConvRef: { current: new Map() },
          setStreamsByConv: vi.fn(),
          lastPromptByConvRef: { current: new Map() },
        },
        queue: {
          userStoppedByConvRef: { current: new Map() },
          immediateNextByConvRef: { current: new Map() },
          setQueueByConv: vi.fn(),
          queueByConvRef: { current: {} },
          syncQueueToServer: vi.fn(),
        },
        presentation: {
          setShowEditor,
          setRightTab,
          setActiveUiReference,
          setActiveProposalId,
        },
        setViewMode: vi.fn(),
      })
    );

    await act(async () => {
      await result.current.handleSelectConversation("conv-2");
    });

    expect(setRightTab).toHaveBeenCalledWith("overview");
    expect(setActiveUiReference).toHaveBeenCalledWith(null);
    expect(setActiveProposalId).toHaveBeenCalledWith(null);
    expect(setShowEditor).not.toHaveBeenCalled();

    setActiveProposalId.mockClear();
    setShowEditor.mockClear();
    await act(async () => {
      await result.current.handleNewChat("ws-1");
    });
    expect(setShowEditor).toHaveBeenCalledWith(false);
    expect(setRightTab).toHaveBeenCalledWith("overview");
    expect(setActiveProposalId).toHaveBeenCalledWith(null);
  });
});
