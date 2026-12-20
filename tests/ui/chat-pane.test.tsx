// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPane } from "@/components/app/chat-pane";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createEmptyPromptQueueState } from "@/lib/prompt-queue";
import type { MessageData } from "@/lib/types";

const timestamp = "2026-01-01T00:00:00.000Z";
const workspace = { id: "workspace", name: "Bitter", created_at: timestamp };
const conversation = {
  id: "conversation",
  workspace_id: workspace.id,
  title: "Chat fixture",
  model_preset: "balanced",
  created_at: timestamp,
  updated_at: timestamp,
};

function renderChatPane(overrides: Partial<ComponentProps<typeof ChatPane>> = {}) {
  const onSendMessage = vi.fn(async () => true);
  const ignore = vi.fn();
  const ignoreAsync = vi.fn(async () => {});
  render(
    <TooltipProvider>
      <ChatPane
        viewMode="chat"
        workspaces={[workspace]}
        activeWorkspace={workspace}
        conversations={[conversation]}
        activeConversation={conversation}
        messages={[]}
        streamingText=""
        streamingStatus={null}
        streamingTools={[]}
        streamingSteps={[]}
        streamingPlan={[]}
        streamingSubagents={[]}
        latestStreamedMsgId={null}
        promptQueue={createEmptyPromptQueueState()}
        streamingConvId={null}
        isStreaming={false}
        runningCommand={false}
        activeModelUsed={null}
        fallbackFrom={null}
        chatError={null}
        rateLimitCountdown={null}
        selectedModel="balanced"
        executionMode="auto"
        effortLevel="high"
        instructionFilesCount={0}
        models={[]}
        isDesktop={false}
        terminalMode="cloud"
        localCwd=""
        onCancelAutoRetry={ignore}
        onSelectModel={ignore}
        onChangeExecutionMode={ignore}
        onChangeEffortLevel={ignore}
        onApprovePlan={ignore}
        onForkConversation={ignoreAsync}
        onCompactConversation={ignoreAsync}
        onClearConversation={ignoreAsync}
        onDoctorDiagnostic={ignoreAsync}
        onRollbackCheckpoint={ignoreAsync}
        onOpenMemorySettings={ignore}
        onSelectConversation={ignore}
        onRenameConversation={ignoreAsync}
        onDeleteConversation={ignoreAsync}
        onBackToInbox={ignore}
        onNewChat={ignore}
        onOpenCommandPalette={ignore}
        onSendMessage={onSendMessage}
        onAddQueuedPrompt={() => true}
        onEditQueued={ignore}
        onSendQueuedNow={ignore}
        onRemoveQueued={ignore}
        onReorderQueued={ignore}
        onResumeQueue={ignore}
        onClearQueue={ignore}
        onStopStreaming={ignore}
        onRetryLast={ignore}
        onProposalAction={ignoreAsync}
        onInspectProposal={ignore}
        onCommandAction={ignoreAsync}
        {...overrides}
      />
    </TooltipProvider>
  );
  return { onSendMessage };
}

