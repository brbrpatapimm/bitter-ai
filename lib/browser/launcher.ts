import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getCdpStatus, invalidateCdpTabsCache, listCdpPageTabs, sleep } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT } from "./types";
import { WA_READ_ACTIVE_HEADER_SCRIPT } from "./whatsapp-scripts";

const execFileAsync = promisify(execFile);

function findBrowserExecutable(browser: "brave" | "chrome" | "edge"): string | null {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
  const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";

  const candidates: Record<"brave" | "chrome" | "edge", string[]> = {
    brave: [
      path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      path.join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    ],
    chrome: [
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
    ],
    edge: [
      path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    ],
  };

  for (const p of candidates[browser]) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

export async function enableBrowserBackgroundControl(
  browser: "brave" | "chrome" | "edge" = "brave",
  port = DEFAULT_CDP_PORT
): Promise<{
  ok: boolean;
  alreadyEnabled?: boolean;
  connected: boolean;
  browser?: string;
  tabCount: number;
  tabs: Array<{ id: string; title: string; url: string }>;
  detail?: string;
  error?: string;
}> {
  const existing = await getCdpStatus(port);
  if (existing.connected) {
    return {
      ok: true,
      alreadyEnabled: true,
      connected: true,
      browser: existing.browser,
      tabCount: existing.tabCount,
      tabs: existing.tabs,
      detail: `Browser Background Control is already active on port ${port} (${existing.tabCount} tabs).`,
    };
  }

  if (process.platform !== "win32") {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: "1-click browser background activation is only supported on Windows.",
    };
  }

  const exePath = findBrowserExecutable(browser);
  if (!exePath) {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: `Could not find installed ${browser}.exe on this computer.`,
    };
  }

  const procName = browser === "edge" ? "msedge" : browser;
  const safeExe = exePath.replace(/'/g, "''");

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$procs = @(Get-Process -Name '${procName}' -ErrorAction SilentlyContinue)
if ($procs.Count -gt 0) {
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() }
  }
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 150
    if (-not (Get-Process -Name '${procName}' -ErrorAction SilentlyContinue)) { break }
  }
  Get-Process -Name '${procName}' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 250
}
Start-Process -FilePath '${safeExe}' -ArgumentList '--remote-debugging-port=${port}', '--remote-allow-origins=*', '--restore-last-session'
`;

  try {
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { timeout: 12_000, windowsHide: true }
    );
  } catch (err) {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: err instanceof Error ? err.message : "Failed to relaunch browser",
    };
  }

  invalidateCdpTabsCache(port);
  for (let i = 0; i < 14; i++) {
    await sleep(500);
    const st = await getCdpStatus(port, true);
    if (st.connected) {
      return {
        ok: true,
        connected: true,
        browser: st.browser,
        tabCount: st.tabCount,
        tabs: st.tabs,
        detail: `${browser} relaunched with Background Control active on port ${port} (${st.tabCount} tabs restored).`,
      };
    }
  }

  return {
    ok: false,
    connected: false,
    tabCount: 0,
    tabs: [],
    error: `${browser} was relaunched, but CDP port ${port} did not respond (some newer Chromium builds restrict debugging on the default profile; Bitter AI will automatically use its verified atomic native fallback instead).`,
  };
}

export async function getCompactLiveBrowserContext(
  port = DEFAULT_CDP_PORT
): Promise<string> {
  const timeoutFallback = new Promise<string>((resolve) => {
    setTimeout(() => resolve(""), 400);
  });

  const fetchSnapshot = async (): Promise<string> => {
    try {
      const tabs = await listCdpPageTabs(port, false);
      if (!tabs || tabs.length === 0) return "";
      const lines = tabs
        .slice(0, 8)
        .map(
          (t, idx) =>
            `- [${idx}] ${(t.title || "(untitled)").slice(0, 80)} | ${t.url.slice(0, 140)}`
        );

      const waTab = tabs.find(
        (t) =>
          t.url.toLowerCase().includes("web.whatsapp.com") ||
          t.title.toLowerCase().includes("whatsapp")
      );
      let waActiveChat = "";
      if (waTab?.webSocketDebuggerUrl) {
        try {
          const session = await CdpSession.acquire(waTab.webSocketDebuggerUrl);
          const hdr = await session.evalJson<string>(WA_READ_ACTIVE_HEADER_SCRIPT);
          if (typeof hdr === "string" && hdr.trim()) waActiveChat = hdr.trim();
        } catch {
          // Ignore transient CDP tab read error
        }
      }

      return [
        "",
        "<live_browser_context>",
        `Open browser tabs (${tabs.length}):`,
        ...lines,
        ...(waActiveChat ? [`Active WhatsApp Web chat header: "${waActiveChat}"`] : []),
        "</live_browser_context>",
      ].join("\n");
    } catch {
      return "";
    }
  };

  return Promise.race([fetchSnapshot(), timeoutFallback]);
}
