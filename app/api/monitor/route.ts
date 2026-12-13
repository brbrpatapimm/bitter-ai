import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  captureDesktopSnapshot,
  clearMonitorHistory,
  detectAmbientScreenHint,
  getMonitorSnapshotState,
  readMonitorSettings,
  writeMonitorSettings,
} from "@/lib/screen-monitor";
import { enableBrowserBackgroundControl, getCdpStatus } from "@/lib/browser-cdp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_settings"),
    enabled: z.boolean().optional(),
    intervalSec: z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(30)]).optional(),
    captureScreenshots: z.boolean().optional(),
    includeInChat: z.boolean().optional(),
    allowAppControl: z.boolean().optional(),
    ambientAssistant: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("capture_now"),
    includeScreenshot: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("tick"),
  }),
  z.object({
    action: z.literal("clear_history"),
  }),
  z.object({
    action: z.literal("enable_browser_cdp"),
    browser: z.enum(["brave", "chrome", "edge"]).optional(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const cdp = await getCdpStatus();
  return NextResponse.json({ ...getMonitorSnapshotState(), cdp });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid monitor request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const data = parsed.data;

  if (data.action === "update_settings") {
    const nextSettings = writeMonitorSettings({
      ...(typeof data.enabled === "boolean" ? { enabled: data.enabled } : {}),
      ...(data.intervalSec !== undefined ? { intervalSec: data.intervalSec } : {}),
      ...(typeof data.captureScreenshots === "boolean"
        ? { captureScreenshots: data.captureScreenshots }
        : {}),
      ...(typeof data.includeInChat === "boolean"
        ? { includeInChat: data.includeInChat }
        : {}),
      ...(typeof data.allowAppControl === "boolean"
        ? { allowAppControl: data.allowAppControl }
        : {}),
      ...(typeof data.ambientAssistant === "boolean"
        ? { ambientAssistant: data.ambientAssistant }
        : {}),
    });

    if (nextSettings.enabled) {
      await captureDesktopSnapshot({
        includeScreenshot: nextSettings.captureScreenshots,
        recordInHistory: true,
      });
    }

    return NextResponse.json(getMonitorSnapshotState());
  }

  if (data.action === "capture_now") {
    const snapshot = await captureDesktopSnapshot({
      includeScreenshot: data.includeScreenshot ?? true,
      recordInHistory: true,
    });
    return NextResponse.json({
      snapshot,
      ...getMonitorSnapshotState(),
    });
  }

  if (data.action === "tick") {
    const settings = readMonitorSettings();
    if (!settings.enabled) {
      return NextResponse.json(getMonitorSnapshotState());
    }
    // Lightweight passive tick: record active window metadata only (avoid spawning GDI screenshot capture every few seconds).
    const snap = await captureDesktopSnapshot({
      includeScreenshot: false,
      recordInHistory: true,
    });
    const ambientHint = detectAmbientScreenHint(snap, settings);
    return NextResponse.json({
      ...getMonitorSnapshotState(),
      ambientHint,
    });
  }

  if (data.action === "clear_history") {
    clearMonitorHistory();
    return NextResponse.json(getMonitorSnapshotState());
  }

  if (data.action === "enable_browser_cdp") {
    const result = await enableBrowserBackgroundControl(data.browser ?? "brave");
    const cdp = await getCdpStatus();
    return NextResponse.json({
      ...getMonitorSnapshotState(),
      cdp,
      cdpActivation: result,
    });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
