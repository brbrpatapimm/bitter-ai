// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  APPEARANCE_STORAGE_KEY,
  loadAppearanceSettings,
  saveAppearanceSettings,
} from "@/lib/appearance-store";
import type { ProfileData } from "@/lib/types";

const mockSetTheme = vi.fn();
const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "dark", setTheme: mockSetTheme }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { signOut: vi.fn().mockResolvedValue({}) },
  }),
}));

vi.mock("@/components/app/providers-section", () => ({
  ProvidersSection: () => <div data-testid="providers-section-stub">Providers Stub</div>,
}));

vi.mock("@/components/app/gateways-section", () => ({
  GatewaysSection: () => <div data-testid="gateways-section-stub">Gateways Stub</div>,
}));

import { SettingsDialog } from "@/components/app/settings-dialog";

const BASE_PROFILE: ProfileData = {
  id: "user-1",
  name: "Test Dev",
  avatar_url: null,
  default_model: "smartest",
  theme: "dark",
};

function createFetchMock() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const okJson = (payload: unknown) =>
      ({
        ok: true,
        json: async () => payload,
      }) as Response;

    if (url.startsWith("/api/cli-tokens")) {
      return okJson({ tokens: [] });
    }
    if (url.startsWith("/api/monitor")) {
      return okJson({
        settings: {
          enabled: false,
          intervalSec: 10,
          captureScreenshots: true,
          includeInChat: true,
        },
        history: [],
        cdp: { connected: false, port: 9222, tabCount: 0 },
      });
    }
    if (url.startsWith("/api/memory")) {
      if (init?.method === "POST") {
        return okJson({ ok: true, habits: [], habitsMarkdown: "" });
      }
      return okJson({
        preferences: {
          defaultEffort: "high",
          autoMemoryEnabled: true,
          autoSubagentsEnabled: true,
        },
        globalMemory: "Existing note",
        habitsMarkdown: "- [global | trigger:after_build | safety:auto] Run smoke test",
        habits: [
          {
            id: "h-1",
            scope: "global",
            trigger: "after_build",
            action: "Run smoke test",
            safety: "auto",
            status: "confirmed",
          },
        ],
      });
    }
    if (url.startsWith("/api/gateway")) {
      return okJson({
        mode: "embedded",
        connected: true,
        readyModelsCount: 5,
        dashboardUrl: "http://127.0.0.1:8787",
        baseUrl: "http://127.0.0.1:8787/v1",
        hasCustomOverride: false,
        providers: [],
      });
    }
    if (url.startsWith("/api/search-keys")) {
      return okJson({ keys: [] });
    }
    return okJson({});
  });
}

describe("SettingsDialog characterization", () => {
  let fetchMock: ReturnType<typeof createFetchMock>;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "dark";
    mockSetTheme.mockReset();
    fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("persists theme & interface grid changes and syncs external APPEARANCE_EVENT", async () => {
    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        initialTab="appearance"
        profile={BASE_PROFILE}
        models={[]}
        onProfileChange={vi.fn()}
      />
    );

    expect(screen.getByText("Color scheme")).toBeTruthy();

    // Switch to Light theme preset
    fireEvent.click(screen.getByRole("button", { name: /^Light$/i }));
    expect(loadAppearanceSettings().themeId).toBe("light");
    expect(mockSetTheme).toHaveBeenCalledWith("light");
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) || "{}").themeId).toBe("light");

    // Toggle Interface Grid switch
    const gridSwitch = screen.getByRole("switch", { name: "Interface Grid" });
    expect(gridSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(gridSwitch);
    expect(gridSwitch.getAttribute("aria-checked")).toBe("true");
    expect(loadAppearanceSettings().interfaceGrid).toBe(true);

    // External APPEARANCE_EVENT updates settings dialog state without snapping back
    saveAppearanceSettings({
      themeId: "dark",
      interfaceGrid: false,
      fontId: "inter",
      customThemes: [],
    });

    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Interface Grid" }).getAttribute("aria-checked")
      ).toBe("false");
    });
  });

  it("navigates tabs, persists personalization traits, and renders Global Habits in Agent tab", async () => {
    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        initialTab="personalization"
        profile={BASE_PROFILE}
        models={[]}
        onProfileChange={vi.fn()}
      />
    );

    expect(screen.getByText("Communication style")).toBeTruthy();

    // Toggle a trait and verify POST /api/memory update_preferences is called
    const traitButton = screen.getByRole("button", { name: /Direct/i });
    fireEvent.click(traitButton);

    await waitFor(() => {
      const postCalls = fetchMock.mock.calls.filter(
        ([url, init]) => String(url) === "/api/memory" && init?.method === "POST"
      );
      expect(postCalls.length).toBeGreaterThan(0);
    });

    // Switch to Agent tab via left nav
    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(await screen.findByText("Global Habits (HABITS.md)")).toBeTruthy();
    expect(screen.getByText("Run smoke test")).toBeTruthy();

    // Search filters sidebar and auto-switches to matching tab
    const searchInput = screen.getByLabelText("Search settings");
    fireEvent.change(searchInput, { target: { value: "hotkey" } });
    expect(await screen.findByText("Click any shortcut to rebind")).toBeTruthy();
  });

  it("handles Monitor tab toggle and Tokens tab create flow", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const okJson = (payload: unknown) =>
        ({
          ok: true,
          json: async () => payload,
        }) as Response;

      if (url.startsWith("/api/cli-tokens")) {
        if (init?.method === "POST") {
          return okJson({
            plaintext: "bitter_cli_secret_123",
            token: {
              id: "tok-1",
              name: "CLI Laptop",
              token_prefix: "bitter_cli_...",
              created_at: "2026-01-01T00:00:00Z",
              last_used_at: null,
            },
          });
        }
        return okJson({ tokens: [] });
      }
      if (url.startsWith("/api/monitor")) {
        if (init?.method === "POST") {
          return okJson({
            settings: {
              enabled: true,
              intervalSec: 10,
              captureScreenshots: true,
              includeInChat: true,
            },
            history: [],
            cdp: { connected: false, port: 9222, tabCount: 0 },
          });
        }
        return okJson({
          settings: {
            enabled: false,
            intervalSec: 10,
            captureScreenshots: true,
            includeInChat: true,
          },
          history: [],
          cdp: { connected: false, port: 9222, tabCount: 0 },
        });
      }
      if (url.startsWith("/api/memory")) {
        return okJson({ preferences: { defaultEffort: "high", autoMemoryEnabled: true } });
      }
      if (url.startsWith("/api/gateway")) {
        return okJson({
          mode: "embedded",
          connected: true,
          readyModelsCount: 5,
          dashboardUrl: "http://127.0.0.1:8787",
          baseUrl: "http://127.0.0.1:8787/v1",
          hasCustomOverride: false,
          providers: [],
        });
      }
      return okJson({ keys: [] });
    });

    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        initialTab="monitor"
        profile={BASE_PROFILE}
        models={[]}
        onProfileChange={vi.fn()}
      />
    );

    const monitorSwitch = await screen.findByRole("switch", { name: "Background monitor" });
    expect(monitorSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(monitorSwitch);
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Background monitor" }).getAttribute("aria-checked")
      ).toBe("true");
    });

    // Switch to Tokens tab and create a token
    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    fireEvent.click(await screen.findByRole("button", { name: /Create/i }));
    expect(await screen.findByText("bitter_cli_secret_123")).toBeTruthy();
  });
});
