// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SidebarWorkspaceTree } from "@/components/app/sidebar/workspace-tree";
import { WorkspacePanels } from "@/components/app/shell/workspace-panels";
import type { ConversationData, WorkspaceData } from "@/lib/types";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
});

const WORKSPACES: WorkspaceData[] = [
  {
    id: "ws-1",
    name: "Default",
    local_path: "C:\\Projects\\bitter-ai",
    pinned: false,
    created_at: "2026-01-01T00:00:00.000Z",
  },
];

const CONVERSATIONS: ConversationData[] = [
  {
    id: "conv-1",
    workspace_id: "ws-1",
    title: "Tinjau codebase proyek",
    model_preset: "smartest",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
];

describe("SidebarWorkspaceTree", () => {
  it("keeps stable scrollbar gutter and fixed action cluster without extra row icons", () => {
    const { container } = render(
      <SidebarWorkspaceTree
        workspaces={WORKSPACES}
        conversations={CONVERSATIONS}
        activeWorkspaceId="ws-1"
        activeConversationId="conv-1"
        viewMode="chat"
        streamingConvId={null}
        defaultLocalDir="C:\\Projects"
        onSelectWorkspace={vi.fn()}
        onSelectConversation={vi.fn()}
        onNewChat={vi.fn()}
        onRenameConversation={vi.fn().mockResolvedValue(undefined)}
        onDeleteConversation={vi.fn()}
        onTogglePinWorkspace={vi.fn()}
        onSelectWorkspaceFolder={vi.fn().mockResolvedValue(undefined)}
        onOpenSettingsTarget={vi.fn()}
        onOpenDeleteTarget={vi.fn()}
      />
    );

    const scrollViewport = container.querySelector('[data-scroll-physics="lenis-silky-momentum"]');
    expect(scrollViewport?.className).toContain("[scrollbar-gutter:stable]");

    // Conversation button renders title cleanly with zero speech-bubble icon inside
    const convButton = screen.getByRole("button", { name: "Tinjau codebase proyek" });
    expect(convButton.querySelector("svg")).toBeNull();

    // Workspace row has only the folder icon (no chevron) and fixed-width action container
    const wsButton = screen.getByRole("button", { name: "Default" });
    expect(wsButton.querySelectorAll("svg")).toHaveLength(1);

    const newChatBtn = screen.getByRole("button", { name: "New conversation in Default" });
    const actionsWrapper = newChatBtn.parentElement;
    expect(actionsWrapper?.className).toContain("w-[50px]");
    expect(actionsWrapper?.className).toContain("shrink-0");

    // Toggling open/close preserves the workspace row structure and swaps folder icon cleanly
    fireEvent.click(wsButton);
    expect(wsButton.querySelectorAll("svg")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "New conversation in Default" }).parentElement).toBe(
      actionsWrapper
    );
  });
});

describe("WorkspacePanels floating card layout", () => {
  it("renders editor/overview as an independent floating card separated from main workspace", () => {
    const { container, rerender } = render(
      <WorkspacePanels
        settingsOpen={false}
        showSidebar={true}
        showEditor={true}
        sidebar={<div>Sidebar</div>}
        main={<div>Main</div>}
        editor={<div>Editor</div>}
      />
    );

    const mainPanel = container.querySelector("#bitter-panel-main");
    const editorPanel = container.querySelector("#bitter-panel-editor");
    expect(mainPanel?.getAttribute("data-joined-right")).toBeNull();
    expect(editorPanel?.getAttribute("data-joined-left")).toBeNull();
    expect(editorPanel?.getAttribute("data-floating-card")).toBe("true");

    rerender(
      <WorkspacePanels
        settingsOpen={false}
        showSidebar={true}
        showEditor={false}
        sidebar={<div>Sidebar</div>}
        main={<div>Main</div>}
        editor={<div>Editor</div>}
      />
    );

    // Still renders cleanly during/after close without errors
    expect(container.querySelector("#bitter-panel-main")).toBeTruthy();
  });
});
