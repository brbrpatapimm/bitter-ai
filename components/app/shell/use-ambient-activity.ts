import * as React from "react";
import { toast } from "sonner";
import { type MonitorSettingsState } from "@/components/app/settings-dialog";

import type { ShellViewMode } from "./shell-types";

interface AmbientActivityOptions {
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  handleSendMessageRef: React.RefObject<((msg: string) => Promise<void>) | null>;
}

export function useAmbientActivity({
  setViewMode,
  handleSendMessageRef,
}: AmbientActivityOptions) {
  const [activeAutomationsCount, setActiveAutomationsCount] = React.useState(0);

  const [monitorSettings, setMonitorSettings] = React.useState<MonitorSettingsState>({
    enabled: false,
    intervalSec: 10,
    captureScreenshots: true,
    includeInChat: true,
  });

  React.useEffect(() => {
    const t = window.setTimeout(() => {
      fetch("/api/monitor", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.settings) setMonitorSettings(d.settings);
        })
        .catch(() => { });
    }, 3600);
    return () => window.clearTimeout(t);
  }, []);

  // Explicit authorized tick for Scheduled Automations (GET remains strictly read-only)
  React.useEffect(() => {
    const tickSchedules = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "tick" }),
        cache: "no-store",
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { automations?: Array<{ enabled: boolean; name: string }>; ranIds?: string[] } | null) => {
          if (Array.isArray(d?.automations)) {
            setActiveAutomationsCount(d.automations.filter((a) => a.enabled).length);
          }
          if (Array.isArray(d?.ranIds) && d.ranIds.length > 0) {
            toast.message(`Scheduled routine finished (${d.ranIds.length})`);
          }
        })
        .catch(() => { });
    };
    const initTimer = window.setTimeout(tickSchedules, 5000);
    const interval = window.setInterval(tickSchedules, 60_000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, []);

  React.useEffect(() => {
    if (!monitorSettings.enabled) return;
    // Enforce >=15s passive background cadence and skip when app is hidden to keep CPU/RAM low
    const ms = Math.max(15, monitorSettings.intervalSec) * 1000;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "tick" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            d: {
              ambientHint?: {
                message: string;
                suggestedPrompt: string;
              } | null;
            } | null
          ) => {
            if (d?.ambientHint?.message) {
              const hint = d.ambientHint;
              toast(hint.message, {
                duration: 9000,
                action: {
                  label: "Fix in Chat",
                  onClick: () => {
                    setViewMode("chat");
                    void handleSendMessageRef.current?.(hint.suggestedPrompt);
                  },
                },
              });
            }
          }
        )
        .catch(() => { });
    }, ms);
    return () => window.clearInterval(timer);
  }, [handleSendMessageRef, monitorSettings.enabled, monitorSettings.intervalSec, setViewMode]);

  return {
    activeAutomationsCount,
    setActiveAutomationsCount,
    setMonitorSettings,
  };
}
