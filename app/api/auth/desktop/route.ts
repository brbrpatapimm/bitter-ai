import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { spawn } from "node:child_process";
import { z } from "zod";
import { createDesktopHandoff, pollDesktopHandoff } from "@/lib/desktop-auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

const startSchema = z.object({
  provider: z.enum(["google", "github"]),
  openBrowser: z.boolean().optional(),
});

const reopenSchema = z.object({
  action: z.literal("open"),
  url: z.string().url(),
});

function isAllowedLocalAuthUrl(target: string): boolean {
  return (
    target.startsWith("http://localhost:") ||
    target.startsWith("http://127.0.0.1:")
  );
}

function openSystemBrowser(url: string): boolean {
  if (!isAllowedLocalAuthUrl(url)) return false;
  try {
    if (process.platform === "win32") {
      const escaped = url.replace(/'/g, "''");
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          `Start-Process '${escaped}'`,
        ],
        { detached: true, stdio: "ignore", windowsHide: true }
      );
      child.unref();
      return true;
    }
    const bin = process.platform === "darwin" ? "open" : "xdg-open";
    const child = spawn(bin, [url], { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function getLocalOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "http";
  if (host && !host.startsWith("0.0.0.0")) {
    return `${proto}://${host}`;
  }
  return url.origin.replace("0.0.0.0", "localhost");
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);

  const reopen = reopenSchema.safeParse(body);
  if (reopen.success) {
    if (!isLocalDesktopRuntime() || !isAllowedLocalAuthUrl(reopen.data.url)) {
      return NextResponse.json({ error: "Not allowed" }, { status: 403 });
    }
    const opened = openSystemBrowser(reopen.data.url);
    return NextResponse.json({ opened });
  }

  const parsed = startSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
  }

  const id = randomBytes(24).toString("hex");
  createDesktopHandoff(id);

  const origin = getLocalOrigin(request);
  const startUrl = `${origin}/auth/desktop-start?id=${encodeURIComponent(id)}&provider=${parsed.data.provider}`;

  let openedByServer = false;
  if (parsed.data.openBrowser && isLocalDesktopRuntime()) {
    openedByServer = openSystemBrowser(startUrl);
  }

  return NextResponse.json({ id, startUrl, openedByServer });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ status: "expired" }, { status: 400 });
  }

  const slot = pollDesktopHandoff(id);
  if (!slot) {
    return NextResponse.json({ status: "expired" });
  }

  if (slot.status === "ready") {
    return NextResponse.json({
      status: "ready",
      access_token: slot.accessToken,
      refresh_token: slot.refreshToken,
    });
  }

  if (slot.status === "error") {
    return NextResponse.json({
      status: "error",
      error: slot.error || "Authentication failed",
    });
  }

  return NextResponse.json({ status: "pending" });
}
