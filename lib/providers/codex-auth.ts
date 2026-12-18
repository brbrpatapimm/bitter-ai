import "server-only";

import { saveCustomCloudProviderConfig } from "@/lib/cloud-providers";
import { HUB_BY_ID } from "./catalog";
import { launchHubProviderCliLogin } from "./cli-install";
import {
  launchCodexDesktopApp,
  readCodexDesktopAuthInfo,
  resolveCodexDesktopInfo,
} from "./codex-desktop";
import { listProvidersHubStatus } from "./status";
import { readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

export const CODEX_DESKTOP_SESSION_TOKEN = "codex-desktop-session";
export const CODEX_CLI_SESSION_TOKEN = "codex-cli-session";

export function isCodexLocalSessionToken(token?: string): boolean {
  return token === CODEX_DESKTOP_SESSION_TOKEN || token === CODEX_CLI_SESSION_TOKEN;
}

export function bindCodexDesktopSessionToHub(
  baseDataDir?: string,
  codexHomeOverride?: string
): {
  ok: boolean;
  accountLabel?: string;
  hub: ProvidersHubStatusPayload;
} {
  const auth = readCodexDesktopAuthInfo(codexHomeOverride);
  if (!auth.signedIn) {
    return { ok: false, hub: listProvidersHubStatus(baseDataDir) };
  }

  const store = readHubStore(baseDataDir);
  if (auth.apiKey) {
    const meta = HUB_BY_ID.get("chatgpt")!;
    saveCustomCloudProviderConfig(
      {
        id: "custom-hub-chatgpt",
        name: "ChatGPT",
        protocol: "openai",
        baseUrl: meta.baseUrl!,
        apiKey: auth.apiKey,
        enabled: true,
        manualModels: [...meta.curatedModels],
        includeInAutoPool: false,
      },
      baseDataDir
    );
  } else {
    store.oauthTokens.chatgpt = {
      accessToken: CODEX_DESKTOP_SESSION_TOKEN,
      accountLabel: auth.accountLabel || "Codex Desktop",
      updatedAt: new Date().toISOString(),
    };
  }

  delete store.disconnectedLocalSessions.chatgpt;
  delete store.disabledProviders.chatgpt;
  writeHubStore(store, baseDataDir);

  return {
    ok: true,
    accountLabel: auth.accountLabel || "Codex Desktop",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

export function startCodexDesktopLoginFlow(
  options?: { forceRelogin?: boolean; baseDataDir?: string; codexHomeOverride?: string }
): {
  ok: boolean;
  status: "connected" | "waiting" | "error";
  launchedDesktop?: boolean;
  accountLabel?: string;
  prevMtimeMs?: number;
  message: string;
  hub: ProvidersHubStatusPayload;
} {
  const forceRelogin = Boolean(options?.forceRelogin);
  const auth = readCodexDesktopAuthInfo(options?.codexHomeOverride);

  // Instant 1-click bind when Codex Desktop is already signed in and user isn't switching accounts
  if (!forceRelogin && auth.signedIn) {
    const bound = bindCodexDesktopSessionToHub(options?.baseDataDir, options?.codexHomeOverride);
    return {
      ok: bound.ok,
      status: bound.ok ? "connected" : "error",
      accountLabel: bound.accountLabel,
      message: bound.ok
        ? `Connected via Codex Desktop (${bound.accountLabel || "ChatGPT"})`
        : "Could not read Codex Desktop sign-in.",
      hub: bound.hub,
    };
  }

  const desktopLaunch = launchCodexDesktopApp();
  if (desktopLaunch.ok) {
    return {
      ok: true,
      status: "waiting",
      launchedDesktop: true,
      prevMtimeMs: auth.mtimeMs,
      message: forceRelogin
        ? "Opened Codex Desktop — switch or sign in to your account there, then Bitter AI will sync automatically."
        : desktopLaunch.message,
      hub: listProvidersHubStatus(options?.baseDataDir),
    };
  }

  // Fallback when Codex Desktop MSIX is not installed: launch CLI login if available
  const info = resolveCodexDesktopInfo();
  if (info.codexCliPath) {
    const cliRes = launchHubProviderCliLogin("chatgpt");
    return {
      ok: cliRes.ok,
      status: cliRes.ok ? "waiting" : "error",
      launchedDesktop: false,
      prevMtimeMs: auth.mtimeMs,
      message: cliRes.message,
      hub: listProvidersHubStatus(options?.baseDataDir),
    };
  }

  return {
    ok: false,
    status: "error",
    launchedDesktop: false,
    message:
      "Codex Desktop is not installed on this PC. Install Codex Desktop from Microsoft Store or add an OpenAI API key below.",
    hub: listProvidersHubStatus(options?.baseDataDir),
  };
}

export function pollCodexDesktopLoginFlow(
  options?: { prevMtimeMs?: number; baseDataDir?: string; codexHomeOverride?: string }
): {
  status: "connected" | "waiting";
  accountLabel?: string;
  hub?: ProvidersHubStatusPayload;
} {
  const auth = readCodexDesktopAuthInfo(options?.codexHomeOverride);
  if (!auth.signedIn) {
    return { status: "waiting" };
  }
  if (
    typeof options?.prevMtimeMs === "number" &&
    typeof auth.mtimeMs === "number" &&
    auth.mtimeMs <= options.prevMtimeMs
  ) {
    return { status: "waiting" };
  }

  const bound = bindCodexDesktopSessionToHub(options?.baseDataDir, options?.codexHomeOverride);
  if (!bound.ok) return { status: "waiting" };
  return {
    status: "connected",
    accountLabel: bound.accountLabel,
    hub: bound.hub,
  };
}
