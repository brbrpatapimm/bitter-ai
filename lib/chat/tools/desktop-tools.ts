import { captureDesktopSnapshot, getMonitorSnapshotState } from "@/lib/screen-monitor";
import { inspectAppUi } from "@/lib/app-automation";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleInspectAppUi(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    controlDeviceAuthorized,
    send,
    chatMessages,
    call,
    args,
    computerUseGuard,
   } = context;
  if (!controlDeviceAuthorized) {
    send("tool_call", {
      name: "inspect_app_ui",
      path: "Locked (requires /control-device)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "UI & device inspection is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
      }),
    });
  } else {
    const targetApp = String(args.app ?? "").trim();
    const search =
      typeof args.search === "string" && args.search.trim()
        ? args.search.trim()
        : undefined;
    const tabMatch =
      typeof args.tab_match === "string" && args.tab_match.trim()
        ? args.tab_match.trim()
        : undefined;
    const uiGuard = computerUseGuard.checkAndRecord(
      "inspect_app_ui",
      {
        targetApp,
        search,
        tabMatch,
      },
      { readOnly: true }
    );
    if (!uiGuard.allowed) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blockedByGuard: true,
          error: uiGuard.reason,
        }),
      });
    } else {
      send("tool_call", {
        name: "inspect_app_ui",
        path: search ? `${targetApp} (${search})` : targetApp || "Active app",
      });
      const uiRes = await inspectAppUi(targetApp, search, 45, tabMatch);
      // Use compact text summary when CDP DOM snapshot is available (~70% fewer tokens!)
      const leanUiPayload =
        uiRes.ok && uiRes.summary
          ? {
              ok: true,
              method: uiRes.method,
              app: uiRes.app,
              url: uiRes.url,
              title: uiRes.title,
              totalMatched: uiRes.totalMatched,
              elementsSummary: uiRes.summary,
            }
          : uiRes;
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(leanUiPayload),
      });
    }
  }
}

export async function handleGetScreenActivity(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { controlDeviceAuthorized, send, chatMessages, call } = context;
  const state = getMonitorSnapshotState();
  if (!controlDeviceAuthorized && !state.settings.enabled) {
    send("tool_call", {
      name: "get_screen_activity",
      path: "Locked (screen monitor disabled)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "Screen activity access is disabled unless Screen Monitor is enabled or /control-device is authorized.",
      }),
    });
    return;
  }
  send("tool_call", {
    name: "get_screen_activity",
    path: "Active Windows",
  });
  const liveSnap = await captureDesktopSnapshot({
    includeScreenshot: false,
    recordInHistory: true,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      monitorEnabled: state.settings.enabled,
      activeApp: liveSnap.activeApp,
      activeTitle: liveSnap.activeTitle,
      openWindows: liveSnap.openWindows,
      recentTimeline: state.history.slice(0, 10).map((h) => ({
        at: h.capturedAt,
        app: h.activeApp,
        title: h.activeTitle,
      })),
    }),
  });
}
