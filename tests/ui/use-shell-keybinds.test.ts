// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useShellKeybinds } from "@/components/app/shell/use-shell-keybinds";
import { getDefaultKeybinds, KEYBINDS_STORAGE_KEY, saveKeybinds } from "@/lib/keybinds-store";

function actions() {
  return {
    setCmdOpen: vi.fn(),
    setSettingsOpen: vi.fn(),
    setShowSidebar: vi.fn(),
    setShowEditor: vi.fn(),
    setViewMode: vi.fn(),
    setTheme: vi.fn(),
    handleNewChatRef: { current: vi.fn(async () => {}) },
  };
}

afterEach(() => {
  cleanup();
  localStorage.removeItem(KEYBINDS_STORAGE_KEY);
});

it("handles configured shortcuts, live remapping and cleanup", () => {
  const callbacks = actions();
  const { unmount } = renderHook(() => useShellKeybinds({ ...callbacks, settingsOpen: false }));
  expect(fireEvent.keyDown(window, { key: "k", ctrlKey: true })).toBe(false);
  expect(callbacks.setCmdOpen).toHaveBeenCalledOnce();
  saveKeybinds({ ...getDefaultKeybinds(), commandPalette: "Mod+P" });
  expect(fireEvent.keyDown(window, { key: "k", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(window, { key: "p", metaKey: true })).toBe(false);
  fireEvent.keyDown(window, { key: "3", ctrlKey: true });
  expect(callbacks.setViewMode).toHaveBeenCalledWith("automations");
  fireEvent.keyDown(window, { key: "n", ctrlKey: true });
  expect(callbacks.handleNewChatRef.current).toHaveBeenCalledOnce();
  unmount();
  expect(fireEvent.keyDown(window, { key: "p", ctrlKey: true })).toBe(true);
  expect(callbacks.setCmdOpen).toHaveBeenCalledTimes(2);
});

it("closes open settings on Escape outside the composer", () => {
  const callbacks = actions();
  const { rerender } = renderHook(
    (settingsOpen) => useShellKeybinds({ ...callbacks, settingsOpen }),
    { initialProps: true },
  );
  const composer = document.createElement("textarea");
  composer.placeholder = "Ask Bitter";
  document.body.append(composer);
  try {
    fireEvent.keyDown(window, { key: "l", ctrlKey: true });
    expect(document.activeElement).toBe(composer);
    callbacks.setSettingsOpen.mockClear();
    expect(fireEvent.keyDown(composer, { key: "Escape" })).toBe(true);
    expect(callbacks.setSettingsOpen).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
    expect(callbacks.setSettingsOpen).toHaveBeenCalledWith(false);
    rerender(false);
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(true);
  } finally {
    composer.remove();
  }
});
