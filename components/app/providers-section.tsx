"use client";

import * as React from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProviderLogo } from "@/components/ui/provider-logos";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface ProviderPublicEnvVar {
  key: string;
  maskedValue: string;
  updatedAt: string;
}

export interface ProviderHubModelItem {
  id: string;
  label: string;
  visible: boolean;
}

export interface ProviderHubItem {
  id: string;
  name: string;
  signInVendor: string;
  category: "featured" | "more";
  authKinds: Array<"oauth" | "cli" | "api">;
  oauthKind?: "google" | "openrouter" | "github";
  hasOAuthAppConfig?: boolean;
  oauthClientIdPreview?: string;
  oauthProjectId?: string;
  protocol: "openai" | "anthropic";
  baseUrl: string;
  docsUrl: string;
  accentColor: string;
  monogram: string;
  connected: boolean;
  enabled: boolean;
  availableLocally: boolean;
  hasLocalSession: boolean;
  agyInstalled?: boolean;
  agyLoginActive?: boolean;
  codexDesktopInstalled?: boolean;
  installedVersion: string | null;
  npmPackage?: string;
  statusLabel: string;
  keyPreview: string;
  accountLabel?: string;
  modelsCount: number;
  models?: ProviderHubModelItem[];
  usedByAgentsCount: number;
  canInstallCli: boolean;
  canLaunchCliLogin: boolean;
  canImportLocalAuth: boolean;
  installCommand?: string;
  loginCommand?: string;
  envVars: ProviderPublicEnvVar[];
  isDefault: boolean;
}

interface ProvidersSectionProps {
  onOpenCustomProvider: () => void;
  onModelsUpdated?: () => void;
}

function ProviderToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-150",
          checked
            ? "border-action-accent bg-action-accent"
            : "border-input bg-secondary hover:border-control-border-hover"
        )}
      >
        <span
          className={cn(
            "inline-block size-4.5 rounded-full bg-white shadow-sm transition-transform duration-150",
            checked ? "translate-x-5.5" : "translate-x-0.5"
          )}
        />
      </span>
    </button>
  );
}

