import type {
  ProviderHubItem,
  ProviderHubResponse,
  RuntimeNote,
} from "./types";

export async function fetchProvidersHub(): Promise<ProviderHubResponse | null> {
  const res = await fetch("/api/providers", { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as ProviderHubResponse;
}

export async function postProviderAction<T>(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; data: T }> {
  const res = await fetch("/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as T;
  return { ok: res.ok, data };
}

export function getAgentUsageText(usedByAgentsCount: number): string {
  return usedByAgentsCount === 1
    ? "1 agent uses it"
    : `${usedByAgentsCount} agents use it`;
}

export function getRuntimeSubtitle(
  provider: ProviderHubItem,
  runtimeNote: RuntimeNote | null
): string {
  if (runtimeNote?.message) return runtimeNote.message;
  if (provider.agyInstalled) {
    return provider.installedVersion
      ? `${provider.installedVersion} · Google Antigravity CLI`
      : "Google Antigravity CLI";
  }
  if (provider.codexDesktopInstalled) {
    return provider.installedVersion
      ? `${provider.installedVersion} · Codex Desktop`
      : "Codex Desktop";
  }
  if (provider.availableLocally) {
    return provider.installedVersion
      ? `${provider.installedVersion} · installed locally`
      : "Installed on this computer";
  }
  if (provider.canInstallCli) {
    return `Not installed · ${provider.installCommand}`;
  }
  return "Cloud endpoint · no local runtime needed";
}

export function getSignInDescription(
  provider: ProviderHubItem,
  options: { isAgyConnecting: boolean; isCodexConnecting: boolean }
): string {
  if (options.isAgyConnecting) {
    return "Finish the sign-in if a browser page opens.";
  }
  if (options.isCodexConnecting) {
    return "Sign in inside Codex Desktop — Bitter AI will connect automatically.";
  }
  if (provider.connected && provider.agyInstalled) {
    return "Uses the shared Antigravity CLI login on this PC. Use an API key below for a separate Google account.";
  }
  if (provider.connected && provider.codexDesktopInstalled) {
    return "Uses your Codex Desktop sign-in on this PC. Use an API key below for a separate OpenAI key.";
  }
  if (provider.codexDesktopInstalled) {
    return "Sign in with Codex Desktop to use ChatGPT.";
  }
  if (provider.authKinds.includes("oauth") || provider.authKinds.includes("cli")) {
    return `Sign in with ${provider.signInVendor} to use ${provider.name}.`;
  }
  return `Connect your ${provider.signInVendor} account to use ${provider.name}.`;
}

export function getPrimaryConnectLabel(provider: ProviderHubItem): string {
  if (provider.connected) {
    return provider.codexDesktopInstalled ? "Open Codex Desktop" : "Reconnect";
  }
  if (provider.codexDesktopInstalled) {
    return "Sign in with Codex Desktop";
  }
  const needsInstall =
    (provider.id === "gemini" && !provider.agyInstalled) ||
    (provider.canInstallCli && !provider.availableLocally);
  return needsInstall ? "Install & Connect" : "Connect";
}

export function getSignInTitleText(provider: ProviderHubItem): string {
  if (provider.accountLabel) return provider.accountLabel;
  if (provider.hasLocalSession) return "Local session active";
  return provider.connected ? "Connected" : "Not connected";
}

export function partitionProviders(
  providers: ProviderHubItem[],
  query: string
): {
  connectedList: ProviderHubItem[];
  otherFeatured: ProviderHubItem[];
  otherMore: ProviderHubItem[];
} {
  const filtered = query
    ? providers.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.id.toLowerCase().includes(query) ||
          p.statusLabel.toLowerCase().includes(query)
      )
    : providers;

  return {
    connectedList: filtered.filter((p) => p.connected),
    otherFeatured: filtered.filter((p) => !p.connected && p.category === "featured"),
    otherMore: filtered.filter((p) => !p.connected && p.category === "more"),
  };
}
