import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { buildSanitizedChildEnv } from "@/lib/local-fs";

export interface DevServerPublicInfo {
  serverId: string;
  pid: number | null;
  command: string;
  cwd: string;
  url: string | null;
  running: boolean;
  ready: boolean;
  exitCode: number | null;
  startedAt: string;
  lastActivityAt: string;
}

interface ManagedDevServer {
  info: DevServerPublicInfo;
  child: ChildProcess;
  logs: string[];
  stdoutDetectedUrl: boolean;
}

const MAX_LOG_LINES = 160;
const MAX_ACTIVE_SERVERS = 4;
const IDLE_TTL_MS = 20 * 60_000;

const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})(?:\/[^\s"'`<>)]*)?/i;

const globalRegistryKey = "__bitterManagedDevServers__";
const globalExitHookKey = "__bitterManagedDevServersExitHooked__";

function getRegistry(): Map<string, ManagedDevServer> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g[globalRegistryKey]) {
    g[globalRegistryKey] = new Map<string, ManagedDevServer>();
  }
  if (!g[globalExitHookKey]) {
    g[globalExitHookKey] = true;
    process.once("exit", () => {
      try {
        stopAllDevServers();
      } catch {
        // Ignore teardown errors on exit
      }
    });
  }
  return g[globalRegistryKey] as Map<string, ManagedDevServer>;
}

function killProcessTree(pid: number | null, child: ChildProcess): void {
  if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 4000,
      });
    } catch {
      // Fallback below
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited
  }
}

function pruneIdleOrDeadServers(): void {
  const reg = getRegistry();
  const now = Date.now();
  for (const [id, entry] of Array.from(reg.entries())) {
    const lastMs = Date.parse(entry.info.lastActivityAt) || 0;
    if (entry.info.running && now - lastMs > IDLE_TTL_MS) {
      killProcessTree(entry.info.pid, entry.child);
      entry.info.running = false;
      reg.delete(id);
    } else if (!entry.info.running && now - lastMs > 5 * 60_000) {
      reg.delete(id);
    }
  }
}

function appendLogChunk(entry: ManagedDevServer, chunk: string): void {
  const clean = chunk.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
  const lines = clean.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    entry.logs.push(line.slice(0, 500));
    if (entry.logs.length > MAX_LOG_LINES) {
      entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES);
    }
    if (!entry.stdoutDetectedUrl) {
      const m = LOCAL_URL_RE.exec(line);
      if (m) {
        entry.info.url = m[0].replace(/0\.0\.0\.0|\[::1\]/, "127.0.0.1");
        entry.stdoutDetectedUrl = true;
      }
    }
  }
  entry.info.lastActivityAt = new Date().toISOString();
}

async function probeHttpReady(url: string, timeoutMs = 1200): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", signal: ctrl.signal });
    return res.status >= 100 && res.status < 600;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface StartDevServerResult {
  ok: boolean;
  serverId?: string;
  pid?: number | null;
  url?: string | null;
  ready?: boolean;
  running?: boolean;
  exitCode?: number | null;
  logsTail?: string[];
  error?: string;
}

/**
 * Starts a non-blocking background dev server (e.g. `npm run dev`, `npx vite`, `python -m http.server 4173`)
 * in the workspace, waits briefly until it starts listening on localhost, and returns the live URL
 * so the agent can immediately inspect it via `preview_web` and later shut it down cleanly.
 */
