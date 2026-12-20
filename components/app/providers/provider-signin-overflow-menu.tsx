"use client";

import * as React from "react";
import {
  Check,
  ExternalLink,
  MoreHorizontal,
  RefreshCw,
  Terminal,
  Trash2,
} from "lucide-react";
import type { ProviderHubItem } from "./types";

interface ProviderSignInOverflowMenuProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  onRequestAgySwitch: () => void;
  onToggleGoogleOAuthSetup: () => void;
  onOpenCodexDesktop: () => void;
  onImportLocalAuth: (id: string) => void;
  onLaunchCliLogin: (id: string) => void;
  onRefreshStatus: () => void;
  onRequestDisconnect: (provider: ProviderHubItem) => void;
}

const MENU_ITEM_CLASS =
  "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary";

export function ProviderSignInOverflowMenu({
  provider,
  busyAction,
  onRequestAgySwitch,
  onToggleGoogleOAuthSetup,
  onOpenCodexDesktop,
  onImportLocalAuth,
  onLaunchCliLogin,
  onRefreshStatus,
  onRequestDisconnect,
}: ProviderSignInOverflowMenuProps) {
  const [open, setOpen] = React.useState(false);
  const overflowRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setOpen(false);
  }, [provider.id]);

  React.useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  const showSwitchGoogle = provider.id === "gemini" && Boolean(provider.agyInstalled);
  const showGoogleOAuth = provider.oauthKind === "google";
  const showOpenCodex =
    provider.id === "chatgpt" && Boolean(provider.codexDesktopInstalled);
  const showImportLocal =
    !provider.agyInstalled &&
    (provider.canImportLocalAuth || provider.authKinds.includes("cli"));
  const showTerminalLogin = !provider.agyInstalled && provider.canLaunchCliLogin;

  return (
    <div className="relative" ref={overflowRef}>
      <button
        type="button"
        aria-label="More sign-in options"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex size-11 items-center justify-center rounded-lg border border-input bg-secondary/75 text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary"
      >
        <MoreHorizontal className="size-4" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-input bg-popover p-1 shadow-[var(--elevation-floating)]"
        >
          {showSwitchGoogle && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onRequestAgySwitch();
              }}
              className={MENU_ITEM_CLASS}
            >
              <ExternalLink className="size-3.5 text-muted-foreground" />
              <span>Switch Google account...</span>
            </button>
          )}
          {showGoogleOAuth && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onToggleGoogleOAuthSetup();
              }}
              className={MENU_ITEM_CLASS}
            >
              <ExternalLink className="size-3.5 text-muted-foreground" />
              <span>Google OAuth app</span>
            </button>
          )}
          {showOpenCodex && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenCodexDesktop();
              }}
              className={MENU_ITEM_CLASS}
            >
              <ExternalLink className="size-3.5 text-muted-foreground" />
              <span>Open Codex Desktop</span>
            </button>
          )}
          {showImportLocal && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onImportLocalAuth(provider.id);
              }}
              className={MENU_ITEM_CLASS}
            >
              <Check className="size-3.5 text-muted-foreground" />
              <span>Import local login</span>
            </button>
          )}
          {showTerminalLogin && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onLaunchCliLogin(provider.id);
              }}
              className={MENU_ITEM_CLASS}
            >
              <Terminal className="size-3.5 text-muted-foreground" />
              <span>Sign in via terminal</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onRefreshStatus();
            }}
            className={MENU_ITEM_CLASS}
          >
            <RefreshCw className="size-3.5 text-muted-foreground" />
            <span>Refresh status</span>
          </button>
          {provider.connected && (
            <button
              type="button"
              role="menuitem"
              disabled={busyAction === "disconnect"}
              onClick={() => {
                setOpen(false);
                onRequestDisconnect(provider);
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
  );
}
