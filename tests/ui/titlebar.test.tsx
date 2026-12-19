// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceTitlebar } from "@/components/app/shell/titlebar";

function titlebarProps(): ComponentProps<typeof WorkspaceTitlebar> {
  return {
    workspaceName: "Bitter workspace",
    applyingUpdate: false,
    settingsOpen: false,
    editorOpen: false,
    hasPendingProposals: false,
    onToggleSidebar: vi.fn(),
    onOpenSearch: vi.fn(),
    onToggleEditor: vi.fn(),
    onToggleSettings: vi.fn(),
    onRestartToUpdate: vi.fn(),
  };
}

describe("Workspace titlebar", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the workspace and forwards clicks to the shell", () => {
    const props = titlebarProps();
    const { rerender } = render(<WorkspaceTitlebar {...props} />);
    expect(screen.getByText("Bitter workspace")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar (Ctrl+B)" }));
    fireEvent.click(screen.getByTitle("Command Palette (Ctrl+K)"));
    fireEvent.click(screen.getByRole("button", { name: "Open Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(props.onToggleSidebar).toHaveBeenCalledOnce();
    expect(props.onOpenSearch).toHaveBeenCalledOnce();
    expect(props.onToggleEditor).toHaveBeenCalledOnce();
    expect(props.onToggleSettings).toHaveBeenCalledOnce();

    rerender(<WorkspaceTitlebar {...props} editorOpen />);
    expect(screen.getByRole("button", { name: "Hide Editor" })).toBeTruthy();
  });

  it("keeps window controls clickable and disables restart during an update", async () => {
    const invoke = vi.fn(async () => false);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    const props = titlebarProps();
    const { rerender } = render(<WorkspaceTitlebar {...props} updateVersion="0.15.0" />);

    expect(screen.getByRole("banner").getAttribute("data-tauri-drag-region")).toBe("deep");
    const minimize = await screen.findByRole("button", { name: "Minimize window" });
    expect(minimize.closest('[data-tauri-drag-region]')?.getAttribute("data-tauri-drag-region")).toBe("false");
    expect(screen.getByRole("button", { name: "Settings" }).closest('[data-tauri-drag-region]')?.getAttribute("data-tauri-drag-region")).toBe("false");
    fireEvent.click(minimize);
    expect(invoke).toHaveBeenCalledWith("plugin:window|minimize", undefined);

    fireEvent.click(screen.getByRole("button", { name: "Restart to Update" }));
    expect(props.onRestartToUpdate).toHaveBeenCalledOnce();
    rerender(<WorkspaceTitlebar {...props} updateVersion="0.15.0" applyingUpdate />);
    const updating = screen.getByRole("button", { name: "Updating..." });
    expect(updating).toHaveProperty("disabled", true);
    fireEvent.click(updating);
    expect(props.onRestartToUpdate).toHaveBeenCalledOnce();
  });
});
