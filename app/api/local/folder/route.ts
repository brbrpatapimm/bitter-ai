import { NextResponse } from "next/server";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { getDefaultLocalCwd, isLocalDesktopRuntime } from "@/lib/local-fs";

const folderActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("pick"),
    initialDir: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("open"),
    path: z.string().max(500).optional(),
  }),
]);

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = folderActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (parsed.data.action === "open") {
    const raw = parsed.data.path?.trim();
    const target = raw && fs.existsSync(raw) ? raw : getDefaultLocalCwd();
    try {
      if (process.platform === "win32") {
        const child = spawn("explorer.exe", [target], {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      } else {
        const bin = process.platform === "darwin" ? "open" : "xdg-open";
        const child = spawn(bin, [target], { detached: true, stdio: "ignore" });
        child.unref();
      }
      return NextResponse.json({ opened: true, path: target });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to open File Explorer" },
        { status: 500 }
      );
    }
  }

  // Fallback native Windows folder picker via PowerShell STA
  const rawStart = parsed.data.initialDir?.trim();
  const startDir = rawStart && fs.existsSync(rawStart) ? rawStart : getDefaultLocalCwd();

  if (process.platform !== "win32") {
    return NextResponse.json({ path: null });
  }

  const escaped = startDir.replace(/'/g, "''");
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = "Select Workspace Folder"
$dlg.SelectedPath = '${escaped}'
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
}
`;
  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 120_000 }
  );

  const picked = (proc.stdout || "").trim();
  return NextResponse.json({ path: picked || null });
}
