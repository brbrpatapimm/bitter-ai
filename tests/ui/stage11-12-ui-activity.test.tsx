// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultKeybinds, saveKeybinds } from "@/lib/keybinds-store";
import { WorkspaceTitlebar } from "@/components/app/shell/titlebar";
import { OnboardingChecklist } from "@/components/app/chat/onboarding-checklist";
import { buildAgentActivitySummary } from "@/components/app/overview/activity-summary";
import { OverviewActivitySection } from "@/components/app/overview/activity-section";
import type { MessageData } from "@/lib/types";

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "dark", setTheme: vi.fn() }),
}));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Stage 11 — Unified Keybind Labels & Quick Start Guide", () => {
  it("reflects customized command palette shortcut live in titlebar on Windows", () => {
    render(
      <WorkspaceTitlebar
        workspaceName="Bitter Demo"
        applyingUpdate={false}
        settingsOpen={false}
        editorOpen={false}
        hasPendingProposals={false}
        onToggleSidebar={vi.fn()}
        onOpenSearch={vi.fn()}
        onToggleEditor={vi.fn()}
        onToggleSettings={vi.fn()}
        onRestartToUpdate={vi.fn()}
      />
    );

    expect(screen.getByTitle("Command Palette (Ctrl+K)")).toBeTruthy();

    // Update command palette shortcut via keybinds store event
    const next = getDefaultKeybinds();
    next.commandPalette = "Mod+Shift+P";
    act(() => {
      saveKeybinds(next);
    });

    expect(screen.getByTitle("Command Palette (Ctrl+Shift+P)")).toBeTruthy();
  });

  it("renders, dismisses, persists, and replays the zero-quota onboarding quick start guide", () => {
    const onInsertPrompt = vi.fn();
    render(<OnboardingChecklist onInsertPrompt={onInsertPrompt} />);

    // Visible initially after mount
    expect(screen.getByRole("region", { name: "Quick start guide" })).toBeTruthy();

    // Clicking sample read-only prompt inserts text without calling any provider
    fireEvent.click(screen.getByRole("button", { name: /Try a safe read-only prompt/i }));
    expect(onInsertPrompt).toHaveBeenCalledWith(
      "Inspect the workspace and summarize the main modules."
    );

    // Dismiss hides guide and shows replay button
    fireEvent.click(screen.getByRole("button", { name: "Dismiss quick start guide" }));
    expect(screen.queryByRole("region", { name: "Quick start guide" })).toBeNull();
    const replayBtn = screen.getByRole("button", { name: /Quick start guide/i });
    expect(replayBtn).toBeTruthy();

    // Replay restores the guide
    fireEvent.click(replayBtn);
    expect(screen.getByRole("region", { name: "Quick start guide" })).toBeTruthy();
  });
});

describe("Stage 12 — Honest Agent Activity Summary & Panel", () => {
  it("reports real saved/pending/skipped file counts, verification state, fallback, and Unavailable for missing cost/tokens", () => {
    const messages: MessageData[] = [
      {
        id: "m-1",
        conversation_id: "conv-1",
        role: "user",
        content: "Fix auth",
        tool_calls: null,
        model_used: null,
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "m-2",
        conversation_id: "conv-1",
        role: "assistant",
        content: "Done.",
        model_used: "mock-fallback",
        created_at: "2026-01-01T00:00:05Z",
        tool_calls: [
          {
            kind: "write_file",
            id: "w-1",
            path: "src/a.ts",
            proposedContent: "a",
            originalContent: "old",
            status: "applied",
          },
          {
            kind: "write_file",
            id: "w-2",
            path: "src/b.ts",
            proposedContent: "b",
            originalContent: "old",
            status: "pending",
          },
          {
            kind: "write_file",
            id: "w-3",
            path: "src/c.ts",
            proposedContent: "c",
            originalContent: "old",
            status: "rejected",
          },
          {
            kind: "run_command",
            id: "c-1",
            command: "npm run test:unit",
            allowed: true,
            status: "executed",
            exitCode: 0,
          },
          {
            kind: "turn_outcome",
            id: "o-1",
            status: "partial",
            taskKind: "edit",
            normal: false,
            queueAction: "pause",
            pauseReason: "verification_failed",
            summary: "1 applied, 1 pending review, 1 skipped.",
          },
        ],
      },
    ];

    const summary = buildAgentActivitySummary({
      messages,
      streamingTools: [],
      streamingSteps: [],
      streamingStatus: null,
      isStreamingThisConv: false,
      isStopping: false,
      activeModelUsed: "mock-fallback",
      fallbackFrom: "mock-primary",
    });

    expect(summary.status).toBe("partial");
    expect(summary.appliedFiles).toBe(1);
    expect(summary.pendingFiles).toBe(1);
    expect(summary.skippedFiles).toBe(1);
    expect(summary.verificationState).toBe("passed");
    expect(summary.modelActual).toBe("mock-fallback");
    expect(summary.fallbackFrom).toBe("mock-primary");
    expect(summary.costLabel).toBe("Unavailable");
    expect(summary.tokenUsageLabel).toBe("Unavailable");

    const onOpenDiff = vi.fn();
    const onOpenFiles = vi.fn();
    render(
      <OverviewActivitySection
        activity={summary}
        onOpenDiff={onOpenDiff}
        onOpenFiles={onOpenFiles}
      />
    );

    expect(screen.getByText("1 saved · 1 pending · 1 skipped")).toBeTruthy();
    expect(screen.getByText("Checks passed (exit 0)")).toBeTruthy();
    expect(screen.getByText("Fallback used (requested: mock-primary).")).toBeTruthy();
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole("button", { name: /Review diff/i }));
    fireEvent.click(screen.getByRole("button", { name: /View files/i }));
    expect(onOpenDiff).toHaveBeenCalledTimes(1);
    expect(onOpenFiles).toHaveBeenCalledTimes(1);
  });

  it("shows Stopping... and disables Stop button while abort is in progress", () => {
    const onStop = vi.fn();
    const stoppingSummary = buildAgentActivitySummary({
      messages: [],
      streamingTools: [],
      streamingSteps: [],
      streamingStatus: "Running checks...",
      isStreamingThisConv: true,
      isStopping: true,
      activeModelUsed: "mock-model",
      fallbackFrom: null,
    });

    expect(stoppingSummary.status).toBe("stopping");
    render(
      <OverviewActivitySection
        activity={stoppingSummary}
        onStopStreaming={onStop}
      />
    );

    const stopBtn = screen.getByRole("button", { name: "Stopping active run" }) as HTMLButtonElement;
    expect(stopBtn.disabled).toBe(true);
    fireEvent.click(stopBtn);
    expect(onStop).not.toHaveBeenCalled();
  });
});
