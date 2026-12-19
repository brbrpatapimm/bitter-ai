// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PromptQueueCrown } from "@/components/app/prompt-queue-crown";
import { createEmptyPromptQueueState } from "@/lib/prompt-queue";

const queuedItem = {
  id: "queued-1",
  conversationId: "conversation",
  prompt: "Review the result",
  position: 0,
  status: "pending" as const,
  createdAt: 1,
};

function renderQueue(overrides: Partial<ComponentProps<typeof PromptQueueCrown>> = {}) {
  const onAddItem = vi.fn(() => true);
  const onResume = vi.fn();
  const onClear = vi.fn();
  render(
    <PromptQueueCrown
      queueState={{ ...createEmptyPromptQueueState(), mode: "active", items: [queuedItem] }}
      onAddItem={onAddItem}
      onEdit={vi.fn()}
      onRemove={vi.fn()}
      onReorder={vi.fn()}
      onSendNow={vi.fn()}
      onResume={onResume}
      onClear={onClear}
      {...overrides}
    />
  );
  return { onAddItem, onResume, onClear };
}

describe("Prompt Queue bar behavior", () => {
  afterEach(cleanup);

  it("shows pending prompts and opens a blank inline row to add one", () => {
    const { onAddItem } = renderQueue();
    expect(screen.getByText("1 queued")).toBeTruthy();
    expect(screen.getByText(queuedItem.prompt)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add prompt to queue" }));
    const draft = screen.getByPlaceholderText("Type queued prompt...");
    expect(draft).toHaveProperty("value", "");
    fireEvent.change(draft, { target: { value: "  Check the final output  " } });
    fireEvent.keyDown(draft, { key: "Enter" });

    expect(onAddItem).toHaveBeenCalledExactlyOnceWith("Check the final output");
    expect(screen.queryByPlaceholderText("Type queued prompt...")).toBeNull();
  });

  it("shows the pause reason and forwards Resume and Clear actions", () => {
    const { onResume, onClear } = renderQueue({
      queueState: {
        mode: "paused",
        pauseReason: "restored",
        pauseDetail: null,
        items: [queuedItem],
      },
    });
    const banner = within(screen.getByRole("status"));
    expect(banner.getByText("Queue restored after restart.")).toBeTruthy();

    fireEvent.click(banner.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalledOnce();
    fireEvent.click(banner.getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Clear queue" }));
    expect(onClear).toHaveBeenCalledTimes(2);
  });
});
