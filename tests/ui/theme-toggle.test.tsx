// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  APPEARANCE_EVENT,
  APPEARANCE_STORAGE_KEY,
  loadAppearanceSettings,
  saveAppearanceSettings,
} from "@/lib/appearance-store";

const mockSetTheme = vi.fn();
let mockResolvedTheme: "dark" | "light" = "dark";

vi.mock("next-themes", () => ({
  useTheme: () => ({
    resolvedTheme: mockResolvedTheme,
    setTheme: mockSetTheme,
  }),
}));

import { ThemeToggle } from "@/components/theme-toggle";

describe("ThemeToggle appearance sync", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "dark";
    document.documentElement.style.colorScheme = "dark";
    mockResolvedTheme = "dark";
    mockSetTheme.mockReset();
    mockSetTheme.mockImplementation((next: string) => {
      mockResolvedTheme = next === "light" ? "light" : "dark";
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("toggles dark -> light -> dark, persists to appearance-store, and dispatches APPEARANCE_EVENT", () => {
    const events: string[] = [];
    const listener = (ev: Event) => {
      const detail = (ev as CustomEvent<{ themeId?: string }>).detail;
      if (detail?.themeId) events.push(detail.themeId);
    };
    window.addEventListener(APPEARANCE_EVENT, listener);

    try {
      render(<ThemeToggle />);

      const toLightBtn = screen.getByRole("button", { name: "Switch to light mode" });
      fireEvent.click(toLightBtn);

      expect(mockSetTheme).toHaveBeenCalledWith("light");
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(document.documentElement.style.colorScheme).toBe("light");
      expect(loadAppearanceSettings().themeId).toBe("light");
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) || "{}").themeId).toBe("light");
      expect(events).toEqual(["light"]);

      const toDarkBtn = screen.getByRole("button", { name: "Switch to dark mode" });
      fireEvent.click(toDarkBtn);

      expect(mockSetTheme).toHaveBeenCalledWith("dark");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expect(loadAppearanceSettings().themeId).toBe("dark");
      expect(events).toEqual(["light", "dark"]);
    } finally {
      window.removeEventListener(APPEARANCE_EVENT, listener);
    }
  });

  it("syncs button state when APPEARANCE_EVENT is dispatched externally", () => {
    render(<ThemeToggle />);
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toBeTruthy();

    mockResolvedTheme = "light";
    act(() => {
      saveAppearanceSettings({
        themeId: "light",
        interfaceGrid: false,
        fontId: "inter",
        customThemes: [],
      });
    });

    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toBeTruthy();
  });
});