export async function startDevServer(options: {
  command: string;
  cwd: string;
  port?: number;
  readyUrl?: string;
  waitMs?: number;
}): Promise<StartDevServerResult> {
  pruneIdleOrDeadServers();

  const command = (options.command || "").trim();
  const cwd = path.resolve(options.cwd || process.cwd());
  if (!command) {
    return { ok: false, error: "Dev server command is required." };
  }
  if (!fs.existsSync(cwd)) {
    return { ok: false, error: `Working directory does not exist: ${cwd}` };
  }

  const policy = evaluateLocalCommandPolicy(command);
  if (!policy.allowed) {
    return { ok: false, error: policy.reason || "Command blocked by local safety policy." };
  }

  const reg = getRegistry();
  const activeCount = Array.from(reg.values()).filter((e) => e.info.running).length;
  if (activeCount >= MAX_ACTIVE_SERVERS) {
    return {
      ok: false,
      error: `Maximum of ${MAX_ACTIVE_SERVERS} background dev servers reached. Stop an existing server via manage_dev_server(action='stop', server_id=...) first.`,
    };
  }

  const requestedPort =
    typeof options.port === "number" && Number.isFinite(options.port)
      ? Math.floor(options.port)
      : null;
  const targetsReservedBitterPort =
    requestedPort === 3000 ||
    (options.readyUrl && /:(?:3000)(?:\/|$)/i.test(options.readyUrl.trim())) ||
    /(?:--port|-p)\s+3000\b|\bPORT=3000\b/i.test(command);
  if (targetsReservedBitterPort) {
    return {
      ok: false,
      error:
        "Port 3000 is reserved by Bitter AI's own desktop server. Start your dev server on a free port instead (e.g. 3456, 4173, 5173, or 8080).",
    };
  }

  const explicitUrl =
    options.readyUrl && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/i.test(options.readyUrl.trim())
      ? options.readyUrl.trim()
      : requestedPort !== null && requestedPort >= 1024 && requestedPort <= 65535
        ? `http://127.0.0.1:${requestedPort}`
        : null;

  const devServerEnv = buildSanitizedChildEnv(
    requestedPort !== null && requestedPort >= 1024 && requestedPort <= 65535
      ? { PORT: String(requestedPort) }
      : undefined
  );

  // Detect whether explicitUrl is already occupied by an unrelated server before spawning
  const portAlreadyOccupied = explicitUrl ? await probeHttpReady(explicitUrl, 400) : false;

  const serverId = `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const child =
    process.platform === "win32"
      ? spawn("powershell.exe", ["-NoProfile", "-Command", command], {
          cwd,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: devServerEnv,
        })
      : spawn("sh", ["-c", command], {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: devServerEnv,
        });

  const nowIso = new Date().toISOString();
  const entry: ManagedDevServer = {
    info: {
      serverId,
      pid: child.pid ?? null,
      command,
      cwd,
      url: portAlreadyOccupied ? null : explicitUrl,
      running: true,
      ready: false,
      exitCode: null,
      startedAt: nowIso,
      lastActivityAt: nowIso,
    },
    child,
    logs: [],
    stdoutDetectedUrl: false,
  };
  reg.set(serverId, entry);

  child.stdout?.on("data", (buf: Buffer) => appendLogChunk(entry, buf.toString("utf8")));
  child.stderr?.on("data", (buf: Buffer) => appendLogChunk(entry, buf.toString("utf8")));
  child.on("exit", (code) => {
    entry.info.running = false;
    entry.info.exitCode = typeof code === "number" ? code : 0;
    entry.info.lastActivityAt = new Date().toISOString();
  });
  child.on("error", (err) => {
    appendLogChunk(entry, `spawn error: ${err.message}`);
    entry.info.running = false;
    entry.info.exitCode = 1;
  });

  const waitMs = Math.max(1500, Math.min(30_000, Number(options.waitMs) || 14_000));
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!entry.info.running) {
      break;
    }
    const probeTarget = entry.info.url;
    if (probeTarget && (await probeHttpReady(probeTarget, 900))) {
      entry.info.ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  return {
    ok: entry.info.running || entry.info.ready,
    serverId: entry.info.serverId,
    pid: entry.info.pid,
    url: entry.info.url,
    ready: entry.info.ready,
    running: entry.info.running,
    exitCode: entry.info.exitCode,
    logsTail: entry.logs.slice(-30),
    ...(!entry.info.running
      ? {
          error: `Dev server exited early with code ${entry.info.exitCode ?? 1}. Inspect logsTail above.`,
        }
      : {}),
  };
}

export function listDevServers(): DevServerPublicInfo[] {
  pruneIdleOrDeadServers();
  return Array.from(getRegistry().values()).map((e) => ({ ...e.info }));
}

export function getDevServerLogs(
  serverId: string,
  tailLines = 50
): { ok: boolean; info?: DevServerPublicInfo; logs?: string[]; error?: string } {
  const entry = getRegistry().get(serverId);
  if (!entry) {
    return { ok: false, error: `Unknown dev server id: ${serverId}` };
  }
  entry.info.lastActivityAt = new Date().toISOString();
  const n = Math.max(5, Math.min(MAX_LOG_LINES, Math.floor(tailLines) || 50));
  return {
    ok: true,
    info: { ...entry.info },
    logs: entry.logs.slice(-n),
  };
}

export function stopDevServer(
  serverId: string
): { ok: boolean; serverId: string; stopped: boolean; error?: string } {
  const reg = getRegistry();
  const entry = reg.get(serverId);
  if (!entry) {
    return { ok: false, serverId, stopped: false, error: `Unknown dev server id: ${serverId}` };
  }
  if (entry.info.running) {
    killProcessTree(entry.info.pid, entry.child);
    entry.info.running = false;
  }
  reg.delete(serverId);
  return { ok: true, serverId, stopped: true };
}

export function stopAllDevServers(): number {
  const reg = getRegistry();
  let stopped = 0;
  for (const [id, entry] of Array.from(reg.entries())) {
    if (entry.info.running) {
      killProcessTree(entry.info.pid, entry.child);
      entry.info.running = false;
    }
    reg.delete(id);
    stopped += 1;
  }
  return stopped;
}
