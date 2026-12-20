// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EpisodicMemoryItem } from "@/components/app/settings/settings-types";
import {
  DEFAULT_DELETION_NOTICE,
  EpisodicMemorySection,
} from "@/components/app/settings/episodic-memory-section";

const SAMPLE_ITEMS: EpisodicMemoryItem[] = [
  {
    id: 11,
    scope: "ws:alpha-1234",
    category: "preference",
    memoryKind: "preference",
    sourceKind: "user_confirmed",
    title: "Concise Replies",
    content: "Always reply briefly with code first.",
    confirmedAt: 1_700_000_000_000,
    expiresAt: null,
    filePath: null,
    recallReason: "Matched current workspace: user-confirmed preference.",
  },
  {
    id: 12,
    scope: "ws:alpha-1234",
    category: "episode",
    memoryKind: "hypothesis",
    sourceKind: "inferred",
    title: "Port Guess",
    content: "Dev server might run on 3001.",
    confirmedAt: null,
    expiresAt: 1_701_209_600_000,
    filePath: null,
    recallReason: "Matched current workspace: unconfirmed hypothesis (inferred) — verify before relying on it.",
  },
];

describe("EpisodicMemorySection UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("displays provenance badges, recall reasons, and handles inline correction and forget actions", async () => {
    const onCorrect = vi.fn(async () => true);
    const onDelete = vi.fn(async () => true);
    const onExport = vi.fn(async () => {});

    render(
      <EpisodicMemorySection
        activeWorkspace={{ id: "ws-alpha", name: "Project Alpha" }}
        scopeType="workspace"
        items={SAMPLE_ITEMS}
        saving={false}
        deletionNotice={DEFAULT_DELETION_NOTICE}
        onChangeScopeType={vi.fn()}
        onAdd={vi.fn(async () => true)}
        onCorrect={onCorrect}
        onDelete={onDelete}
        onExport={onExport}
        onWipeWorkspace={vi.fn(async () => true)}
      />
    );

    // Distinguishes confirmed preference vs unconfirmed hypothesis + shows recall reason
    expect(screen.getByText("Confirmed preference")).toBeTruthy();
    expect(screen.getByText("Hypothesis (unconfirmed)")).toBeTruthy();
    expect(screen.getByText(/Why used: Matched current workspace: user-confirmed preference/i)).toBeTruthy();
    expect(screen.getByText(/Why used: Matched current workspace: unconfirmed hypothesis/i)).toBeTruthy();

    // Honest deletion scope notice is displayed
    expect(screen.getByText(/Existing conversation history and legacy migration backups are not deleted/i)).toBeTruthy();

    // Correct flow
    fireEvent.click(screen.getByRole("button", { name: "Correct Port Guess" }));
    const contentInput = screen.getByLabelText("Edit memory content");
    fireEvent.change(contentInput, { target: { value: "Dev server runs on 3000." } });
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));

    await waitFor(() => {
      expect(onCorrect).toHaveBeenCalledWith({
        scopeType: "workspace",
        id: 12,
        newTitle: "Port Guess",
        newContent: "Dev server runs on 3000.",
      });
    });

    // Forget flow
    fireEvent.click(screen.getByRole("button", { name: "Forget Concise Replies" }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith({
        scopeType: "workspace",
        id: 11,
      });
    });

    // Export flow
    fireEvent.click(screen.getByRole("button", { name: /Export/i }));
    expect(onExport).toHaveBeenCalledWith("workspace");
  });

  it("requires exact project name and item count before enabling workspace bulk wipe", async () => {
    const onWipeWorkspace = vi.fn(async () => true);

    render(
      <EpisodicMemorySection
        activeWorkspace={{ id: "ws-alpha", name: "Project Alpha" }}
        scopeType="workspace"
        items={SAMPLE_ITEMS}
        saving={false}
        deletionNotice={DEFAULT_DELETION_NOTICE}
        onChangeScopeType={vi.fn()}
        onAdd={vi.fn(async () => true)}
        onCorrect={vi.fn(async () => true)}
        onDelete={vi.fn(async () => true)}
        onExport={vi.fn(async () => {})}
        onWipeWorkspace={onWipeWorkspace}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Clear workspace/i }));
    const confirmButton = screen.getByRole("button", { name: "Confirm clear workspace" }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    // Wrong project name -> still disabled
    fireEvent.change(screen.getByLabelText("Confirm project name"), {
      target: { value: "Project Beta" },
    });
    fireEvent.change(screen.getByLabelText("Confirm item count"), {
      target: { value: "2" },
    });
    expect(confirmButton.disabled).toBe(true);

    // Right project name, wrong count -> still disabled
    fireEvent.change(screen.getByLabelText("Confirm project name"), {
      target: { value: "Project Alpha" },
    });
    fireEvent.change(screen.getByLabelText("Confirm item count"), {
      target: { value: "1" },
    });
    expect(confirmButton.disabled).toBe(true);

    // Both exact -> enabled and submits
    fireEvent.change(screen.getByLabelText("Confirm item count"), {
      target: { value: "2" },
    });
    expect(confirmButton.disabled).toBe(false);
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(onWipeWorkspace).toHaveBeenCalledWith({
        confirmWorkspaceName: "Project Alpha",
        expectedCount: 2,
      });
    });
  });

  it("shows true totalCount separately from paginated slice and requires totalCount for wipe confirmation", async () => {
    const onWipeWorkspace = vi.fn(async () => true);

    render(
      <EpisodicMemorySection
        activeWorkspace={{ id: "ws-alpha", name: "Project Alpha" }}
        scopeType="workspace"
        items={SAMPLE_ITEMS}
        totalCount={101}
        saving={false}
        deletionNotice={DEFAULT_DELETION_NOTICE}
        onChangeScopeType={vi.fn()}
        onAdd={vi.fn(async () => true)}
        onCorrect={vi.fn(async () => true)}
        onDelete={vi.fn(async () => true)}
        onExport={vi.fn(async () => {})}
        onWipeWorkspace={onWipeWorkspace}
      />
    );

    expect(screen.getByText(/101 active items \(showing 2\)/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Clear workspace/i }));
    const confirmButton = screen.getByRole("button", { name: "Confirm clear workspace" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Confirm project name"), {
      target: { value: "Project Alpha" },
    });

    // Page length (2) is rejected; full active count (101) enables confirmation
    fireEvent.change(screen.getByLabelText("Confirm item count"), { target: { value: "2" } });
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Confirm item count"), { target: { value: "101" } });
    expect(confirmButton.disabled).toBe(false);
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(onWipeWorkspace).toHaveBeenCalledWith({
        confirmWorkspaceName: "Project Alpha",
        expectedCount: 101,
      });
    });
  });
});
