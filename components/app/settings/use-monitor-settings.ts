"use client";

import * as React from "react";
import { toast } from "sonner";
import type {
  CdpStatusState,
  MonitorHistoryItem,
  MonitorSettingsState,
  MonitorSnapshotPreview,
} from "./settings-types";

interface MonitorApiPayload {
  settings?: MonitorSettingsState;
  latestVisualSnapshot?: MonitorSnapshotPreview | null;
  latestSnapshot?: MonitorSnapshotPreview | null;
  history?: MonitorHistoryItem[];
  cdp?: CdpStatusState;
  cdpActivation?: { ok?: boolean; detail?: string; error?: string };
  snapshot?: { error?: string };
}

export function useMonitorSettings(
  open: boolean,
  onMonitorSettingsChange?: (settings: MonitorSettingsState) => void
) {
  const [monitorSettings, setMonitorSettings] = React.useState<MonitorSettingsState>({
    enabled: false,
    intervalSec: 10,
    captureScreenshots: true,
    includeInChat: true,
  });
  const [latestVisual, setLatestVisual] = React.useState<MonitorSnapshotPreview | null>(null);
  const [monitorHistory, setMonitorHistory] = React.useState<MonitorHistoryItem[]>([]);
  const [capturingNow, setCapturingNow] = React.useState(false);
  const [savingMonitor, setSavingMonitor] = React.useState(false);
  const [cdpStatus, setCdpStatus] = React.useState<CdpStatusState | null>(null);
  const [enablingCdp, setEnablingCdp] = React.useState(false);

  const applyMonitorPayload = React.useCallback(
    (data: MonitorApiPayload) => {
      if (data.settings) {
        setMonitorSettings(data.settings);
        onMonitorSettingsChange?.(data.settings);
      }
      setLatestVisual(data.latestVisualSnapshot ?? data.latestSnapshot ?? null);
      if (Array.isArray(data.history)) {
        setMonitorHistory(data.history);
      }
      if (data.cdp) {
        setCdpStatus(data.cdp);
      }
    },
    [onMonitorSettingsChange]
  );

  React.useEffect(() => {
    if (!open) return;
    fetch("/api/monitor", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) applyMonitorPayload(d);
      })
      .catch(() => {});
  }, [open, applyMonitorPayload]);

  const updateMonitor = React.useCallback(
    async (patch: Partial<MonitorSettingsState>) => {
      setSavingMonitor(true);
      try {
        const res = await fetch("/api/monitor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_settings", ...patch }),
        });
        if (!res.ok) {
          toast.error("Failed to save");
          return;
        }
        applyMonitorPayload(await res.json());
      } finally {
        setSavingMonitor(false);
      }
    },
    [applyMonitorPayload]
  );

  const handleCaptureNow = React.useCallback(async () => {
    setCapturingNow(true);
    try {
      const res = await fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "capture_now", includeScreenshot: true }),
      });
      if (!res.ok) {
        toast.error("Capture failed");
        return;
      }
      const data = (await res.json()) as MonitorApiPayload;
      applyMonitorPayload(data);
      if (data.snapshot?.error) {
        toast.error(data.snapshot.error);
      } else {
        toast.success("Captured");
      }
    } finally {
      setCapturingNow(false);
    }
  }, [applyMonitorPayload]);

  const handleClearMonitorHistory = React.useCallback(async () => {
    const res = await fetch("/api/monitor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_history" }),
    });
    if (res.ok) {
      applyMonitorPayload(await res.json());
      toast.success("Cleared");
    }
  }, [applyMonitorPayload]);

  const handleEnableBrowserCdp = React.useCallback(
    async (browser: "brave" | "chrome") => {
      setEnablingCdp(true);
      try {
        const res = await fetch("/api/monitor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "enable_browser_cdp", browser }),
        });
        const data = (await res.json()) as MonitorApiPayload;
        if (data) applyMonitorPayload(data);
        if (data?.cdpActivation?.ok) {
          toast.success(
            data.cdpActivation.detail ||
              `${browser} CDP active (${data.cdp?.tabCount ?? 0} tabs)`
          );
        } else {
          toast.error(data?.cdpActivation?.error || `Failed to enable ${browser} CDP`);
        }
      } catch {
        toast.error(`Failed to enable ${browser} CDP`);
      } finally {
        setEnablingCdp(false);
      }
    },
    [applyMonitorPayload]
  );

  return {
    monitorSettings,
    latestVisual,
    monitorHistory,
    capturingNow,
    savingMonitor,
    cdpStatus,
    enablingCdp,
    updateMonitor,
    handleCaptureNow,
    handleClearMonitorHistory,
    handleEnableBrowserCdp,
  };
}
