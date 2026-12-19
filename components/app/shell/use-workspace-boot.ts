import * as React from "react";
import { isTauriDesktop, windowSetMode } from "@/lib/tauri";

interface WorkspaceBootOptions {
  refreshLiveModels: () => Promise<boolean>;
}

export function useWorkspaceBoot({
  refreshLiveModels,
}: WorkspaceBootOptions) {
  // Fast workspace boot gate (~900ms min crouch + ~820ms Katana slash & 37° blade-split):
  // - On Desktop launch (?desktopReady=1), reveal main immediately after 2 paint frames while
  //   live model discovery completes asynchronously in the background (never blocking splash!).
  // - On Web / manual refresh, shows the compact horizontal 364x168 Ronin splash without stalling.
  const BOOT_PRE_SLASH_MS = 900;
  const [bootVisible, setBootVisible] = React.useState(true);
  const [bootLeaving, setBootLeaving] = React.useState(false);
  const [bootProgress, setBootProgress] = React.useState(14);
  const [bootStatus, setBootStatus] = React.useState("Preparing workspace");

  React.useEffect(() => {
    let cancelled = false;
    const win = window as Window & { __BITTER_BOOT_START__?: number };
    const params = new URLSearchParams(window.location.search);
    const desktopReady = params.get("desktopReady") === "1";
    if (params.has("desktopReady")) {
      params.delete("desktopReady");
      const nextSearch = params.toString();
      const nextUrl =
        window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
      window.history.replaceState(null, "", nextUrl);
    }

    const startedAt =
      typeof win.__BITTER_BOOT_START__ === "number"
        ? win.__BITTER_BOOT_START__
        : performance.now();
    win.__BITTER_BOOT_START__ = startedAt;

    let workspaceReady = false;
    let finishing = false;
    let rafId = 0;
    let hideTimer = 0;

    const waitTwoFrames = new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });

    const triggerBackgroundModelRefresh = () => {
      void refreshLiveModels().then((isLive) => {
        if (!cancelled && !isLive) {
          window.setTimeout(() => {
            if (!cancelled) void refreshLiveModels();
          }, 2500);
        }
      });
    };

    if (desktopReady) {
      // Desktop 2-window single-splash architecture:
      // Reveal `main` immediately after 2 paint frames — NEVER block splash on network model probes!
      setBootVisible(false);
      triggerBackgroundModelRefresh();
      void waitTwoFrames.finally(() => {
        if (cancelled) return;
        delete win.__BITTER_BOOT_START__;
        if (isTauriDesktop()) {
          void windowSetMode("workspace");
        }
      });
    } else {
      triggerBackgroundModelRefresh();
      void waitTwoFrames.finally(() => {
        workspaceReady = true;
      });

      const tickBoot = (now: number) => {
        if (cancelled) return;
        const elapsed = Math.max(0, now - startedAt);
        const ratio = Math.min(1, elapsed / BOOT_PRE_SLASH_MS);
        const eased = 1 - Math.pow(1 - ratio, 2.2);
        const nextPct = workspaceReady
          ? Math.min(96, Math.round(10 + eased * 86))
          : Math.min(88, Math.round(10 + eased * 78));

        setBootProgress(nextPct);
        if (elapsed >= 1650 && workspaceReady) {
          setBootStatus("Finalizing workspace");
        } else if (elapsed >= 800) {
          setBootStatus("Loading models & workspace");
        }

        if (workspaceReady && elapsed >= BOOT_PRE_SLASH_MS && !finishing) {
          finishing = true;
          setBootProgress(100);
          setBootStatus("Workspace ready");
          delete win.__BITTER_BOOT_START__;
          if (isTauriDesktop()) {
            void windowSetMode("workspace");
          }
          // Immediately trigger the 820ms Hekireki Issen Katana Slash + 37° Blade-Split Finale
          setBootLeaving(true);
          hideTimer = window.setTimeout(() => {
            if (!cancelled) setBootVisible(false);
          }, 840);
          return;
        }

        rafId = window.requestAnimationFrame(tickBoot);
      };

      rafId = window.requestAnimationFrame(tickBoot);
    }

    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void refreshLiveModels();
    }, 120_000);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(hideTimer);
      window.clearInterval(interval);
    };
  }, [refreshLiveModels]);

  return {
    bootVisible,
    bootProgress,
    bootStatus,
    bootLeaving,
  };
}
