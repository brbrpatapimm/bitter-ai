import * as React from "react";
import { toast } from "sonner";
import { invokeTauri, isTauriDesktop, openExternalUrl } from "@/lib/tauri";

export function useAppUpdater() {
  const [availableUpdate, setAvailableUpdate] = React.useState<{
    hasUpdate: boolean;
    latestVersion: string | null;
    releaseUrl: string | null;
    canAutoInstall: boolean;
  } | null>(null);
  const [applyingUpdate, setApplyingUpdate] = React.useState(false);

  // Quietly check GitHub releases for newer version (shows Restart to Update button ONLY when a new version exists)
  React.useEffect(() => {
    let active = true;
    const checkUpdates = async () => {
      try {
        const res = await fetch("/api/updates/apply", { cache: "no-store" });
        if (!res.ok || !active) return;
        const data = (await res.json()) as {
          hasUpdate?: boolean;
          latestVersion?: string | null;
          releaseUrl?: string | null;
          canAutoInstall?: boolean;
        };
        if (active && data.hasUpdate && data.latestVersion) {
          setAvailableUpdate({
            hasUpdate: true,
            latestVersion: data.latestVersion,
            releaseUrl: data.releaseUrl ?? null,
            canAutoInstall: Boolean(data.canAutoInstall),
          });
        } else if (active) {
          setAvailableUpdate(null);
        }
      } catch {
        // Silent background check
      }
    };
    const bootTimer = window.setTimeout(() => void checkUpdates(), 3500);
    const poll = window.setInterval(() => {
      if (!document.hidden) void checkUpdates();
    }, 30 * 60_000);
    return () => {
      active = false;
      window.clearTimeout(bootTimer);
      window.clearInterval(poll);
    };
  }, []);

  const handleRestartToUpdate = React.useCallback(async () => {
    if (applyingUpdate || !availableUpdate?.hasUpdate) return;
    if (!availableUpdate.canAutoInstall) {
      if (availableUpdate.releaseUrl) {
        void openExternalUrl(availableUpdate.releaseUrl);
      }
      return;
    }
    setApplyingUpdate(true);
    const toastId = toast.loading(
      `Downloading Bitter AI v${availableUpdate.latestVersion}...`
    );
    try {
      const desktopMode = isTauriDesktop();
      const res = await fetch("/api/updates/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ launchMode: desktopMode ? "tauri_ipc" : "server" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        releaseUrl?: string | null;
        updaterScriptPath?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Update failed", { id: toastId });
        if (data.releaseUrl || availableUpdate.releaseUrl) {
          void openExternalUrl(data.releaseUrl || availableUpdate.releaseUrl!);
        }
        setApplyingUpdate(false);
        return;
      }
      toast.success(
        `Installing v${availableUpdate.latestVersion} · Restarting Bitter AI...`,
        { id: toastId }
      );
      if (desktopMode && data.updaterScriptPath) {
        try {
          await invokeTauri("launch_updater_and_exit", {
            scriptPath: data.updaterScriptPath,
          });
          return;
        } catch {
          // Fallback if an older native Tauri host binary does not yet expose launch_updater_and_exit:
          // ask the server to launch the breakaway updater synchronously, then close cleanly.
          const fallbackRes = await fetch("/api/updates/apply", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ launchMode: "server" }),
          });
          if (fallbackRes.ok) {
            void invokeTauri("window_close").catch(() => { });
            return;
          }
          toast.error("Failed to launch updater", { id: toastId });
          setApplyingUpdate(false);
          return;
        }
      }
      if (desktopMode) {
        void invokeTauri("window_close").catch(() => { });
      }
    } catch {
      toast.error("Failed to trigger update", { id: toastId });
      setApplyingUpdate(false);
    }
  }, [applyingUpdate, availableUpdate]);

  return {
    availableUpdate,
    applyingUpdate,
    handleRestartToUpdate,
  };
}
