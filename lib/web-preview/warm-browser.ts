import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export interface WarmPreviewBrowserState {
  exe: string;
  port: number;
  child: ChildProcess;
  profileDir: string;
  activeTabs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const WARM_BROWSER_GLOBAL_KEY = "__bitterWarmPreviewBrowser__";
const WARM_BROWSER_IDLE_MS = 10 * 60_000;

function getWarmBrowserSlot(): {
  state: WarmPreviewBrowserState | null;
  starting: Promise<WarmPreviewBrowserState> | null;
} {
  const g = globalThis as unknown as Record<
    string,
    { state: WarmPreviewBrowserState | null; starting: Promise<WarmPreviewBrowserState> | null } | undefined
  >;
  if (!g[WARM_BROWSER_GLOBAL_KEY]) {
    g[WARM_BROWSER_GLOBAL_KEY] = { state: null, starting: null };
  }
  return g[WARM_BROWSER_GLOBAL_KEY]!;
}

export function shutdownWarmBrowser(st: WarmPreviewBrowserState): void {
  if (st.idleTimer) {
    clearTimeout(st.idleTimer);
    st.idleTimer = null;
  }
  const slot = getWarmBrowserSlot();
  if (slot.state === st) slot.state = null;

  if (process.platform === "win32" && typeof st.child.pid === "number" && st.child.pid > 0) {
    try {
      spawnSync("taskkill", ["/PID", String(st.child.pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      // fallback below
    }
  }
  try {
    st.child.kill("SIGKILL");
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      fs.rmSync(st.profileDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }, 400);
}

export function scheduleWarmBrowserIdleShutdown(st: WarmPreviewBrowserState): void {
  if (st.idleTimer) clearTimeout(st.idleTimer);
  st.idleTimer = setTimeout(() => {
    if (st.activeTabs <= 0) shutdownWarmBrowser(st);
  }, WARM_BROWSER_IDLE_MS);
  st.idleTimer.unref?.();
}

async function isWarmBrowserAlive(port: number): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

async function launchWarmBrowserProcess(
  exe: string,
  slot: { state: WarmPreviewBrowserState | null; starting: Promise<WarmPreviewBrowserState> | null }
): Promise<WarmPreviewBrowserState> {
  const port = 19300 + Math.floor(Math.random() * 600);
  const profileDir = path.join(
    os.tmpdir(),
    `bitter_preview_warm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  fs.mkdirSync(profileDir, { recursive: true });

  const child = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--mute-audio",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true }
  );

  let ready = false;
  for (let attempt = 0; attempt < 45; attempt++) {
    await new Promise((r) => setTimeout(r, 120));
    if (await isWarmBrowserAlive(port)) {
      ready = true;
      break;
    }
  }
  if (!ready) {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw new Error("Headless browser failed to expose CDP debugger port within timeout.");
  }

  const st: WarmPreviewBrowserState = { exe, port, child, profileDir, activeTabs: 0, idleTimer: null };
  child.unref();
  process.once("exit", () => shutdownWarmBrowser(st));
  child.on("exit", () => {
    if (slot.state === st) slot.state = null;
  });
  slot.state = st;
  return st;
}

export async function acquireWarmChromiumBrowser(exe: string): Promise<WarmPreviewBrowserState> {
  const slot = getWarmBrowserSlot();
  if (slot.state && slot.state.exe === exe && !slot.state.child.killed) {
    if (await isWarmBrowserAlive(slot.state.port)) {
      if (slot.state.idleTimer) {
        clearTimeout(slot.state.idleTimer);
        slot.state.idleTimer = null;
      }
      slot.state.activeTabs += 1;
      return slot.state;
    }
    shutdownWarmBrowser(slot.state);
  }

  if (slot.starting) {
    const st = await slot.starting;
    st.activeTabs += 1;
    return st;
  }

  slot.starting = launchWarmBrowserProcess(exe, slot);
  try {
    const st = await slot.starting;
    st.activeTabs += 1;
    return st;
  } finally {
    slot.starting = null;
  }
}

export async function openWarmPreviewTab(port: number): Promise<{ id: string; wsUrl: string }> {
  for (const method of ["PUT", "GET"] as const) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
        method,
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const tab = (await res.json()) as { id?: string; webSocketDebuggerUrl?: string };
        if (tab.id && tab.webSocketDebuggerUrl) {
          return { id: tab.id, wsUrl: tab.webSocketDebuggerUrl };
        }
      }
    } catch {
      // try fallback
    }
  }
  const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (listRes.ok) {
    const list = (await listRes.json()) as Array<{ id?: string; type?: string; webSocketDebuggerUrl?: string }>;
    const page = list.find((item) => item.type === "page" && item.id && item.webSocketDebuggerUrl);
    if (page?.id && page.webSocketDebuggerUrl) {
      return { id: page.id, wsUrl: page.webSocketDebuggerUrl };
    }
  }
  throw new Error("Failed to open CDP tab in warm headless browser.");
}

export async function closeWarmPreviewTab(port: number, tabId: string): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(tabId)}`, {
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // ignore close errors
  }
}
