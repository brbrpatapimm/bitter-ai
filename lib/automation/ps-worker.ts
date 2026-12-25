import "server-only";

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  captureDesktopSnapshot,
  type OpenWindowInfo,
  type ScreenActivityEntry,
} from "@/lib/screen-monitor";
import { buildPersistentWorkerScript, getWorkerScriptPath } from "./ps-script-builder";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import type { WorkerCaptureResponse } from "./types";

interface PendingRequest {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Persistent warm STA PowerShell worker that loads UIAutomation + Win32 DLL ONCE
 * and serves all subsequent inspect / control / capture commands over stdin/stdout JSON-Base64.
 */
class PersistentPowerShellWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private lineBuffer = "";
  private pending = new Map<string, PendingRequest>();
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.shutdown();
    }, 5 * 60_000);
    this.idleTimer.unref?.();
  }

  private resolvePendingResponse(line: string): void {
    const rest = line.slice("__BITTER_RES__".length);
    const sep = rest.indexOf("__");
    if (sep <= 0) return;
    const id = rest.slice(0, sep);
    const b64 = rest.slice(sep + 2);
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    clearTimeout(waiter.timer);
    try {
      const decoded = Buffer.from(b64, "base64").toString("utf8");
      waiter.resolve(JSON.parse(decoded));
    } catch (err) {
      waiter.reject(
        err instanceof Error ? err : new Error("Failed to parse desktop worker response")
      );
    }
  }

  private ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }

    const scriptPath = getWorkerScriptPath();
    fs.writeFileSync(scriptPath, "\uFEFF" + buildPersistentWorkerScript(), "utf8");

    const proc = spawn(
      "powershell.exe",
      [
        "-STA",
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
      ],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );

    this.proc = proc;
    this.lineBuffer = "";

    let resolveReady: (() => void) | null = null;
    let rejectReady: ((err: Error) => void) | null = null;

    const readyTimer = setTimeout(() => {
      if (rejectReady) {
        const err = new Error("Persistent desktop worker timed out during startup");
        rejectReady(err);
        resolveReady = null;
        rejectReady = null;
        this.shutdown();
      }
    }, 12_000);

    this.readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    proc.stdout.on("data", (chunk: Buffer) => {
      this.lineBuffer += chunk.toString("utf8");
      let nl = this.lineBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.lineBuffer.slice(0, nl).replace(/\r$/, "").trim();
        this.lineBuffer = this.lineBuffer.slice(nl + 1);
        nl = this.lineBuffer.indexOf("\n");

        if (!line) continue;
        if (line === "__BITTER_WORKER_READY__") {
          clearTimeout(readyTimer);
          if (resolveReady) {
            resolveReady();
            resolveReady = null;
            rejectReady = null;
          }
          continue;
        }
        if (line.startsWith("__BITTER_RES__")) {
          this.resolvePendingResponse(line);
        }
      }
    });

    const handleExit = (reason: string) => {
      clearTimeout(readyTimer);
      if (rejectReady) {
        rejectReady(new Error(reason));
        resolveReady = null;
        rejectReady = null;
      }
      for (const [, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(reason));
      }
      this.pending.clear();
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
    };

    proc.stdin.on("error", (err) => handleExit(`Desktop worker stdin error: ${err.message}`));
    proc.stderr?.on("error", () => {});
    proc.on("error", (err) => handleExit(`Desktop worker error: ${err.message}`));
    proc.on("exit", (code) => handleExit(`Desktop worker exited (code ${code ?? "null"})`));

    return this.readyPromise;
  }

  public warmup(): void {
    void this.ensureStarted().catch((err) => {
      reportSwallowedError("desktop_ps_worker", "warmup", err);
    });
  }

  public call<T>(
    kind: "inspect" | "control" | "capture",
    payload: unknown,
    timeoutMs = 15_000
  ): Promise<T> {
    const run = async (): Promise<T> => {
      await this.ensureStarted();
      this.resetIdleTimer();

      const proc = this.proc;
      if (!proc || proc.killed || !proc.stdin.writable) {
        throw new Error("Desktop worker stdin is not writable");
      }

      const id = randomUUID().slice(0, 12);
      const wireLine =
        Buffer.from(JSON.stringify({ id, kind, payload }), "utf8").toString("base64") + "\n";

      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          this.shutdown();
          reject(new Error(`Desktop automation action timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        this.pending.set(id, {
          resolve: (val) => resolve(val as T),
          reject,
          timer,
        });

        try {
          proc.stdin.write(wireLine, "utf8");
        } catch (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          this.shutdown();
          reject(err instanceof Error ? err : new Error("Failed to write to desktop worker"));
        }
      });
    };

    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  public shutdown() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const p = this.proc;
    this.proc = null;
    this.readyPromise = null;
    if (p && !p.killed) {
      try {
        p.stdin.end();
      } catch {
        // Ignore
      }
      try {
        p.kill();
      } catch {
        // Ignore
      }
    }
  }
}

const globalForWorker = globalThis as unknown as {
  __bitterAppPsWorker?: PersistentPowerShellWorker;
};

export function getPersistentWorker(): PersistentPowerShellWorker {
  if (!globalForWorker.__bitterAppPsWorker) {
    globalForWorker.__bitterAppPsWorker = new PersistentPowerShellWorker();
    process.once("exit", () => {
      globalForWorker.__bitterAppPsWorker?.shutdown();
    });
  }
  return globalForWorker.__bitterAppPsWorker;
}

export function shutdownAppAutomationWorker(): void {
  globalForWorker.__bitterAppPsWorker?.shutdown();
}

export function warmAppAutomationWorker(): void {
  if (process.platform !== "win32") return;
  getPersistentWorker().warmup();
}

function buildCaptureEntry(res: WorkerCaptureResponse): ScreenActivityEntry {
  const normalizedWindows: OpenWindowInfo[] = Array.isArray(res.openWindows)
    ? res.openWindows
    : res.openWindows && typeof res.openWindows === "object"
      ? [res.openWindows]
      : [];
  return {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    capturedAt: new Date().toISOString(),
    activeApp: res.activeApp || "Desktop",
    activeTitle: res.activeTitle || "",
    openWindows: normalizedWindows,
    capturedTarget: res.capturedTarget === "window" ? "window" : "desktop",
    ...(res.matchedApp ? { matchedApp: res.matchedApp } : {}),
    ...(res.width ? { width: res.width } : {}),
    ...(res.height ? { height: res.height } : {}),
    ...(res.originalWidth ? { originalWidth: res.originalWidth } : {}),
    ...(res.originalHeight ? { originalHeight: res.originalHeight } : {}),
    ...(typeof res.windowLeft === "number" ? { windowLeft: res.windowLeft } : {}),
    ...(typeof res.windowTop === "number" ? { windowTop: res.windowTop } : {}),
    screenshotDataUrl: `data:image/jpeg;base64,${res.imageBase64}`,
    ...(res.annotatedBase64
      ? { annotatedDataUrl: `data:image/jpeg;base64,${res.annotatedBase64}` }
      : {}),
  };
}

/**
 * Fast warm-worker screenshot capture (~80-250ms vs ~5000ms cold PowerShell spawn),
 * with transparent fallback to `captureDesktopSnapshot` if unavailable.
 */
export async function captureWindowViaWorker(options?: {
  targetApp?: string;
  annotateGrid?: boolean;
}): Promise<ScreenActivityEntry> {
  if (process.platform === "win32") {
    try {
      const res = await getPersistentWorker().call<WorkerCaptureResponse>(
        "capture",
        {
          targetApp: options?.targetApp || "",
          annotateGrid: Boolean(options?.annotateGrid),
        },
        12_000
      );
      if (res?.ok && res.imageBase64) {
        return buildCaptureEntry(res);
      }
    } catch {
      // Fall back to one-shot snapshot helper below
    }
  }
  return captureDesktopSnapshot({
    includeScreenshot: true,
    recordInHistory: true,
    targetApp: options?.targetApp,
    annotateGrid: options?.annotateGrid,
  });
}
