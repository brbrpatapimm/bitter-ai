// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OverviewPanel } from "@/components/app/overview-panel";
import { RightPanelHeader } from "@/components/app/right-panel/tab-bar";
import { DocsPanel } from "@/components/app/docs-panel";
import { RightPanelFilesTab } from "@/components/app/right-panel/files-tab";
import { TerminalPanel } from "@/components/app/terminal-panel";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type { OverviewActivitySummary } from "@/components/app/overview-panel";

const terminalMockState: { onData: ((data: string) => void) | null } = {
  onData: null,
};
const writtenChunks: string[] = [];

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "dark" }),
}));

vi.mock("@/components/app/monaco-panel", () => ({
  CodeEditorPane: ({ path }: { path: string }) => (
    <div data-testid="mock-monaco">{path}</div>
  ),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    loadAddon() {}
    open() {}
    focus() {}
    clear() {}
    dispose() {}
    write(chunk: string) {
      writtenChunks.push(chunk);
    }
    writeln(chunk: string) {
      writtenChunks.push(`${chunk}\n`);
    }
    onData(cb: (data: string) => void) {
      terminalMockState.onData = cb;
      return { dispose: () => {} };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    fit() {}
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeDocsSnapshot(extraProjectCount = 5): DocsSnapshot {
  const projectDocs = Array.from({ length: extraProjectCount }, (_, i) => ({
    id: `project:doc_${i}`,
    name: i === 0 ? "BITTER.md" : `DOC_${i}.md`,
    scope: "project" as const,
    badge: "Project",
    subtitle: "Workspace doc",
    content: `# Doc ${i}`,
    exists: true,
    editable: true,
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));

  return {
    ok: true,
    sessionDocs: [
      {
        id: "session:task",
        name: "task.md",
        scope: "session",
        badge: "Live",
        subtitle: "2/4 completed · auto-updated",
        content: "# Session Tasks\n- [x] One\n- [x] Two\n- [ ] Three\n- [ ] Four",
        exists: true,
        editable: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
        taskProgress: { done: 2, total: 4, pct: 50 },
      },
      {
        id: "session:plan",
        name: "plan.md",
        scope: "session",
        badge: "Live",
        subtitle: "Active session plan",
        content: "# Plan\n- Step 1",
        exists: true,
        editable: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "session:summary",
        name: "session.md",
        scope: "session",
        badge: "Auto",
        subtitle: "Rolling context",
        content: "# SESSION.md\n- Goal: Clean UI",
        exists: true,
        editable: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    projectDocs,
    globalDocs: [
      {
        id: "global:memory",
        name: "MEMORY.md",
        scope: "global",
        badge: "Global",
        subtitle: "Curated memory",
        content: "# Memory",
        exists: true,
        editable: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    canCreateBitterMd: false,
  };
}

describe("Unified Obsidian Hairline Right Panel & Docs UI", () => {
  it("renders a single clean Overview header without repo label or horizontal tab strip", () => {
    const onBack = vi.fn();
    const { rerender } = render(
      <RightPanelHeader
        activeTab="overview"
        runningSubagentsCount={0}
        onBack={onBack}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("Overview")).toBeTruthy();
    expect(screen.queryByText(/bitter-ai/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Files$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Notes$/i })).toBeNull();

    // Switching into Docs shows 1 single back button to Overview
    rerender(
      <RightPanelHeader
        activeTab="docs"
        runningSubagentsCount={0}
        onBack={onBack}
        onClose={vi.fn()}
      />
    );
    const backBtn = screen.getByRole("button", { name: /Overview/i });
    fireEvent.click(backBtn);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders green task.md progress bar, unified nav rows, clean zero-states, and See all limits", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: false }),
      })
    );

    const onOpenDocs = vi.fn();
    const onOpenDiff = vi.fn();
    const modifiedFiles = Array.from({ length: 5 }, (_, i) => ({
      path: `src/file-${i}.ts`,
      name: `file-${i}.ts`,
      dir: "src",
      status: "applied",
    }));

    render(
      <OverviewPanel
        modifiedFiles={modifiedFiles}
        uploads={[]}
        skillsUsed={[]}
        subagents={[]}
        docsSnapshot={makeDocsSnapshot(5)}
        onOpenDiff={onOpenDiff}
        onOpenFiles={vi.fn()}
        onOpenTerminal={vi.fn()}
        onOpenDocs={onOpenDocs}
      />
    );

    // Unified nav items exist
    fireEvent.click(screen.getByRole("button", { name: /Review/i }));
    expect(onOpenDiff).toHaveBeenCalledTimes(1);

    // Clean fraction readout on task.md (no loading ring or progress bar)
    expect(screen.queryByTestId("task-progress-bar")).toBeNull();
    expect(screen.getByText("2/4")).toBeTruthy();

    // Empty subagents stays clean without verbose empty sentence
    expect(screen.queryByText(/No active sub-agents in this session/i)).toBeNull();

    // Modified files limited to 2 with See all (5) toggle
    expect(screen.getByText("file-0.ts")).toBeTruthy();
    expect(screen.queryByText("file-4.ts")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "See all (5)" }));
    expect(screen.getByText("file-4.ts")).toBeTruthy();

    // Context Docs accordion starts collapsed and exposes See all (6) opening Docs -> workspace
    fireEvent.click(screen.getByRole("button", { name: /Context Docs/i }));
    fireEvent.click(screen.getByRole("button", { name: "See all (6)" }));
    expect(onOpenDocs).toHaveBeenCalledWith({ subTab: "workspace", docId: null });
  });

  it("toggles task.md checkboxes and switches between Session, Project & Global, and Scratchpad in DocsPanel", () => {
    const onToggleTask = vi.fn().mockResolvedValue({ ok: true });
    const onSelectDoc = vi.fn();
    const onSubTabChange = vi.fn();

    const { rerender } = render(
      <DocsPanel
        snapshot={makeDocsSnapshot(1)}
        loading={false}
        saving={false}
        subTab="session"
        onSubTabChange={onSubTabChange}
        activeDocId="session:task"
        onSelectDoc={onSelectDoc}
        onSaveDoc={vi.fn().mockResolvedValue({ ok: true })}
        onToggleTask={onToggleTask}
        onCreateProjectBitterMd={vi.fn().mockResolvedValue({ ok: true })}
        workspaceKey="test-ws"
      />
    );

    expect(screen.getByText("2/4 (50%)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Three/i }));
    expect(onToggleTask).toHaveBeenCalledWith(2);

    // List view exposes merged Scratchpad tab
    rerender(
      <DocsPanel
        snapshot={makeDocsSnapshot(1)}
        loading={false}
        saving={false}
        subTab="session"
        onSubTabChange={onSubTabChange}
        activeDocId={null}
        onSelectDoc={onSelectDoc}
        onSaveDoc={vi.fn().mockResolvedValue({ ok: true })}
        onToggleTask={onToggleTask}
        onCreateProjectBitterMd={vi.fn().mockResolvedValue({ ok: true })}
        workspaceKey="test-ws"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Scratchpad" }));
    expect(onSubTabChange).toHaveBeenCalledWith("scratchpad");
  });

  it("renders Quiet Floating Sheet compact Activity without Unavailable spam or duplicate buttons", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: false }),
      })
    );
    const activity: OverviewActivitySummary = {
      status: "completed_unverified",
      statusLabel: "Unverified",
      headline: "2 file change(s) applied.",
      appliedFiles: 2,
      pendingFiles: 0,
      skippedFiles: 0,
      stepsCompleted: 1,
      verificationState: "skipped",
      verificationDetail: "Verification unverified: 0 tests executed",
      modelActual: "gemini-4",
      fallbackFrom: null,
      tokenUsageLabel: "Unavailable",
      costLabel: "Unavailable",
      durationLabel: "Unavailable",
      hasConflict: false,
    };

    render(
      <OverviewPanel
        modifiedFiles={[]}
        uploads={[]}
        skillsUsed={[]}
        subagents={[]}
        activity={activity}
        docsSnapshot={makeDocsSnapshot(1)}
        onQuickPrompt={vi.fn()}
        onOpenDiff={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenTerminal={vi.fn()}
        onOpenDocs={vi.fn()}
      />
    );

    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review diff" })).toBeNull();
    expect(screen.queryByRole("button", { name: "View files" })).toBeNull();
    expect(screen.getByText(/0 tests executed/i)).toBeTruthy();
    expect(screen.getByText("tasks done")).toBeTruthy();

    // Expanding Details reveals full telemetry on demand
    fireEvent.click(screen.getByRole("button", { name: /^Details$/i }));
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(2);
  });

  it("switches Files tab cleanly from full-width Explorer to full-width Monaco when narrow", () => {
    const onSelectFile = vi.fn();
    const onHideTree = vi.fn();
    const files = [
      {
        id: "1",
        workspace_id: "ws-1",
        path: "src/components/header.tsx",
        storage_path: "ws-1/src/components/header.tsx",
        content: "export const A = 1;",
        updated_at: "2026-01-01",
      },
    ];

    render(
      <RightPanelFilesTab
        showTree={true}
        onShowTree={vi.fn()}
        onHideTree={onHideTree}
        files={files}
        selectedFile={files[0]}
        draftContent={files[0].content}
        onDraftChange={vi.fn()}
        onSelectFile={onSelectFile}
        onSaveFile={vi.fn().mockResolvedValue(undefined)}
        onDeleteFile={vi.fn().mockResolvedValue(undefined)}
        onSave={vi.fn()}
        aiAutocompleteEnabled={true}
        onSelectionContextChange={vi.fn()}
      />
    );

    // Narrow panel shows Explorer full-width (Monaco hidden until file chosen)
    expect(screen.queryByTestId("mock-monaco")).toBeNull();
    fireEvent.click(screen.getByTitle("src/components/header.tsx"));
    expect(onSelectFile).toHaveBeenCalledWith("src/components/header.tsx");
    expect(onHideTree).toHaveBeenCalledTimes(1);
  });

  it("supports direct typing inside TerminalPanel without a legacy bottom form input", async () => {
    terminalMockState.onData = null;
    writtenChunks.length = 0;
    const onRunCommand = vi.fn().mockResolvedValue(undefined);

    render(
      <TerminalPanel
        entries={[]}
        onRunCommand={onRunCommand}
        onClear={vi.fn()}
        running={false}
        isDesktop={true}
        terminalMode="local"
        localCwd="C:\\Users\\Demo\\project"
      />
    );

    // Wait for async xterm dynamic import
    await vi.waitFor(() => expect(terminalMockState.onData).not.toBeNull());
    expect(screen.queryByRole("textbox")).toBeNull();

    // Type "git status" directly into xterm and press Enter
    const onData = terminalMockState.onData as ((data: string) => void) | null;
    onData?.("git status");
    onData?.("\r");
    expect(onRunCommand).toHaveBeenCalledWith("git status");
  });
});
