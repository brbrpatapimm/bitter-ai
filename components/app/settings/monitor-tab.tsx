"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import { springs } from "@/lib/motion";
import { SettingsSwitch } from "./settings-switch";
import type {
  CdpStatusState,
  MonitorHistoryItem,
  MonitorSettingsState,
  MonitorSnapshotPreview,
} from "./settings-types";

interface MonitorTabProps {
  monitorSettings: MonitorSettingsState;
  latestVisual: MonitorSnapshotPreview | null;
  monitorHistory: MonitorHistoryItem[];
  capturingNow: boolean;
  savingMonitor: boolean;
  cdpStatus: CdpStatusState | null;
  enablingCdp: boolean;
  onUpdateMonitor: (patch: Partial<MonitorSettingsState>) => void;
  onCaptureNow: () => void;
  onClearHistory: () => void;
  onEnableBrowserCdp: (browser: "brave" | "chrome") => void;
}

const CAPTURE_INTERVALS = [5, 10, 20, 30] as const;

export function MonitorTab({
  monitorSettings,
  latestVisual,
  monitorHistory,
  capturingNow,
  savingMonitor,
  cdpStatus,
  enablingCdp,
  onUpdateMonitor,
  onCaptureNow,
  onClearHistory,
  onEnableBrowserCdp,
}: MonitorTabProps) {
  return (
    <motion.div
      key="monitor"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-6"
    >
      <section className="space-y-2.5">
        <CardSectionHeading>Screen &amp; Control</CardSectionHeading>

        <Card className="divide-y divide-border">
          <CardRow>
            <div className="space-y-0.5">
              <CardTitle>Background monitor</CardTitle>
              <CardDescription>Track active windows locally on this PC.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Background monitor"
              checked={monitorSettings.enabled}
              disabled={savingMonitor}
              onToggle={() => onUpdateMonitor({ enabled: !monitorSettings.enabled })}
            />
          </CardRow>

          <CardRow>
            <div className="space-y-0.5">
              <CardTitle>Visual screenshots</CardTitle>
              <CardDescription>Keep the latest capture in memory only.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Visual screenshots"
              checked={monitorSettings.captureScreenshots}
              disabled={savingMonitor}
              onToggle={() =>
                onUpdateMonitor({
                  captureScreenshots: !monitorSettings.captureScreenshots,
                })
              }
            />
          </CardRow>

          <CardRow>
            <div className="space-y-0.5">
              <CardTitle>Share screen context</CardTitle>
              <CardDescription>Include active window context in chat prompts.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Share screen context"
              checked={monitorSettings.includeInChat}
              disabled={savingMonitor}
              onToggle={() =>
                onUpdateMonitor({ includeInChat: !monitorSettings.includeInChat })
              }
            />
          </CardRow>

          <CardRow>
            <div className="space-y-0.5">
              <CardTitle>Device control</CardTitle>
              <CardDescription>Allow /control-device desktop actions.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Device control"
              checked={monitorSettings.allowAppControl !== false}
              disabled={savingMonitor}
              onToggle={() =>
                onUpdateMonitor({
                  allowAppControl: monitorSettings.allowAppControl === false,
                })
              }
            />
          </CardRow>

          <CardRow>
            <div className="space-y-0.5">
              <CardTitle>Error assistant</CardTitle>
              <CardDescription>Show a quiet toast when window errors appear.</CardDescription>
            </div>
            <SettingsSwitch
              ariaLabel="Error assistant"
              checked={Boolean(monitorSettings.ambientAssistant)}
              disabled={savingMonitor}
              onToggle={() =>
                onUpdateMonitor({
                  ambientAssistant: !monitorSettings.ambientAssistant,
                })
              }
            />
          </CardRow>

          <CardRow className="flex-wrap sm:flex-nowrap">
            <div className="space-y-0.5">
              <CardTitle className="flex items-center gap-2">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    cdpStatus?.connected ? "bg-positive" : "bg-muted-foreground"
                  )}
                />
                <span>Browser CDP</span>
              </CardTitle>
              <CardDescription>
                {cdpStatus?.connected
                  ? `${cdpStatus.browser || "Browser"} · ${cdpStatus.tabCount} tabs connected`
                  : "Background tab control on port 9222."}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={cdpStatus?.connected ? "outline" : "secondary"}
                disabled={enablingCdp}
                onClick={() => onEnableBrowserCdp("brave")}
                className="text-xs"
              >
                {enablingCdp && <Loader2 className="size-3.5 animate-spin" />}
                <span>{cdpStatus?.connected ? "Reconnect Brave" : "Brave"}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={enablingCdp}
                onClick={() => onEnableBrowserCdp("chrome")}
                className="text-xs"
              >
                <span>Chrome</span>
              </Button>
            </div>
          </CardRow>

          <CardRow className="flex-wrap sm:flex-nowrap">
            <CardTitle>Capture interval</CardTitle>
            <div className="inline-flex gap-1.5">
              {CAPTURE_INTERVALS.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  disabled={savingMonitor}
                  onClick={() => onUpdateMonitor({ intervalSec: sec })}
                  className={cn(
                    "min-h-11 min-w-11 rounded-lg border px-3 font-mono text-xs transition-colors",
                    monitorSettings.intervalSec === sec
                      ? "border-foreground bg-secondary font-medium text-foreground"
                      : "border-input text-muted-foreground hover:border-control-border-hover hover:text-foreground"
                  )}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </CardRow>
        </Card>
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <CardSectionHeading>Snapshots</CardSectionHeading>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={capturingNow}
              onClick={onCaptureNow}
              className="gap-1.5 text-xs"
            >
              {capturingNow ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Camera className="size-3.5" />
              )}
              <span>Capture</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={monitorHistory.length === 0 && !latestVisual}
              onClick={onClearHistory}
              className="gap-1.5 text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
              <span>Clear</span>
            </Button>
          </div>
        </div>

        {latestVisual?.screenshotDataUrl && (
          <Card className="overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={latestVisual.screenshotDataUrl}
              alt="Latest snapshot"
              className="max-h-48 w-full object-cover"
            />
            <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
              <span className="truncate font-medium text-foreground">
                {latestVisual.activeApp}
                {latestVisual.activeTitle ? ` · ${latestVisual.activeTitle}` : ""}
              </span>
              <span className="shrink-0 font-mono text-xs">
                {latestVisual.capturedAt.slice(11, 19)}
              </span>
            </div>
          </Card>
        )}

        {monitorHistory.length > 0 && (
          <Card className="max-h-40 divide-y divide-border overflow-y-auto">
            {monitorHistory.slice(0, 8).map((item) => (
              <div
                key={item.id}
                className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-xs"
              >
                <span className="truncate text-text-secondary">
                  <span className="font-medium text-foreground">{item.activeApp}</span>
                  {item.activeTitle ? ` · ${item.activeTitle}` : ""}
                </span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {item.capturedAt.slice(11, 19)}
                </span>
              </div>
            ))}
          </Card>
        )}
      </section>
    </motion.div>
  );
}