export function ProvidersSection({
  onOpenCustomProvider,
  onModelsUpdated,
}: ProvidersSectionProps) {
  const [loading, setLoading] = React.useState(true);
  const [defaultProviderId, setDefaultProviderId] = React.useState("gemini");
  const [providers, setProviders] = React.useState<ProviderHubItem[]>([]);
  const [search, setSearch] = React.useState("");
  const [showMoreProviders, setShowMoreProviders] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  // Detail interactive state
  const [showKeyForm, setShowKeyForm] = React.useState(false);
  const [apiKeyDraft, setApiKeyDraft] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [baseUrlDraft, setBaseUrlDraft] = React.useState("");
  const [showAdvancedEndpoint, setShowAdvancedEndpoint] = React.useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = React.useState(false);
  const [showEnvForm, setShowEnvForm] = React.useState(false);
  const [envKeyDraft, setEnvKeyDraft] = React.useState("");
  const [envValueDraft, setEnvValueDraft] = React.useState("");
  const [runtimeNote, setRuntimeNote] = React.useState<{
    message: string;
    updateAvailable?: boolean;
    latestVersion?: string | null;
  } | null>(null);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [inlineStatus, setInlineStatus] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // GitHub Copilot OAuth Device Flow state
  const [oauthFlow, setOauthFlow] = React.useState<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    interval: number;
  } | null>(null);

  // Auto-poll state while user completes CLI/browser sign-in (Gemini, Codex, Claude, OpenCode, Cline)
  const [waitingForCliLogin, setWaitingForCliLogin] = React.useState<string | null>(null);

  // Browser OAuth 2.0 / PKCE state (Google Gemini + OpenRouter)
  const [waitingForBrowserOAuth, setWaitingForBrowserOAuth] = React.useState<{
    id: string;
    authUrl: string;
    prevConnected: boolean;
    prevLabel: string;
  } | null>(null);
  const [showGoogleOAuthSetup, setShowGoogleOAuthSetup] = React.useState(false);
  const [googleRedirectUri, setGoogleRedirectUri] = React.useState("");
  const [googleClientIdDraft, setGoogleClientIdDraft] = React.useState("");
  const [googleClientSecretDraft, setGoogleClientSecretDraft] = React.useState("");
  const [googleProjectIdDraft, setGoogleProjectIdDraft] = React.useState("");

  // Google Antigravity CLI (agy acp --login) interactive state
  const [agyConnecting, setAgyConnecting] = React.useState(false);
  // Codex Desktop sign-in interactive state
  const [codexDesktopWaiting, setCodexDesktopWaiting] = React.useState<{
    prevMtimeMs?: number;
  } | null>(null);
  const [confirmDisconnectProvider, setConfirmDisconnectProvider] =
    React.useState<ProviderHubItem | null>(null);
  const [confirmAgySwitch, setConfirmAgySwitch] = React.useState(false);

  const overflowRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!showOverflowMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setShowOverflowMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowOverflowMenu(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [showOverflowMenu]);

  const loadHub = React.useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetch("/api/providers", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        defaultProviderId: string;
        providers: ProviderHubItem[];
      };
      setDefaultProviderId(data.defaultProviderId || "gemini");
      setProviders(Array.isArray(data.providers) ? data.providers : []);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadHub();
  }, [loadHub]);

  // Poll GitHub Copilot OAuth Device Flow cleanly while open
  React.useEffect(() => {
    if (!oauthFlow) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delayMs = Math.max(4000, oauthFlow.interval * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "poll_copilot_oauth",
            deviceCode: oauthFlow.deviceCode,
          }),
        });
        const data = (await res.json()) as {
          status?: "pending" | "slow_down" | "connected" | "error";
          message?: string;
          hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
        };
        if (cancelled) return;
        if (data.status === "connected") {
          setOauthFlow(null);
          if (data.hub) {
            setDefaultProviderId(data.hub.defaultProviderId);
            setProviders(data.hub.providers);
          }
          setInlineStatus({ ok: true, message: data.message || "Connected" });
          onModelsUpdated?.();
          toast.success(data.message || "GitHub Copilot connected");
          return;
        }
        if (data.status === "error") {
          setOauthFlow(null);
          setInlineStatus({ ok: false, message: data.message || "Login failed" });
          return;
        }
        if (data.status === "slow_down") {
          delayMs += 5000;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled) {
        timer = setTimeout(() => void poll(), delayMs);
      }
    };

    timer = setTimeout(() => void poll(), delayMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [oauthFlow, onModelsUpdated]);

  // Auto-detect when user finishes signing in via CLI / browser OAuth
  React.useEffect(() => {
    if (!waitingForCliLogin) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 60; // 3 minutes at 3s interval

    const checkSession = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await fetch("/api/providers", { cache: "no-store" });
        if (res.ok && !cancelled) {
          const data = (await res.json()) as {
            defaultProviderId: string;
            providers: ProviderHubItem[];
          };
          const found = data.providers.find((p) => p.id === waitingForCliLogin);
          if (found?.hasLocalSession || found?.canImportLocalAuth) {
            // Auto-import detected local session
            const impRes = await fetch("/api/providers", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "import_local_auth",
                id: waitingForCliLogin,
              }),
            });
            const impData = (await impRes.json()) as {
              ok?: boolean;
              message?: string;
              hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
            };
            if (!cancelled) {
              if (impData.hub) {
                setDefaultProviderId(impData.hub.defaultProviderId);
                setProviders(impData.hub.providers);
              } else {
                setDefaultProviderId(data.defaultProviderId);
                setProviders(data.providers);
              }
              setWaitingForCliLogin(null);
              setInlineStatus({
                ok: true,
                message: impData.message || `${found.name} connected`,
              });
              onModelsUpdated?.();
              toast.success(`${found.name} connected`);
            }
            return;
          }
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void checkSession(), 3000);
      } else if (!cancelled) {
        setWaitingForCliLogin(null);
      }
    };

    let timer: ReturnType<typeof setTimeout> | null = setTimeout(
      () => void checkSession(),
      3000
    );
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [waitingForCliLogin, onModelsUpdated]);

  // Auto-detect completion of Browser OAuth 2.0 / PKCE (Google Gemini & OpenRouter)
  React.useEffect(() => {
    if (!waitingForBrowserOAuth) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 90; // 3 minutes at 2s interval
    const { id: targetId, prevConnected, prevLabel } = waitingForBrowserOAuth;

    const pollBrowserOAuth = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await fetch("/api/providers", { cache: "no-store" });
        if (res.ok && !cancelled) {
          const data = (await res.json()) as {
            defaultProviderId: string;
            providers: ProviderHubItem[];
          };
          const found = data.providers.find((p) => p.id === targetId);
          if (
            found &&
            found.connected &&
            (!prevConnected ||
              found.statusLabel !== prevLabel ||
              (attempts >= 3 && found.modelsCount > 0 && Boolean(found.accountLabel)))
          ) {
            setDefaultProviderId(data.defaultProviderId);
            setProviders(data.providers);
            setWaitingForBrowserOAuth(null);
            setShowGoogleOAuthSetup(false);
            setInlineStatus({
              ok: true,
              message: `${found.name} connected · ${found.modelsCount} models ready`,
            });
            onModelsUpdated?.();
            toast.success(`${found.name} connected`);
            return;
          }
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void pollBrowserOAuth(), 2000);
      } else if (!cancelled) {
        setWaitingForBrowserOAuth(null);
      }
    };

    let timer: ReturnType<typeof setTimeout> | null = setTimeout(
      () => void pollBrowserOAuth(),
      2000
    );
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [waitingForBrowserOAuth, onModelsUpdated]);

  // Poll official Google Antigravity CLI (agy acp --login) flow cleanly
  React.useEffect(() => {
    if (!agyConnecting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pollAgy = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "poll_agy_login" }),
        });
        const data = (await res.json()) as {
          active?: boolean;
          status?: "idle" | "connecting" | "connected" | "error";
          error?: string;
          hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
        };
        if (cancelled) return;
        if (data.status === "connected") {
          setAgyConnecting(false);
          if (data.hub) {
            setDefaultProviderId(data.hub.defaultProviderId);
            setProviders(data.hub.providers);
          } else {
            await loadHub(true);
          }
          setInlineStatus({ ok: true, message: "Signed in with Google Antigravity" });
          onModelsUpdated?.();
          toast.success("Gemini connected");
          return;
        }
        if (data.status === "error") {
          setAgyConnecting(false);
          setInlineStatus({
            ok: false,
            message: data.error || "Google Antigravity sign-in failed",
          });
          return;
        }
        if (data.status === "idle") {
          setAgyConnecting(false);
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled) {
        timer = setTimeout(() => void pollAgy(), 1500);
      }
    };

    timer = setTimeout(() => void pollAgy(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [agyConnecting, loadHub, onModelsUpdated]);

  // Poll Codex Desktop sign-in (~/.codex/auth.json) cleanly while waiting
  React.useEffect(() => {
    if (!codexDesktopWaiting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const maxAttempts = 120; // 3 minutes at 1.5s interval

    const pollCodex = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "poll_codex_desktop_login",
            ...(typeof codexDesktopWaiting.prevMtimeMs === "number"
              ? { prevMtimeMs: codexDesktopWaiting.prevMtimeMs }
              : {}),
          }),
        });
        const data = (await res.json()) as {
          status?: "connected" | "waiting";
          accountLabel?: string;
          hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
        };
        if (cancelled) return;
        if (data.status === "connected") {
          setCodexDesktopWaiting(null);
          if (data.hub) {
            setDefaultProviderId(data.hub.defaultProviderId);
            setProviders(data.hub.providers);
          } else {
            await loadHub(true);
          }
          setInlineStatus({
            ok: true,
            message: `Signed in via Codex Desktop (${data.accountLabel || "ChatGPT"})`,
          });
          onModelsUpdated?.();
          toast.success("ChatGPT connected via Codex Desktop");
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void pollCodex(), 1500);
      } else if (!cancelled) {
        setCodexDesktopWaiting(null);
      }
    };

    timer = setTimeout(() => void pollCodex(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [codexDesktopWaiting, loadHub, onModelsUpdated]);

  const openProviderDetail = (item: ProviderHubItem) => {
    setSelectedId(item.id);
    setShowKeyForm(false);
    setApiKeyDraft("");
    setShowKey(false);
    setBaseUrlDraft(item.baseUrl || "");
    setShowAdvancedEndpoint(false);
    setShowOverflowMenu(false);
    setShowEnvForm(false);
    setEnvKeyDraft("");
    setEnvValueDraft("");
    setRuntimeNote(null);
    setInlineStatus(null);
    setOauthFlow(null);
    setWaitingForCliLogin(null);
    setWaitingForBrowserOAuth(null);
    setShowGoogleOAuthSetup(false);
    setGoogleProjectIdDraft(item.oauthProjectId || "");
    setAgyConnecting(Boolean(item.id === "gemini" && item.agyLoginActive));
    setCodexDesktopWaiting(null);
    setConfirmDisconnectProvider(null);
  };

  const selectedProvider = React.useMemo(
    () => (selectedId ? providers.find((p) => p.id === selectedId) ?? null : null),
    [providers, selectedId]
  );

  const handleSetDefault = async (id: string) => {
    setDefaultProviderId(id);
    const res = await fetch("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "set_default", id }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        defaultProviderId: string;
        providers: ProviderHubItem[];
      };
      setDefaultProviderId(data.defaultProviderId);
      setProviders(data.providers);
      toast.success("Default provider updated");
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    setBusyAction("toggle");
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_enabled", id, enabled }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          defaultProviderId: string;
          providers: ProviderHubItem[];
        };
        setDefaultProviderId(data.defaultProviderId);
        setProviders(data.providers);
        onModelsUpdated?.();
        toast.success(enabled ? "Provider enabled" : "Provider disabled");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectApiKey = async () => {
    if (!selectedProvider || !apiKeyDraft.trim()) return;
    setBusyAction("api");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "connect_api_key",
          id: selectedProvider.id,
          apiKey: apiKeyDraft.trim(),
          ...(baseUrlDraft.trim() ? { baseUrl: baseUrlDraft.trim() } : {}),
          protocol: selectedProvider.protocol,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (!res.ok || !data.ok) {
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Connection failed",
        });
        return;
      }
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      setApiKeyDraft("");
      setShowKeyForm(false);
      setInlineStatus({ ok: true, message: data.message || "Connected" });
      onModelsUpdated?.();
      toast.success(`${selectedProvider.name} connected`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartCopilotOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_copilot_oauth" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        deviceCode?: string;
        userCode?: string;
        verificationUri?: string;
        interval?: number;
        error?: string;
      };
      if (!data.ok || !data.deviceCode || !data.userCode || !data.verificationUri) {
        setInlineStatus({
          ok: false,
          message: data.error || "Failed to start GitHub login",
        });
        return;
      }
      setOauthFlow({
        deviceCode: data.deviceCode,
        userCode: data.userCode,
        verificationUri: data.verificationUri,
        interval: data.interval ?? 5,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallCli = async (id: string, providerName?: string): Promise<boolean> => {
    setBusyAction("install");
    setInlineStatus({
      ok: true,
      message: `Installing ${providerName || id} CLI... this may take up to a minute.`,
    });
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "install_cli", id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      const msg = data.message || data.error || (data.ok ? "Installed" : "Install failed");
      setInlineStatus({ ok: Boolean(data.ok), message: msg });
      if (data.ok) {
        setRuntimeNote({ message: msg, updateAvailable: false });
        toast.success(msg);
        onModelsUpdated?.();
        return true;
      }
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunchCliLogin = async (id: string) => {
    setBusyAction("cli_login");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "launch_cli_login", id }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (data.ok) {
        setWaitingForCliLogin(id);
        setInlineStatus({
          ok: true,
          message: `${data.message || "Sign-in window opened"}. Complete sign-in to connect automatically.`,
        });
        toast.success(data.message || "Sign-in window opened");
      } else {
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Failed to open login",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartGoogleOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_google_oauth" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        authUrl?: string;
        needsConfig?: boolean;
        redirectUri?: string;
        error?: string;
      };
      if (data.redirectUri) {
        setGoogleRedirectUri(data.redirectUri);
      }
      if (data.needsConfig) {
        setShowGoogleOAuthSetup(true);
        return;
      }
      if (!data.ok || !data.authUrl) {
        setInlineStatus({
          ok: false,
          message: data.error || "Could not start Google sign-in",
        });
        return;
      }
      const snap = providers.find((p) => p.id === "gemini");
      setShowGoogleOAuthSetup(false);
      setWaitingForBrowserOAuth({
        id: "gemini",
        authUrl: data.authUrl,
        prevConnected: Boolean(snap?.connected),
        prevLabel: snap?.statusLabel || "",
      });
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveGoogleOAuthAndConnect = async () => {
    if (!googleClientIdDraft.trim()) {
      setInlineStatus({ ok: false, message: "Enter your Google OAuth Client ID" });
      return;
    }
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const saveRes = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_google_oauth_app",
          clientId: googleClientIdDraft.trim(),
          clientSecret: googleClientSecretDraft.trim() || undefined,
          projectId: googleProjectIdDraft.trim() || undefined,
        }),
      });
      const saveData = (await saveRes.json()) as {
        ok?: boolean;
        error?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (!saveRes.ok || !saveData.ok) {
        setInlineStatus({
          ok: false,
          message: saveData.error || "Failed to save Google OAuth config",
        });
        return;
      }
      if (saveData.hub) {
        setDefaultProviderId(saveData.hub.defaultProviderId);
        setProviders(saveData.hub.providers);
      }
      setGoogleClientSecretDraft("");
    } finally {
      setBusyAction(null);
    }
    await handleStartGoogleOAuth();
  };

  const handleStartOpenRouterOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_openrouter_oauth" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        authUrl?: string;
        error?: string;
      };
      if (!data.ok || !data.authUrl) {
        setInlineStatus({
          ok: false,
          message: data.error || "Could not start OpenRouter sign-in",
        });
        return;
      }
      const snap = providers.find((p) => p.id === "openrouter");
      setWaitingForBrowserOAuth({
        id: "openrouter",
        authUrl: data.authUrl,
        prevConnected: Boolean(snap?.connected),
        prevLabel: snap?.statusLabel || "",
      });
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartAgyLogin = async (forceRelogin = false) => {
    setBusyAction("oauth");
    setInlineStatus(null);
    setShowOverflowMenu(false);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_agy_login", forceRelogin }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: "connecting" | "connected" | "error";
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setAgyConnecting(false);
        setInlineStatus({
          ok: false,
          message: data.error || "Could not start Google Antigravity sign-in",
        });
        return;
      }
      setAgyConnecting(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelAgyLogin = async () => {
    setBusyAction("cancel_agy");
    try {
      await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel_agy_login" }),
      });
      setAgyConnecting(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartCodexDesktopLogin = async (forceRelogin = false) => {
    setBusyAction("oauth");
    setInlineStatus(null);
    setShowOverflowMenu(false);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_codex_desktop_login", forceRelogin }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: "connected" | "waiting" | "error";
        accountLabel?: string;
        prevMtimeMs?: number;
        message?: string;
        error?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      if (!res.ok || !data.ok || data.status === "error") {
        setCodexDesktopWaiting(null);
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Could not connect to Codex Desktop",
        });
        return;
      }
      if (data.status === "connected") {
        setCodexDesktopWaiting(null);
        setInlineStatus({
          ok: true,
          message: data.message || `Connected via Codex Desktop`,
        });
        onModelsUpdated?.();
        toast.success("ChatGPT connected via Codex Desktop");
        return;
      }
      setCodexDesktopWaiting({ prevMtimeMs: data.prevMtimeMs });
      setInlineStatus({
        ok: true,
        message:
          data.message ||
          "Opened Codex Desktop — sign in there and Bitter AI will connect automatically.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenCodexDesktop = async () => {
    setShowOverflowMenu(false);
    const res = await fetch("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open_codex_desktop" }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (data.ok) {
      toast.success("Opened Codex Desktop");
    } else {
      setInlineStatus({ ok: false, message: data.message || "Codex Desktop not found" });
    }
  };

  const handleToggleModelVisibility = async (
    id: string,
    modelId: string,
    visible: boolean
  ) => {
    setBusyAction(`model_${modelId}`);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_model_visibility",
          id,
          modelId,
          visible,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          defaultProviderId: string;
          providers: ProviderHubItem[];
        };
        setDefaultProviderId(data.defaultProviderId);
        setProviders(data.providers);
        onModelsUpdated?.();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrimaryConnect = async (provider: ProviderHubItem) => {
    if (provider.id === "chatgpt") {
      await handleStartCodexDesktopLogin(Boolean(provider.connected));
      return;
    }
    if (provider.id === "gemini") {
      if (provider.agyInstalled) {
        if (provider.connected) {
          // Switching accounts modifies the shared Windows Antigravity CLI login — confirm first!
          setConfirmAgySwitch(true);
          return;
        }
        // Connect safely using the active Antigravity session without signing out the main Antigravity app
        await handleStartAgyLogin(false);
        return;
      }
      // Fresh PC without Antigravity CLI yet: install agy.exe cleanly first, then launch Google sign-in
      const installed = await handleInstallCli("gemini", "Antigravity");
      if (installed) {
        await handleStartAgyLogin(false);
      }
      return;
    }
    if (provider.oauthKind === "google") {
      await handleStartGoogleOAuth();
      return;
    }
    if (provider.oauthKind === "openrouter") {
      await handleStartOpenRouterOAuth();
      return;
    }
    if (provider.oauthKind === "github" || provider.authKinds.includes("oauth")) {
      await handleStartCopilotOAuth();
      return;
    }
    if (!provider.connected && provider.canImportLocalAuth) {
      await handleImportLocalAuth(provider.id);
      return;
    }
    if (provider.canLaunchCliLogin) {
      await handleLaunchCliLogin(provider.id);
      return;
    }
    if (provider.canImportLocalAuth) {
      await handleImportLocalAuth(provider.id);
      return;
    }
    if (provider.canInstallCli && !provider.availableLocally) {
      const installed = await handleInstallCli(provider.id, provider.name);
      if (installed && provider.loginCommand) {
        await handleLaunchCliLogin(provider.id);
      }
      return;
    }
    if (provider.authKinds.includes("api")) {
      setShowKeyForm(true);
      return;
    }
    window.open(provider.docsUrl, "_blank", "noopener,noreferrer");
  };

  const handleImportLocalAuth = async (id: string) => {
    setBusyAction("import");
    setInlineStatus(null);
    setShowOverflowMenu(false);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import_local_auth", id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      setInlineStatus({
        ok: Boolean(data.ok),
        message: data.message || (data.ok ? "Imported" : "No credentials found"),
      });
      if (data.ok) {
        if (id === "chatgpt") setCodexDesktopWaiting(null);
        onModelsUpdated?.();
        toast.success(data.message || "Credentials imported");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckUpdates = async (id: string) => {
    setBusyAction("updates");
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check_updates", id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        updateAvailable?: boolean;
        latestVersion?: string | null;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      setRuntimeNote({
        message: data.message || "Checked",
        updateAvailable: Boolean(data.updateAvailable),
        latestVersion: data.latestVersion,
      });
      if (data.message) toast.success(data.message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveEnvVar = async () => {
    if (!selectedProvider || !envKeyDraft.trim()) return;
    setBusyAction("env_save");
    setInlineStatus(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_env_var",
          id: selectedProvider.id,
          key: envKeyDraft.trim(),
          value: envValueDraft.trim(),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (!res.ok || !data.ok) {
        setInlineStatus({
          ok: false,
          message: data.error || "Invalid variable name",
        });
        return;
      }
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      setEnvKeyDraft("");
      setEnvValueDraft("");
      setShowEnvForm(false);
      toast.success("Variable saved");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteEnvVar = async (id: string, key: string) => {
    setBusyAction(`env_del_${key}`);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_env_var", id, key }),
      });
      const data = (await res.json()) as {
        hub?: { defaultProviderId: string; providers: ProviderHubItem[] };
      };
      if (data.hub) {
        setDefaultProviderId(data.hub.defaultProviderId);
        setProviders(data.hub.providers);
      }
      toast.success(`Removed ${key}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyAction("disconnect");
    setShowOverflowMenu(false);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disconnect", id }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          defaultProviderId: string;
          providers: ProviderHubItem[];
        };
        setDefaultProviderId(data.defaultProviderId);
        setProviders(data.providers);
        if (id === "gemini") setAgyConnecting(false);
        setInlineStatus({ ok: true, message: "Disconnected" });
        onModelsUpdated?.();
        toast.success("Provider disconnected");
      }
    } finally {
      setConfirmDisconnectProvider(null);
      setBusyAction(null);
    }
  };

  const query = search.trim().toLowerCase();
  const filteredProviders = React.useMemo(() => {
    if (!query) return providers;
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        p.id.toLowerCase().includes(query) ||
        p.statusLabel.toLowerCase().includes(query)
    );
  }, [providers, query]);

  const connectedList = React.useMemo(
    () => filteredProviders.filter((p) => p.connected),
    [filteredProviders]
  );

  const otherFeatured = React.useMemo(
    () =>
      filteredProviders.filter(
        (p) => !p.connected && p.category === "featured"
      ),
    [filteredProviders]
  );

  const otherMore = React.useMemo(
    () =>
      filteredProviders.filter(
        (p) => !p.connected && p.category === "more"
      ),
    [filteredProviders]
  );

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span>Checking providers...</span>
      </div>
    );
  }

  // OpenBot-style Provider Detail Screen
  if (selectedProvider) {
    const isConnected = selectedProvider.connected;
    const isSignInBusy =
      busyAction === "oauth" ||
      busyAction === "cli_login" ||
      busyAction === "install" ||
      busyAction === "import";
    const agentUsageText =
      selectedProvider.usedByAgentsCount === 1
        ? "1 agent uses it"
        : `${selectedProvider.usedByAgentsCount} agents use it`;

    const runtimeSubtitle = runtimeNote?.message
      ? runtimeNote.message
      : selectedProvider.agyInstalled
        ? selectedProvider.installedVersion
          ? `${selectedProvider.installedVersion} · Google Antigravity CLI`
          : "Google Antigravity CLI"
        : selectedProvider.codexDesktopInstalled
          ? selectedProvider.installedVersion
            ? `${selectedProvider.installedVersion} · Codex Desktop`
            : "Codex Desktop"
          : selectedProvider.availableLocally
            ? selectedProvider.installedVersion
              ? `${selectedProvider.installedVersion} · installed locally`
              : "Installed on this computer"
            : selectedProvider.canInstallCli
              ? `Not installed · ${selectedProvider.installCommand}`
              : "Cloud endpoint · no local runtime needed";

    const isAgyConnectingHere =
      selectedProvider.id === "gemini" && agyConnecting;
    const isCodexConnectingHere =
      selectedProvider.id === "chatgpt" && Boolean(codexDesktopWaiting);
    const providerModels = selectedProvider.models ?? [];
    const visibleModelCount = providerModels.filter((m) => m.visible).length;

    return (
      <div className="space-y-6">
        {/* Top back bar */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setSelectedId(null);
              setOauthFlow(null);
              setWaitingForCliLogin(null);
              setWaitingForBrowserOAuth(null);
              setCodexDesktopWaiting(null);
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
            <span>Back to providers</span>
          </button>

          <a
            href={selectedProvider.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
          >
            <span>Docs</span>
            <ExternalLink className="size-3.5 text-muted-foreground" />
          </a>
        </div>

        {/* Provider Hero Header (matches OpenBot screenshot) */}
        <div className="flex items-center gap-3.5">
          <ProviderLogo id={selectedProvider.id} size="lg" framed />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-semibold tracking-[-0.015em] text-foreground">
                {selectedProvider.name}
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    isAgyConnectingHere || isCodexConnectingHere
                      ? "animate-pulse bg-action-accent"
                      : isConnected
                        ? "bg-positive"
                        : "bg-muted-foreground"
                  )}
                  aria-hidden="true"
                />
                <span>
                  {isAgyConnectingHere || isCodexConnectingHere
                    ? "Connecting"
                    : isConnected
                      ? "Connected"
                      : "Not connected"}
                </span>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {selectedProvider.isDefault
                ? `Default for new agents · ${agentUsageText}`
                : `Available for agents · ${agentUsageText}`}
            </p>
          </div>
        </div>

        {inlineStatus && (
          <div
            role="status"
            className={cn(
              "rounded-xl border px-4 py-3 text-xs",
              inlineStatus.ok
                ? "border-border bg-secondary text-foreground"
                : "border-destructive/50 bg-destructive-soft text-destructive-soft-foreground"
            )}
          >
            {inlineStatus.message}
          </div>
        )}

        {/* Section 1: Sign-in */}
        <section className="space-y-2.5">
          <CardSectionHeading>
            {isConnected && (selectedProvider.agyInstalled || selectedProvider.codexDesktopInstalled)
              ? "Accounts"
              : "Sign-in"}
          </CardSectionHeading>
          <Card>
            <CardRow className="flex-wrap sm:flex-nowrap">
              <div className="min-w-0 space-y-0.5">
                <CardTitle className="flex items-center gap-2">
                  {isAgyConnectingHere || isCodexConnectingHere ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-action-accent" />
                      <span>
                        {isCodexConnectingHere ? "Waiting for Codex Desktop" : "Connecting"}
                      </span>
                    </>
                  ) : selectedProvider.accountLabel ? (
                    <span>{selectedProvider.accountLabel}</span>
                  ) : selectedProvider.hasLocalSession ? (
                    <span>Local session active</span>
                  ) : isConnected ? (
                    <span>Connected</span>
                  ) : (
                    <span>Not connected</span>
                  )}
                </CardTitle>
                <CardDescription>
                  {isAgyConnectingHere
                    ? "Finish the sign-in if a browser page opens."
                    : isCodexConnectingHere
                      ? "Sign in inside Codex Desktop — Bitter AI will connect automatically."
                      : isConnected && selectedProvider.agyInstalled
                        ? "Uses the shared Antigravity CLI login on this PC. Use an API key below for a separate Google account."
                        : isConnected && selectedProvider.codexDesktopInstalled
                          ? "Uses your Codex Desktop sign-in on this PC. Use an API key below for a separate OpenAI key."
                          : selectedProvider.codexDesktopInstalled
                            ? "Sign in with Codex Desktop to use ChatGPT."
                            : selectedProvider.authKinds.includes("oauth") ||
                                selectedProvider.authKinds.includes("cli")
                              ? `Sign in with ${selectedProvider.signInVendor} to use ${selectedProvider.name}.`
                              : `Connect your ${selectedProvider.signInVendor} account to use ${selectedProvider.name}.`}
                </CardDescription>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {isAgyConnectingHere ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busyAction === "cancel_agy"}
                      onClick={() => void handleCancelAgyLogin()}
                      className="text-xs"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busyAction === "oauth"}
                      onClick={() => void handleStartAgyLogin(true)}
                      className="text-xs"
                    >
                      Restart
                    </Button>
                  </>
                ) : isCodexConnectingHere ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busyAction === "import"}
                      onClick={() => void handleImportLocalAuth("chatgpt")}
                      className="text-xs"
                    >
                      Check now
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void handleOpenCodexDesktop()}
                      className="text-xs"
                    >
                      Open Codex
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setCodexDesktopWaiting(null)}
                      className="text-xs"
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  !oauthFlow && (
                    <button
                      type="button"
                      disabled={isSignInBusy}
                      onClick={() => void handlePrimaryConnect(selectedProvider)}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-action-accent px-4 text-sm font-medium text-white transition-colors hover:bg-action-accent-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isSignInBusy && <Loader2 className="size-4 animate-spin" />}
                      <span>
                        {isConnected
                          ? selectedProvider.codexDesktopInstalled
                            ? "Open Codex Desktop"
                            : "Reconnect"
                          : selectedProvider.codexDesktopInstalled
                            ? "Sign in with Codex Desktop"
                            : (selectedProvider.id === "gemini" &&
                                  !selectedProvider.agyInstalled) ||
                                (selectedProvider.canInstallCli &&
                                  !selectedProvider.availableLocally)
                              ? "Install & Connect"
                              : "Connect"}
                      </span>
                    </button>
                  )
                )}

                {/* Overflow ••• menu */}
                {!isAgyConnectingHere && !isCodexConnectingHere && (
                  <div className="relative" ref={overflowRef}>
                    <button
                      type="button"
                      aria-label="More sign-in options"
                      aria-expanded={showOverflowMenu}
                      aria-haspopup="menu"
                      onClick={() => setShowOverflowMenu((v) => !v)}
                      className="inline-flex size-11 items-center justify-center rounded-lg border border-input bg-secondary/75 text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
                    >
                      <MoreHorizontal className="size-4" />
                    </button>

                    {showOverflowMenu && (
                      <div
                        role="menu"
                        className="absolute right-0 z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-input bg-popover p-1 shadow-[var(--elevation-floating)]"
                      >
                        {selectedProvider.id === "gemini" &&
                          selectedProvider.agyInstalled && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setShowOverflowMenu(false);
                                setConfirmAgySwitch(true);
                              }}
                              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                            >
                              <ExternalLink className="size-3.5 text-muted-foreground" />
                              <span>Switch Google account...</span>
                            </button>
                          )}
                        {selectedProvider.oauthKind === "google" && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setShowOverflowMenu(false);
                              setGoogleRedirectUri(
                                `${window.location.origin}/api/providers/oauth/google/callback`
                              );
                              setShowGoogleOAuthSetup((v) => !v);
                            }}
                            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                          >
                            <ExternalLink className="size-3.5 text-muted-foreground" />
                            <span>Google OAuth app</span>
                          </button>
                        )}
                        {selectedProvider.id === "chatgpt" &&
                          selectedProvider.codexDesktopInstalled && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => void handleOpenCodexDesktop()}
                              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                            >
                              <ExternalLink className="size-3.5 text-muted-foreground" />
                              <span>Open Codex Desktop</span>
                            </button>
                          )}
                        {!selectedProvider.agyInstalled &&
                          (selectedProvider.canImportLocalAuth ||
                            selectedProvider.authKinds.includes("cli")) && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => void handleImportLocalAuth(selectedProvider.id)}
                              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                            >
                              <Check className="size-3.5 text-muted-foreground" />
                              <span>Import local login</span>
                            </button>
                          )}
                        {!selectedProvider.agyInstalled && selectedProvider.canLaunchCliLogin && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setShowOverflowMenu(false);
                              void handleLaunchCliLogin(selectedProvider.id);
                            }}
                            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                          >
                            <Terminal className="size-3.5 text-muted-foreground" />
                            <span>Sign in via terminal</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setShowOverflowMenu(false);
                            void loadHub(true);
                          }}
                          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                        >
                          <RefreshCw className="size-3.5 text-muted-foreground" />
                          <span>Refresh status</span>
                        </button>
                        {isConnected && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busyAction === "disconnect"}
                            onClick={() => {
                              setShowOverflowMenu(false);
                              setConfirmDisconnectProvider(selectedProvider);
                            }}
                            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                          >
                            <Trash2 className="size-3.5" />
                            <span>Disconnect</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </CardRow>

            {/* Inline GitHub OAuth Device Flow */}
            {oauthFlow && (
              <div className="border-t border-border px-4 py-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <code className="rounded-lg border border-input bg-secondary px-3 py-1.5 font-mono text-sm font-semibold tracking-widest text-foreground">
                      {oauthFlow.userCode}
                    </code>
                    <CopyButton
                      value={oauthFlow.userCode}
                      variant="outline"
                      size="sm"
                      copyLabel="Copy code"
                      copiedLabel="Copied"
                      successTone="neutral"
                      className="min-h-11 px-3 text-xs"
                    >
                      Copy
                    </CopyButton>
                  </div>
                  <a
                    href={oauthFlow.verificationUri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-action-accent px-4 text-xs font-medium text-white transition-colors hover:bg-action-accent-hover"
                  >
                    <span>Open GitHub</span>
                    <ExternalLink className="size-3.5" />
                  </a>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>Waiting for authorization...</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setOauthFlow(null)}
                    className="min-h-11 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Inline Google OAuth 2.0 App Setup (when user connects Gemini via Browser OAuth) */}
            {selectedProvider.oauthKind === "google" && showGoogleOAuthSetup && (
              <div className="space-y-3 border-t border-border px-4 py-3.5">
                <div className="space-y-1">
                  <CardTitle className="text-xs">Google Cloud OAuth App</CardTitle>
                  <CardDescription>
                    Enter your Google Cloud OAuth credentials to sign in with Google in the
                    browser, or use an API key below.
                  </CardDescription>
                </div>

                {googleRedirectUri && (
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      Authorized Redirect URI
                    </Label>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-3 py-2.5 font-mono text-xs text-foreground">
                        {googleRedirectUri}
                      </code>
                      <CopyButton
                        value={googleRedirectUri}
                        variant="outline"
                        size="sm"
                        copyLabel="Copy URI"
                        copiedLabel="Copied"
                        successTone="neutral"
                        className="min-h-11 shrink-0 px-3 text-xs"
                      >
                        Copy
                      </CopyButton>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="google-oauth-client-id" className="text-xs text-muted-foreground">
                      Client ID
                    </Label>
                    <Input
                      id="google-oauth-client-id"
                      value={googleClientIdDraft}
                      onChange={(e) => setGoogleClientIdDraft(e.target.value)}
                      placeholder={
                        selectedProvider.oauthClientIdPreview || "xxxx.apps.googleusercontent.com"
                      }
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="google-oauth-secret" className="text-xs text-muted-foreground">
                      Client Secret
                    </Label>
                    <Input
                      id="google-oauth-secret"
                      type="password"
                      value={googleClientSecretDraft}
                      onChange={(e) => setGoogleClientSecretDraft(e.target.value)}
                      placeholder="GOCSPX-..."
                      className="font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="google-oauth-project" className="text-xs text-muted-foreground">
                    GCP Project ID (optional)
                  </Label>
                  <Input
                    id="google-oauth-project"
                    value={googleProjectIdDraft}
                    onChange={(e) => setGoogleProjectIdDraft(e.target.value)}
                    placeholder="my-gcp-project"
                    className="font-mono text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <a
                    href="https://console.cloud.google.com/apis/credentials"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    <span>Google Cloud Console</span>
                    <ExternalLink className="size-3.5" />
                  </a>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setShowGoogleOAuthSetup(false)}
                      className="text-xs"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      disabled={busyAction === "oauth" || !googleClientIdDraft.trim()}
                      onClick={() => void handleSaveGoogleOAuthAndConnect()}
                      className="bg-action-accent text-xs text-white hover:bg-action-accent-hover"
                    >
                      {busyAction === "oauth" && <Loader2 className="size-3.5 animate-spin" />}
                      <span>Save &amp; Sign in</span>
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Inline Browser OAuth Waiting Bar (Google Gemini / OpenRouter PKCE) */}
            {waitingForBrowserOAuth?.id === selectedProvider.id && !oauthFlow && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-2 text-foreground">
                  <Loader2 className="size-3.5 animate-spin text-action-accent" />
                  <span>
                    Waiting for {selectedProvider.signInVendor} sign-in in browser...
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <a
                    href={waitingForBrowserOAuth.authUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-input bg-secondary px-3 text-xs font-medium text-foreground hover:border-control-border-hover"
                  >
                    <span>Reopen</span>
                    <ExternalLink className="size-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setWaitingForBrowserOAuth(null)}
                    className="min-h-9 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Inline CLI / Browser Sign-in Waiting Bar */}
            {waitingForCliLogin === selectedProvider.id && !oauthFlow && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-2 text-foreground">
                  <Loader2 className="size-3.5 animate-spin text-action-accent" />
                  <span>
                    Waiting for {selectedProvider.signInVendor} sign-in...
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction === "import"}
                    onClick={() => void handleImportLocalAuth(selectedProvider.id)}
                    className="text-xs"
                  >
                    Check now
                  </Button>
                  <button
                    type="button"
                    onClick={() => setWaitingForCliLogin(null)}
                    className="min-h-9 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </Card>
        </section>

        {/* Section 2: API key */}
        {selectedProvider.authKinds.includes("api") && (
          <section className="space-y-2.5">
            <CardSectionHeading>API key</CardSectionHeading>
            <Card>
              <CardRow className="flex-wrap sm:flex-nowrap">
                <div className="min-w-0 space-y-0.5">
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span>API key</span>
                    {selectedProvider.keyPreview && (
                      <span className="rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-foreground">
                        {selectedProvider.keyPreview}
                      </span>
                    )}
                  </CardTitle>
                  <CardDescription>
                    {selectedProvider.keyPreview
                      ? `Encrypted locally on this PC.`
                      : `Or paste a ${selectedProvider.name} API key.`}
                  </CardDescription>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setShowKeyForm((v) => !v)}
                  className="shrink-0 text-xs"
                >
                  {showKeyForm
                    ? "Close"
                    : selectedProvider.keyPreview
                      ? "Update key"
                      : "Add key"}
                </Button>
              </CardRow>

              {showKeyForm && (
                <div className="space-y-3 border-t border-border px-4 py-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="hub-provider-key" className="text-xs text-muted-foreground">
                      API key
                    </Label>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <div className="relative flex-1">
                        <Input
                          id="hub-provider-key"
                          type={showKey ? "text" : "password"}
                          value={apiKeyDraft}
                          onChange={(e) => setApiKeyDraft(e.target.value)}
                          placeholder="Paste API key"
                          className="pr-11 font-mono text-xs"
                        />
                        <button
                          type="button"
                          aria-label={showKey ? "Hide key" : "Show key"}
                          onClick={() => setShowKey((v) => !v)}
                          className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
                        >
                          {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        </button>
                      </div>
                      <Button
                        type="button"
                        disabled={busyAction === "api" || !apiKeyDraft.trim()}
                        onClick={() => void handleConnectApiKey()}
                        className="shrink-0 text-xs"
                      >
                        {busyAction === "api" && <Loader2 className="size-4 animate-spin" />}
                        <span>Save key</span>
                      </Button>
                    </div>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowAdvancedEndpoint((v) => !v)}
                      className="min-h-11 text-xs font-medium text-muted-foreground hover:text-foreground"
                    >
                      {showAdvancedEndpoint ? "Hide custom endpoint" : "Custom endpoint (optional)"}
                    </button>
                    {showAdvancedEndpoint && (
                      <div className="mt-1 space-y-1.5">
                        <Label htmlFor="hub-provider-url" className="text-xs text-muted-foreground">
                          Base URL
                        </Label>
                        <Input
                          id="hub-provider-url"
                          value={baseUrlDraft}
                          onChange={(e) => setBaseUrlDraft(e.target.value)}
                          placeholder="https endpoint"
                          className="font-mono text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </Card>
          </section>
        )}

        {/* Section 3: Runtime */}
        <section className="space-y-2.5">
          <CardSectionHeading>Runtime</CardSectionHeading>
          <Card>
            <CardRow className="flex-wrap sm:flex-nowrap">
              <div className="min-w-0 space-y-0.5">
                <CardTitle>Version</CardTitle>
                <CardDescription>{runtimeSubtitle}</CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {((!selectedProvider.availableLocally ||
                  (selectedProvider.id === "gemini" && !selectedProvider.agyInstalled) ||
                  runtimeNote?.updateAvailable) &&
                  selectedProvider.canInstallCli) && (
                    <Button
                      type="button"
                      variant={
                        selectedProvider.id === "gemini" && !selectedProvider.agyInstalled
                          ? "default"
                          : "secondary"
                      }
                      disabled={busyAction === "install"}
                      onClick={() => void handleInstallCli(selectedProvider.id, selectedProvider.id === "gemini" ? "Antigravity" : selectedProvider.name)}
                      className="text-xs"
                    >
                      {busyAction === "install" ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Download className="size-4" />
                      )}
                      <span>
                        {selectedProvider.id === "gemini" && !selectedProvider.agyInstalled
                          ? "Install Antigravity CLI"
                          : runtimeNote?.updateAvailable
                            ? "Update"
                            : "Install"}
                      </span>
                    </Button>
                  )}

                {selectedProvider.authKinds.includes("cli") && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busyAction === "updates"}
                    onClick={() => void handleCheckUpdates(selectedProvider.id)}
                    className="text-xs"
                  >
                    {busyAction === "updates" && <Loader2 className="size-4 animate-spin" />}
                    <span>Check for updates</span>
                  </Button>
                )}
              </div>
            </CardRow>
          </Card>
        </section>

        {/* Section 3.5: Models (OpenBot-style model picker visibility toggles) */}
        {isConnected && providerModels.length > 0 && (
          <section className="space-y-2.5">
            <CardSectionHeading>Models</CardSectionHeading>
            <Card className="overflow-hidden">
              <CardRow className="flex-wrap sm:flex-nowrap">
                <div className="min-w-0 space-y-0.5">
                  <CardTitle>Models</CardTitle>
                  <CardDescription>
                    {visibleModelCount} of {providerModels.length} models shown in the model
                    picker.
                  </CardDescription>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={busyAction === "model___all__"}
                  onClick={() =>
                    void handleToggleModelVisibility(
                      selectedProvider.id,
                      "__all__",
                      visibleModelCount === 0
                    )
                  }
                  className="shrink-0 text-xs"
                >
                  {visibleModelCount === 0 ? "Show all" : "Hide all"}
                </Button>
              </CardRow>

              {selectedProvider.id === "gemini" && !selectedProvider.agyInstalled && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-secondary/45 px-4 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="font-medium text-foreground">
                      Unlock all Google AI Pro / Antigravity models (~20 models)
                    </p>
                    <p className="text-muted-foreground">
                      Antigravity CLI (<code className="font-mono text-foreground">agy</code>) is not installed on this PC yet, so Gemini only shows 4 legacy fallback models.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction === "install"}
                    onClick={() => void handleInstallCli("gemini", "Antigravity")}
                    className="shrink-0 text-xs"
                  >
                    {busyAction === "install" ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Download className="size-3.5" />
                    )}
                    <span>Install Antigravity CLI</span>
                  </Button>
                </div>
              )}

              <div className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border">
                {providerModels.map((model) => (
                  <div
                    key={model.id}
                    className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="truncate text-sm font-medium text-foreground">
                        {model.label}
                      </div>
                      {model.label !== model.id && (
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          {model.id}
                        </div>
                      )}
                    </div>
                    <ProviderToggleSwitch
                      checked={model.visible}
                      disabled={busyAction === `model_${model.id}`}
                      label={`Show ${model.label} in model picker`}
                      onChange={(next) =>
                        void handleToggleModelVisibility(
                          selectedProvider.id,
                          model.id,
                          next
                        )
                      }
                    />
                  </div>
                ))}
              </div>
            </Card>
          </section>
        )}

        {/* Section 4: Environment */}
        <section className="space-y-2.5">
          <CardSectionHeading>Environment</CardSectionHeading>
          <Card>
            <CardRow className="flex-wrap sm:flex-nowrap">
              <div className="min-w-0 space-y-0.5">
                <CardTitle>Variables</CardTitle>
                <CardDescription>
                  API keys, base URLs, and settings passed to {selectedProvider.name}. Changes
                  apply on the next turn.
                </CardDescription>
              </div>

              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowEnvForm((v) => !v)}
                className="shrink-0 text-xs"
              >
                <Plus className="size-4" />
                <span>Add variable</span>
              </Button>
            </CardRow>

            {selectedProvider.envVars.length > 0 && (
              <div className="divide-y divide-border border-t border-border">
                {selectedProvider.envVars.map((env) => (
                  <div
                    key={env.key}
                    className="flex min-h-12 items-center justify-between gap-3 px-4 py-2"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <code className="truncate font-mono text-xs font-medium text-foreground">
                        {env.key}
                      </code>
                      <span className="font-mono text-xs text-muted-foreground">
                        {env.maskedValue || "••••"}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete ${env.key}`}
                      disabled={busyAction === `env_del_${env.key}`}
                      onClick={() => void handleDeleteEnvVar(selectedProvider.id, env.key)}
                      className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showEnvForm && (
              <div className="space-y-3 border-t border-border px-4 py-3.5">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="env-var-key" className="text-xs text-muted-foreground">
                      Key
                    </Label>
                    <Input
                      id="env-var-key"
                      value={envKeyDraft}
                      onChange={(e) => setEnvKeyDraft(e.target.value)}
                      placeholder="BASE_URL"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="env-var-value" className="text-xs text-muted-foreground">
                      Value
                    </Label>
                    <Input
                      id="env-var-value"
                      type="password"
                      value={envValueDraft}
                      onChange={(e) => setEnvValueDraft(e.target.value)}
                      placeholder="Secret value"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setShowEnvForm(false);
                      setEnvKeyDraft("");
                      setEnvValueDraft("");
                    }}
                    className="text-xs"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={busyAction === "env_save" || !envKeyDraft.trim()}
                    onClick={() => void handleSaveEnvVar()}
                    className="text-xs"
                  >
                    {busyAction === "env_save" && <Loader2 className="size-4 animate-spin" />}
                    <span>Save</span>
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </section>

        {/* Section 5: Use */}
        <section className="space-y-2.5">
          <CardSectionHeading>Use</CardSectionHeading>
          <Card className="divide-y divide-border">
            <CardRow className="flex-wrap sm:flex-nowrap">
              <div className="min-w-0 space-y-0.5">
                <CardTitle>Default for new agents</CardTitle>
                <CardDescription>
                  New agents start with {selectedProvider.name}.
                </CardDescription>
              </div>

              {selectedProvider.isDefault ? (
                <span className="inline-flex min-h-9 items-center rounded-lg border border-border bg-secondary px-3 text-xs font-medium text-foreground">
                  Default
                </span>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleSetDefault(selectedProvider.id)}
                  className="shrink-0 text-xs"
                >
                  Set as default
                </Button>
              )}
            </CardRow>

            <CardRow>
              <CardTitle>Use {selectedProvider.name}</CardTitle>
              <ProviderToggleSwitch
                checked={selectedProvider.enabled}
                disabled={busyAction === "toggle"}
                label={`Use ${selectedProvider.name}`}
                onChange={(next) => void handleToggleEnabled(selectedProvider.id, next)}
              />
            </CardRow>
          </Card>
        </section>

        {/* Disconnect Confirmation Modal (OpenBot-style) */}
        <Dialog
          open={Boolean(confirmDisconnectProvider)}
          onOpenChange={(open) => {
            if (!open) setConfirmDisconnectProvider(null);
          }}
        >
          <DialogContent showCloseButton={false} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                Disconnect{" "}
                {confirmDisconnectProvider?.accountLabel ||
                  confirmDisconnectProvider?.name}
                ?
              </DialogTitle>
              <DialogDescription>
                {confirmDisconnectProvider?.agyInstalled
                  ? "This disconnects Gemini inside Bitter AI and removes its models from the picker. Your Antigravity app and terminal CLI keep their own sign-in."
                  : `This signs ${confirmDisconnectProvider?.name || "this provider"} out of Bitter AI and removes its models from the model picker.`}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busyAction === "disconnect"}
                onClick={() => setConfirmDisconnectProvider(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busyAction === "disconnect" || !confirmDisconnectProvider}
                onClick={() => {
                  if (confirmDisconnectProvider) {
                    void handleDisconnect(confirmDisconnectProvider.id);
                  }
                }}
              >
                {busyAction === "disconnect" && (
                  <Loader2 className="size-4 animate-spin" />
                )}
                <span>
                  {busyAction === "disconnect" ? "Disconnecting..." : "Disconnect"}
                </span>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Shared Antigravity Account Switch Warning Modal */}
        <Dialog
          open={confirmAgySwitch}
          onOpenChange={(open) => {
            if (!open) setConfirmAgySwitch(false);
          }}
        >
          <DialogContent showCloseButton={false} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Switch Google Antigravity account?</DialogTitle>
              <DialogDescription>
                Google Antigravity CLI shares a single login session on Windows.
                Signing in with a different Google account here will also switch
                the active account in your main Google Antigravity app. To use a
                separate Google account only inside Bitter AI, connect via a
                Gemini API Key instead.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmAgySwitch(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setConfirmAgySwitch(false);
                  setShowKeyForm(true);
                }}
              >
                Use API Key instead
              </Button>
              <Button
                type="button"
                disabled={busyAction === "oauth"}
                onClick={() => {
                  setConfirmAgySwitch(false);
                  void handleStartAgyLogin(true);
                }}
              >
                Switch account
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // Main Providers List View (matches OpenBot screenshots)
  return (
    <div className="space-y-6">
      {/* Default provider card */}
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Default provider</CardTitle>
            <CardDescription>New agents start with this provider.</CardDescription>
          </div>

          <Select value={defaultProviderId} onValueChange={(v) => void handleSetDefault(v)}>
            <SelectTrigger className="w-full sm:w-[200px]">
              <SelectValue placeholder="Choose provider" />
            </SelectTrigger>
            <SelectContent align="end">
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  <span className="inline-flex items-center gap-2">
                    <ProviderLogo id={p.id} size="sm" />
                    <span>{p.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardRow>
      </Card>

      {/* Connected Section + Search */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <CardSectionHeading>Connected</CardSectionHeading>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search providers"
              aria-label="Search providers"
              className="pl-9 pr-10 text-xs"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <Card className="divide-y divide-border overflow-hidden">
          {connectedList.length === 0 ? (
            <div className="px-4 py-4 text-xs text-muted-foreground">
              No providers connected yet. Choose one below to sign in or add an API key.
            </div>
          ) : (
            connectedList.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openProviderDetail(p)}
                className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <ProviderLogo id={p.id} size="md" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-foreground">
                      {p.name}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {p.statusLabel}
                    </div>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))
          )}
        </Card>
      </section>

      {/* Other providers Section */}
      <section className="space-y-2.5">
        <CardSectionHeading>Other providers</CardSectionHeading>

        <Card className="divide-y divide-border overflow-hidden">
          {otherFeatured.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => openProviderDetail(p)}
              className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
            >
              <div className="flex min-w-0 items-center gap-3.5">
                <ProviderLogo id={p.id} size="md" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-foreground">
                    {p.name}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {p.statusLabel}
                  </div>
                </div>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}

          {/* Toggle more providers */}
          {otherMore.length > 0 && !query && (
            <button
              type="button"
              onClick={() => setShowMoreProviders((v) => !v)}
              className="flex min-h-12 w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
            >
              <span>
                {showMoreProviders
                  ? "Hide additional providers"
                  : `Show ${otherMore.length} more providers (Groq, NVIDIA, Z.AI, Sakelar, MiniMax...)`}
              </span>
              <ChevronRight
                className={cn(
                  "size-4 transition-transform duration-150",
                  showMoreProviders && "rotate-90"
                )}
              />
            </button>
          )}

          {(showMoreProviders || Boolean(query)) &&
            otherMore.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openProviderDetail(p)}
                className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <ProviderLogo id={p.id} size="md" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-foreground">
                      {p.name}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {p.statusLabel}
                    </div>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}

          {/* Custom provider row */}
          <button
            type="button"
            onClick={onOpenCustomProvider}
            className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
          >
            <div className="flex min-w-0 items-center gap-3.5">
              <ProviderLogo id="custom" size="md" />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-foreground">
                  Custom provider
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  Your own model endpoint
                </div>
              </div>
            </div>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </Card>
      </section>
    </div>
  );
}