describe("ChatPane behavior", () => {
  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    if (scrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollIntoView);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
    vi.unstubAllGlobals();
  });

  it("shows the empty composer and sends a trimmed message on Enter", () => {
    const { onSendMessage } = renderChatPane();
    const composer = screen.getByPlaceholderText("Ask anything...");
    expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(true);

    fireEvent.change(composer, { target: { value: "  Explain this source file  " } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Explain this source file", []);
    expect(composer).toHaveProperty("value", "");
  });

  it("uses the queue composer during streaming and passes the follow-up to the shell", () => {
    const { onSendMessage } = renderChatPane({
      isStreaming: true,
      streamingConvId: conversation.id,
    });
    const composer = screen.getByPlaceholderText("Queue message...");
    fireEvent.change(composer, { target: { value: "Check the result next" } });
    expect(screen.getByRole("button", { name: "Queue message" })).toBeTruthy();

    fireEvent.keyDown(composer, { key: "Enter" });

    expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Check the result next", []);
    expect(composer).toHaveProperty("value", "");
  });

  it("selects a slash command with Enter before submitting the draft", () => {
    const { onSendMessage } = renderChatPane();
    const composer = screen.getByPlaceholderText("Ask anything...");
    fireEvent.change(composer, { target: { value: "/pla", selectionStart: 4 } });

    fireEvent.keyDown(composer, { key: "Enter" });

    expect(composer).toHaveProperty("value", "/plan ");
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("restores the prompt to the composer after confirming an undo", async () => {
    const msg: MessageData = {
      id: "user-message",
      conversation_id: conversation.id,
      role: "user",
      content: "Original prompt",
      tool_calls: null,
      model_used: null,
      created_at: timestamp,
    };
    const onUndoToPoint = vi.fn(async () => ({ ok: true, restoredPrompt: "Restored prompt" }));
    renderChatPane({ messages: [msg], onUndoToPoint });
    fireEvent.click(screen.getByRole("button", { name: "Undo to this point" }));

    expect(screen.getByRole("heading", { name: "Undo to this point?" })).toBeTruthy();
    const confirm = screen.getAllByRole("button", { name: "Undo to this point" }).at(-1)!;
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.getByPlaceholderText("Ask anything...")).toHaveProperty("value", "Restored prompt"));
    expect(onUndoToPoint).toHaveBeenCalledExactlyOnceWith(msg.id, false);
  });

  it("blocks file rollback when undo_preview fails and offers retry or chat-only Undo", async () => {
    const messages: MessageData[] = [
      {
        id: "user-message",
        conversation_id: conversation.id,
        role: "user",
        content: "Edit file",
        tool_calls: null,
        model_used: null,
        created_at: timestamp,
      },
      {
        id: "assistant-message",
        conversation_id: conversation.id,
        role: "assistant",
        content: "Done",
        tool_calls: [{ id: "p1", kind: "write_file", path: "/ws/note.txt", originalContent: "", proposedContent: "x", status: "applied" }],
        model_used: null,
        created_at: timestamp,
      },
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: "Preview failed" }), { status: 500 })
    );
    const onUndoToPoint = vi.fn(async () => ({ ok: true, restoredPrompt: "Edit file" }));
    renderChatPane({ messages, isDesktop: true, localCwd: "C:/ws", onUndoToPoint });
    fireEvent.click(screen.getByRole("button", { name: "Undo to this point" }));

    await waitFor(() => expect(screen.getByText(/Pratinjau tidak tersedia/)).toBeTruthy());
    const confirm = screen.getAllByRole("button", { name: "Undo to this point" }).at(-1)! as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Muat ulang pratinjau" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo chat saja" }));
    await waitFor(() => expect(onUndoToPoint).toHaveBeenCalledExactlyOnceWith("user-message", false));
    fetchSpy.mockRestore();
  });

  it("renders both messages and expands an Ask AI quote without markdown prefixes", () => {
    const messages: MessageData[] = [
      {
        id: "user-message",
        conversation_id: conversation.id,
        role: "user",
        content: "> First quoted line\n> Second quoted line\n\nExplain the highlighted text.",
        tool_calls: null,
        model_used: null,
        created_at: timestamp,
      },
      {
        id: "assistant-message",
        conversation_id: conversation.id,
        role: "assistant",
        content: "Here is the explanation.",
        tool_calls: null,
        model_used: null,
        created_at: timestamp,
      },
    ];
    renderChatPane({ messages });

    expect(screen.getByText("Explain the highlighted text.")).toBeTruthy();
    expect(screen.getByText("Here is the explanation.")).toBeTruthy();
    const quote = screen.getByRole("button", { name: /First quoted line/ });
    expect(screen.queryByText(/Second quoted line/)).toBeNull();
    fireEvent.click(quote);
    expect(screen.getByText("First quoted line Second quoted line").textContent)
      .toBe("First quoted line\nSecond quoted line");
    fireEvent.click(quote);
    expect(screen.queryByText(/Second quoted line/)).toBeNull();
  });
});
