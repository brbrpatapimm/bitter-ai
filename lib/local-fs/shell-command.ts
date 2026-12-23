import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { distillShellOutput } from "@/lib/efficiency-engine";
import {
  getWarmPowerShellManager,
  shouldUseWarmPowerShell,
  shutdownWarmPowerShellWorker,
} from "@/lib/warm-shell";
import { getDefaultLocalCwd, resolveLocalPath } from "@/lib/local-fs/paths";
import {
  HEAVY_COMMAND_TIMEOUT_RE,
  SLOW_GIT_HINT,
  SLOW_GIT_HISTORY_RE,
  buildSanitizedChildEnv,
  detectUnsupportedBashInWindows,
  killCommandProcessTree,
  normalizeWindowsPowerShellCommand,
  resolveAdaptiveCommandTimeoutMs,
} from "@/lib/local-fs/shell-helpers";

export {
  buildSanitizedChildEnv,
  detectUnsupportedBashInWindows,
  killCommandProcessTree,
  normalizeWindowsPowerShellCommand,
  resolveAdaptiveCommandTimeoutMs,
  shutdownWarmPowerShellWorker,
};

export function prewarmLocalShellWorker(): void {
  if (process.platform !== "win32") return;
  getWarmPowerShellManager().prewarm({
    buildEnv: () => buildSanitizedChildEnv(),
    killTree: killCommandProcessTree,
  });
}

function handleBuiltinCdCommand(
  trimmed: string,
  activeDir: string
): { output: string; exitCode: number; cwd: string } | null {
  if (/^cd$/i.test(trimmed)) {
    return { output: activeDir, exitCode: 0, cwd: activeDir };
  }
  const cdMatch = trimmed.match(/^(?:cd|set-location)\s+(.+)$/i);
  if (!cdMatch || /[;&|]/.test(cdMatch[1])) return null;
  const rawTarget = cdMatch[1].replace(/^\/mnt\/([a-zA-Z])\//, (_m, d: string) => `${d.toUpperCase()}:/`);
  const targetPath = resolveLocalPath(rawTarget, activeDir);
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
    return { output: `Active directory: ${targetPath}`, exitCode: 0, cwd: targetPath };
  }
  return { output: `Directory not found: ${cdMatch[1]}`, exitCode: 1, cwd: activeDir };
}

export interface LocalShellCommandResult {
  output: string;
  exitCode: number;
  cwd: string;
  durationMs?: number;
  timedOut?: boolean;
  aborted?: boolean;
  rawOutput?: string;
}

const closedColdProcs = new WeakSet<ReturnType<typeof spawn>>();

function waitForChildExit(
  proc: ReturnType<typeof spawn> | null,
  timeoutMs = 2500
): Promise<void> {
  if (!proc || closedColdProcs.has(proc)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const onDone = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      proc.removeListener("close", onDone);
      proc.removeListener("error", onDone);
      resolve();
    };
    const t = setTimeout(onDone, timeoutMs);
    t.unref?.();
    proc.once("close", onDone);
    proc.once("error", onDone);
    if (
      (proc.exitCode !== null || proc.signalCode !== null) &&
      (!proc.stdout || proc.stdout.destroyed) &&
      (!proc.stderr || proc.stderr.destroyed)
    ) {
      onDone();
    }
  });
}

