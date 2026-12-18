import "server-only";

import { resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import { detectAgyVersion, discoverAgyModels } from "./agy-models";
import { HUB_BY_ID } from "./catalog";
import { detectCliVersion, isBinaryOnSystem } from "./cli-env";
import { resolveCodexDesktopInfo } from "./codex-desktop";
import { clearCachedCliVersion } from "./runtime";
import { listProvidersHubStatus } from "./status";
import { readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload, StoredProviderEnvVar } from "./types";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function saveHubProviderEnvVar(
  input: { id: string; key: string; value: string },
  baseDataDir?: string
): ProvidersHubStatusPayload {
  if (!HUB_BY_ID.has(input.id)) throw new Error("Unknown provider");

  const cleanKey = input.key.trim();
  if (!ENV_KEY_PATTERN.test(cleanKey)) {
    throw new Error("Invalid variable name (use A-Z, 0-9, _)");
  }
  const store = readHubStore(baseDataDir);
  const list = [...(store.envVars[input.id] ?? [])];
  const idx = list.findIndex((item) => item.key === cleanKey);
  const record: StoredProviderEnvVar = {
    key: cleanKey,
    value: input.value.trim(),
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) list[idx] = record;
  else list.push(record);
  store.envVars[input.id] = list;
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export function deleteHubProviderEnvVar(
  input: { id: string; key: string },
  baseDataDir?: string
): ProvidersHubStatusPayload {
  if (!HUB_BY_ID.has(input.id)) throw new Error("Unknown provider");

  const store = readHubStore(baseDataDir);
  const list = (store.envVars[input.id] ?? []).filter(
    (item) => item.key !== input.key.trim()
  );
  if (list.length > 0) store.envVars[input.id] = list;
  else delete store.envVars[input.id];
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

async function fetchLatestNpmVersion(npmPackage?: string): Promise<string | null> {
  if (!npmPackage) return null;
  try {
    const res = await fetch(
      `https://registry.npmjs.org/${encodeURIComponent(npmPackage)}/latest`,
      {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { version?: string };
    return json.version ? `v${json.version}` : null;
  } catch {
    return null;
  }
}

function formatUpdateStatusMessage(params: {
  cliInstalled: boolean;
  updateAvailable: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
}): string {
  const { cliInstalled, updateAvailable, installedVersion, latestVersion } = params;
  if (!cliInstalled) {
    return latestVersion ? `Not installed · latest ${latestVersion}` : "CLI not installed on this PC";
  }
  if (updateAvailable) return `Update available: ${installedVersion} → ${latestVersion}`;
  if (installedVersion) return `${installedVersion} · up to date`;
  if (latestVersion) return `Installed · latest ${latestVersion}`;
  return "Up to date";
}

export async function checkHubProviderUpdates(
  providerId: string,
  baseDataDir?: string
): Promise<{
  ok: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  message: string;
  hub: ProvidersHubStatusPayload;
}> {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) throw new Error("Unknown provider");

  if (providerId === "gemini" && resolveAgyBinaryPath()) {
    clearCachedCliVersion("gemini");
    const installedVersion = await detectAgyVersion();
    await discoverAgyModels(true);
    return {
      ok: true,
      installedVersion,
      latestVersion: installedVersion,
      updateAvailable: false,
      message: installedVersion
        ? `${installedVersion} · Google Antigravity CLI`
        : "Google Antigravity CLI ready",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }

  if (providerId === "chatgpt" && resolveCodexDesktopInfo(true).installed) {
    clearCachedCliVersion("chatgpt");
    const installedVersion = await detectCliVersion(entry);
    return {
      ok: true,
      installedVersion,
      latestVersion: installedVersion,
      updateAvailable: false,
      message: installedVersion ? `${installedVersion} · Codex Desktop` : "Codex Desktop installed",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }

  const cliInstalled = Boolean(
    entry.cliBinaries && isBinaryOnSystem(entry.cliBinaries, entry.windowsAppPaths)
  );
  const installedVersion = cliInstalled ? await detectCliVersion(entry) : null;
  const latestVersion = await fetchLatestNpmVersion(entry.npmPackage);
  const updateAvailable = Boolean(
    installedVersion && latestVersion && installedVersion !== latestVersion
  );

  return {
    ok: true,
    installedVersion,
    latestVersion,
    updateAvailable,
    message: formatUpdateStatusMessage({
      cliInstalled,
      updateAvailable,
      installedVersion,
      latestVersion,
    }),
    hub: listProvidersHubStatus(baseDataDir),
  };
}
