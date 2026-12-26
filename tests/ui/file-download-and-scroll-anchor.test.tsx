// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { RightPanelFilesBar } from "@/components/app/right-panel/files-tab";
import { DocsPanel } from "@/components/app/docs-panel";
import { useChatMarkdown } from "@/components/app/chat/use-chat-markdown";
import type { DocsSnapshot } from "@/lib/session-docs-types";

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("file download, reveal, and relative link handling", () => {
  it("renders Download and Open in folder controls in RightPanelFilesBar", () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(
      <RightPanelFilesBar
        showTree
        onToggleTree={vi.fn()}
        selectedFile={{
          id: "local:fix.md",
          workspace_id: "ws-1",
          path: "fix.md",
          storage_path: "C:\\ws\\fix.md",
          content: "# Fix Spec",
          updated_at: "2026-12-26T00:00:00.000Z",
        }}
        draftContent="# Fix Spec"
        localCwd="C:\\ws"
        isDesktop
        editorSelection={null}
        aiAutocompleteEnabled
        onToggleAutocomplete={vi.fn()}
        isDirty={false}
        saving={false}
        onSave={vi.fn()}
      />
    );

    const dlBtn = screen.getByRole("button", { name: "Download file" });
    expect(screen.getByRole("button", { name: "Open in folder" })).toBeTruthy();
    fireEvent.click(dlBtn);
    expect(clickSpy).toHaveBeenCalledOnce();
  });

  it("renders Download button in DocsPanel and triggers blob download", () => {
    const createObj = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-doc");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const snapshot: DocsSnapshot = {
      ok: true,
      sessionDocs: [
        {
          id: "session:custom:fix.md",
          name: "fix.md",
          scope: "session",
          badge: "Note",
          subtitle: "Fix Spec",
          content: "# Fix Spec",
          exists: true,
          editable: true,
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      ],
      projectDocs: [],
      globalDocs: [],
      canCreateBitterMd: false,
    };

    render(
      <DocsPanel
        snapshot={snapshot}
        loading={false}
        saving={false}
        subTab="session"
        onSubTabChange={vi.fn()}
        activeDocId="session:custom:fix.md"
        onSelectDoc={vi.fn()}
        onSaveDoc={vi.fn().mockResolvedValue({ ok: true })}
        onToggleTask={vi.fn().mockResolvedValue({ ok: true })}
        onCreateProjectBitterMd={vi.fn().mockResolvedValue({ ok: true })}
        workspaceKey="ws-1"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Download fix.md" }));
    expect(createObj).toHaveBeenCalledOnce();
    expect(clickSpy).toHaveBeenCalledOnce();
  });

  it("routes relative file links through onOpenFileLink instead of browser navigation", () => {
    const onOpenFileLink = vi.fn();
    const { result } = renderHook(() => useChatMarkdown(vi.fn(), onOpenFileLink));
    const LinkComp = result.current.a;

    render(<LinkComp href="fix.md">fix.md</LinkComp>);
    fireEvent.click(screen.getByText("fix.md"));
    expect(onOpenFileLink).toHaveBeenCalledWith("fix.md");
  });
});