function runColdShellProcess(opts: {
  trimmed: string;
  effectiveCmd: string;
  activeDir: string;
  timeoutMs: number;
  isWin: boolean;
  signal?: AbortSignal;
}): Promise<LocalShellCommandResult> {
  const { trimmed, effectiveCmd, activeDir, timeoutMs, isWin, signal } = opts;
  const startedAt = Date.now();
  const utf8PrefixedCmd = isWin
    ? `$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${effectiveCmd}`
    : effectiveCmd;
  const bin = isWin ? "powershell.exe" : "sh";
  const args = isWin ? ["-NoProfile", "-NonInteractive", "-Command", utf8PrefixedCmd] : ["-c", utf8PrefixedCmd];
  const childEnv = buildSanitizedChildEnv();

  return new Promise((resolve) => {
    const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let proc: ReturnType<typeof spawn> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (
      output: string,
      exitCode: number,
      meta?: { timedOut?: boolean; aborted?: boolean; rawOutput?: string; waitForProc?: boolean }
    ) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const emit = () => {
        resolve({
          output,
          exitCode,
          cwd: activeDir,
          durationMs: Date.now() - startedAt,
          timedOut: Boolean(meta?.timedOut),
          aborted: Boolean(meta?.aborted),
          ...(meta?.rawOutput !== undefined ? { rawOutput: meta.rawOutput } : {}),
        });
      };
      if (meta?.waitForProc && proc) {
        void waitForChildExit(proc).then(emit);
      } else {
        emit();
      }
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      if (proc) {
        killCommandProcessTree(proc.pid, proc);
        try {
          proc.stdout?.destroy();
          proc.stderr?.destroy();
        } catch {
          // ignore
        }
      }
      const partial = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
      finish(
        partial
          ? `${partial.slice(0, 12_000)}\n... (command aborted by user; child process tree terminated cleanly)`
          : "Command aborted by user (child process tree terminated cleanly).",
        130,
        { aborted: true, rawOutput: partial, waitForProc: true }
      );
    };

    if (signal?.aborted) {
      finish("Command aborted by user.", 130, { aborted: true });
      return;
    }

    try {
      proc = spawn(bin, args, { cwd: activeDir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: childEnv });
    } catch (err) {
      finish(err instanceof Error ? err.message : "Failed to spawn command", 1);
      return;
    }

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      timedOut = true;
      if (proc) {
        killCommandProcessTree(proc.pid, proc);
        try {
          proc.stdout?.destroy();
          proc.stderr?.destroy();
        } catch {
          // ignore
        }
      }
      const secs = Math.round(timeoutMs / 1000);
      const hint = SLOW_GIT_HISTORY_RE.test(trimmed) ? SLOW_GIT_HINT : "";
      const partial = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
      finish(
        partial
          ? `${partial.slice(0, 24_000)}\n... (command timed out after ${secs}s; child process tree terminated cleanly)${hint}`
          : `Command timed out after ${secs}s (child process tree terminated cleanly).${hint}`,
        124,
        { timedOut: true, rawOutput: partial, waitForProc: true }
      );
    }, timeoutMs);

    proc.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE_BYTES) stdout += chunk.toString("utf8");
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE_BYTES) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => {
      if (!aborted) finish(err.message || "Failed to run command", 1);
    });
    proc.on("close", (code) => {
      if (proc) closedColdProcs.add(proc);
      if (timedOut || aborted) return;
      const exitCode = typeof code === "number" ? code : 0;
      const rawCombined = [stdout.trim() ? stdout.trimEnd() : "", stderr.trim() ? stderr.trimEnd() : ""]
        .filter(Boolean)
        .join("\n");
      const combined = rawCombined
        ? distillShellOutput(rawCombined, { exitCode, maxChars: 18_000 }) || "(completed with no output)"
        : "(completed with no output)";
      finish(combined, exitCode, { rawOutput: rawCombined });
    });
  });
}

export async function executeLocalShellCommand(
  command: string,
  cwd: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<LocalShellCommandResult> {
  const trimmed = command.trim();
  const activeDir = cwd && fs.existsSync(cwd) ? cwd : getDefaultLocalCwd();

  if (options?.signal?.aborted) {
    return { output: "Command aborted by user.", exitCode: 130, cwd: activeDir };
  }
  if (!trimmed) {
    return { output: "Command is empty.", exitCode: 1, cwd: activeDir };
  }

  const cdResult = handleBuiltinCdCommand(trimmed, activeDir);
  if (cdResult) return cdResult;

  const isWin = process.platform === "win32";
  if (isWin) {
    const bashErr = detectUnsupportedBashInWindows(trimmed);
    if (bashErr) return { output: bashErr, exitCode: 1, cwd: activeDir };
  }

  const effectiveCmd = isWin ? normalizeWindowsPowerShellCommand(trimmed) : trimmed;
  const timeoutMs = resolveAdaptiveCommandTimeoutMs(trimmed, options?.timeoutMs);

  if (isWin && shouldUseWarmPowerShell(effectiveCmd) && !HEAVY_COMMAND_TIMEOUT_RE.test(trimmed)) {
    const warmRes = await getWarmPowerShellManager().tryRun({
      command: effectiveCmd,
      cwd: activeDir,
      timeoutMs,
      signal: options?.signal,
      slowGitHint: SLOW_GIT_HISTORY_RE.test(trimmed) ? SLOW_GIT_HINT : "",
      deps: { buildEnv: () => buildSanitizedChildEnv(), killTree: killCommandProcessTree },
    });
    if (warmRes) {
      return {
        output: warmRes.output,
        exitCode: warmRes.exitCode,
        cwd: warmRes.cwd,
        durationMs: warmRes.durationMs,
        timedOut: warmRes.timedOut,
        aborted: warmRes.aborted,
        ...(warmRes.rawOutput !== undefined ? { rawOutput: warmRes.rawOutput } : {}),
      };
    }
  }

  if (options?.signal?.aborted) {
    return { output: "Command aborted by user.", exitCode: 130, cwd: activeDir, aborted: true };
  }

  return await runColdShellProcess({
    trimmed,
    effectiveCmd,
    activeDir,
    timeoutMs,
    isWin,
    signal: options?.signal,
  });
}
