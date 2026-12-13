import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { spawn } from "node:child_process";
import { z } from "zod";
import { createDesktopHandoff, pollDesktopHandoff } from "@/lib/desktop-auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { getTrustedOrigin, verifySameOriginMutation } from "@/lib/request-security";

const startSchema = z.object({
  provider: z.enum(["google", "github"]),
  openBrowser: z.boolean().optional(),
});

const reopenSchema = z.object({
  action: z.literal("open"),
  url: z.string().url().max(1000),
});

function normalizeAllowedLocalAuthUrl(target: string, expectedOrigin: string): string | null {
  try {
    const parsed = new URL(target);
    const expected = new URL(expectedOrigin);
    if (parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return null;
    const targetPort = parsed.port || "80";
    const expectedPort = expected.port || "80";
    if (targetPort !== expectedPort) return null;
    if (parsed.pathname !== "/auth/desktop-start") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function openSystemBrowser(url: string, expectedOrigin: string): boolean {
  const safeHref = normalizeAllowedLocalAuthUrl(url, expectedOrigin);
  if (!safeHref) return false;
  try {
    if (process.platform === "win32") {
      // Pass validated URL out-of-band via env var — zero shell string interpolation
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          "Start-Process -FilePath $env:BITTER_AUTH_URL",
        ],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: { ...process.env, BITTER_AUTH_URL: safeHref },
        }
      );
      child.unref();
      return true;
    }
    const bin = process.platform === "darwin" ? "open" : "xdg-open";
    const child = spawn(bin, ["--", safeHref], { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const csrf = verifySameOriginMutation(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }

  const origin = getTrustedOrigin(request);
  const body = await request.json().catch(() => null);

  const reopen = reopenSchema.safeParse(body);
  if (reopen.success) {
    const safeUrl = normalizeAllowedLocalAuthUrl(reopen.data.url, origin);
    if (!safeUrl) {
      return NextResponse.json({ error: "Not allowed" }, { status: 403 });
    }
    const opened = openSystemBrowser(safeUrl, origin);
    return NextResponse.json({ opened });
  }

  const parsed = startSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
  }

  const id = randomBytes(24).toString("hex");
  createDesktopHandoff(id);

  const startUrl = `${origin}/auth/desktop-start?id=${encodeURIComponent(id)}&provider=${parsed.data.provider}`;

  let openedByServer = false;
  if (parsed.data.openBrowser) {
    openedByServer = openSystemBrowser(startUrl, origin);
  }

  return NextResponse.json({ id, startUrl, openedByServer });
}

export async function GET(request: Request) {
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id || !/^[a-f0-9]{48}$/.test(id)) {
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
