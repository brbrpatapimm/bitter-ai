import "server-only";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { distillShellOutput } from "@/lib/efficiency-engine";

export interface WarmShellResult {
  output: string;
  exitCode: number;
  cwd: string;
  warm: boolean;
  durationMs?: number;
  timedOut?: boolean;
  aborted?: boolean;
  rawOutput?: string;
}

export interface WarmShellDependencies {
  buildEnv: () => NodeJS.ProcessEnv;
  killTree: (pid: number | undefined, proc?: { kill: (sig?: NodeJS.Signals) => boolean }) => void;
}

const IDLE_REAP_MS = 5 * 60_000;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const READY_MARKER = "__BITTER_WARM_READY__";

const closedProcesses = new WeakSet<ChildProcess>();

function markProcessClosed(proc: ChildProcess): void {
  closedProcesses.add(proc);
}

function waitForProcessClose(proc: ChildProcess | null, timeoutMs = 3500): Promise<void> {
  if (!proc || closedProcesses.has(proc)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      proc.removeListener("close", finish);
      proc.removeListener("error", finish);
      resolve();
    };
    const t = setTimeout(finish, timeoutMs);
    t.unref?.();
    proc.once("close", finish);
    proc.once("error", finish);
  });
}

// Commands that mutate AppDomain/process-wide state, exit the host shell, or run
// long-lived background builds cleanly bypass the shared warm worker for 100% isolation.
const BYPASS_WARM_SHELL_RE =
  /(?:^|[;&\r\n{}|])\s*exit(?:\s|$|;|\r|\n)|\$env:[A-Za-z_]\w*\s*=|\bAdd-Type\b|\bStart-Process\b|\bStop-Process\s+[^\n]*powershell\b/i;

export function shouldUseWarmPowerShell(command: string): boolean {
  if (process.platform !== "win32") return false;
  if (!command || command.length > 32_000) return false;
  if (BYPASS_WARM_SHELL_RE.test(command)) return false;
  return true;
}

const BOOTSTRAP_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$utf8 = New-Object System.Text.UTF8Encoding($false)",
  "[Console]::InputEncoding = $utf8",
  "[Console]::OutputEncoding = $utf8",
  "$OutputEncoding = $utf8",
  "function global:__bitter_exec([string]$cwdB64, [string]$cmdB64, [string]$id) {",
  "  $__b_code = 0",
  "  $global:LASTEXITCODE = 0",
  "  $Error.Clear()",
  "  $ErrorActionPreference = 'Continue'",
  "  try {",
  "    $__cwd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($cwdB64))",
  "    $__cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($cmdB64))",
  "    Set-Location -LiteralPath $__cwd -ErrorAction Stop",
  "    $__sb = [ScriptBlock]::Create($__cmd)",
  "    & $__sb *>&1 | ForEach-Object {",
  "      if ($_ -is [System.Management.Automation.ErrorRecord]) {",
  "        [Console]::Out.WriteLine($_.ToString())",
  "      } elseif ($null -ne $_) {",
  "        [Console]::Out.WriteLine($_.ToString())",
  "      }",
  "    }",
  "    $__nonNativeErrors = @($Error | Where-Object { $_.FullyQualifiedErrorId -ne 'NativeCommandError' -and $_.FullyQualifiedErrorId -ne 'NativeCommandErrorMessage' })",
  "    if ($null -ne $global:LASTEXITCODE -and [int]$global:LASTEXITCODE -ne 0) {",
  "      $__b_code = [int]$global:LASTEXITCODE",
  "    } elseif ($__nonNativeErrors.Count -gt 0) {",
  "      $__b_code = 1",
  "    } elseif (-not $? -and $Error.Count -eq 0) {",
  "      $__b_code = 1",
  "    }",
  "  } catch {",
  "    [Console]::Out.WriteLine($_.Exception.Message)",
  "    $__b_code = 1",
  "  } finally {",
  "    try { Set-Location -LiteralPath $env:TEMP -ErrorAction SilentlyContinue } catch {}",
  "  }",
  "  [Console]::Out.WriteLine(\"__BITTER_DONE_${id}__:$__b_code\")",
  "  [Console]::Out.Flush()",
  "}",
  `[Console]::Out.WriteLine('${READY_MARKER}')`,
  "[Console]::Out.Flush()",
  "while (($__line = [Console]::In.ReadLine()) -ne $null) {",
  "  if ($__line -eq '__BITTER_QUIT__') { break }",
  "  if ($__line.Trim().Length -gt 0) {",
  "    try { Invoke-Expression $__line } catch { [Console]::Error.WriteLine($_.Exception.Message) }",
  "  }",
  "}",
].join("\n");

interface ActiveJob {
  id: string;
  sentinelPrefix: string;
  cwd: string;
  stdout: string;
  stdoutTruncated: boolean;
  tailBuf: string;
  stderr: string;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
  resolve: (result: WarmShellResult) => void;
}

class WarmPowerShellManager {
  private proc: ChildProcess | null = null;
  private ready = false;
  private readyWaiters: Array<(ok: boolean) => void> = [];
  private readyLineBuf = "";
  private activeJob: ActiveJob | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private deps: WarmShellDependencies | null = null;
  private exitHookBound = false;

  private bindProcessExitCleanup(): void {
    if (this.exitHookBound) return;
    this.exitHookBound = true;
    process.once("exit", () => {
      this.destroy();
    });
  }

  private setProcRef(keepAlive: boolean): void {
    const p = this.proc as unknown as {
      ref?: () => void;
      unref?: () => void;
      stdin?: { ref?: () => void; unref?: () => void };
      stdout?: { ref?: () => void; unref?: () => void };
      stderr?: { ref?: () => void; unref?: () => void };
    } | null;
    if (!p) return;
    const fn = keepAlive ? "ref" : "unref";
    p[fn]?.();
    p.stdin?.[fn]?.();
    p.stdout?.[fn]?.();
    p.stderr?.[fn]?.();
  }

  private scheduleIdleReap(): void {
    this.setProcRef(false);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.activeJob) {
        this.destroy();
      }
    }, IDLE_REAP_MS);
    this.idleTimer.unref?.();
  }

  private resolveReadyWaiters(ok: boolean): void {
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const w of waiters) w(ok);
  }

  private spawnWorker(deps: WarmShellDependencies): void {
    if (this.proc && !this.proc.killed) return;
    this.deps = deps;
    this.bindProcessExitCleanup();
    this.ready = false;
    this.readyLineBuf = "";

    const encodedBootstrap = Buffer.from(BOOTSTRAP_SCRIPT, "utf16le").toString("base64");
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-NoLogo", "-EncodedCommand", encodedBootstrap],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: deps.buildEnv(),
      }
    );

    this.proc = proc;

    const handleStdout = (chunk: Buffer) => {
      if (this.proc !== proc) return;
      const text = chunk.toString("utf8");

      if (!this.ready) {
        this.readyLineBuf += text;
        const markerIdx = this.readyLineBuf.indexOf(READY_MARKER);
        if (markerIdx !== -1) {
          this.ready = true;
          const after = this.readyLineBuf
            .slice(markerIdx + READY_MARKER.length)
            .replace(/^\r?\n/, "");
          this.readyLineBuf = "";
          this.resolveReadyWaiters(true);
          if (after && this.activeJob) {
            this.consumeJobOutput(after);
          }
        }
        return;
      }

      if (this.activeJob) {
        this.consumeJobOutput(text);
      }
    };

    proc.stdout?.on("data", handleStdout);

    proc.stderr?.on("data", (chunk: Buffer) => {
      if (this.proc !== proc || !this.activeJob) return;
      if (this.activeJob.stderr.length < MAX_CAPTURE_BYTES) {
        this.activeJob.stderr += chunk.toString("utf8");
      }
    });

    const handleTermination = (code: number | null, isCloseEvent: boolean) => {
      if (isCloseEvent) {
        markProcessClosed(proc);
      }
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = false;
      this.resolveReadyWaiters(false);

      if (this.activeJob) {
        const job = this.activeJob;
        this.activeJob = null;
        clearTimeout(job.timer);
        if (job.signal && job.onAbort) {
          job.signal.removeEventListener("abort", job.onAbort);
        }
        const parts: string[] = [];
        if (job.stdout.trim()) parts.push(job.stdout.trimEnd());
        if (job.stderr.trim()) parts.push(job.stderr.trimEnd());
        const raw = parts.join("\n");
        const exitCode = typeof code === "number" ? code : 1;
        job.resolve({
          output: raw
            ? distillShellOutput(raw, { exitCode, maxChars: 18_000 }) || "(completed with no output)"
            : "(completed with no output)",
          exitCode,
          cwd: job.cwd,
          warm: true,
          rawOutput: raw,
        });
      }
    };

    proc.stdin?.on("error", () => handleTermination(1, false));
    proc.on("error", () => handleTermination(1, false));
    proc.on("close", (code) => handleTermination(code, true));
    this.scheduleIdleReap();
  }

  private consumeJobOutput(text: string): void {
    const job = this.activeJob;
    if (!job) return;
    if (job.stdout.length < MAX_CAPTURE_BYTES) {
      const remaining = MAX_CAPTURE_BYTES - job.stdout.length;
      if (text.length <= remaining) {
        job.stdout += text;
      } else {
        job.stdout += text.slice(0, remaining);
        job.stdoutTruncated = true;
      }
    } else {
      job.stdoutTruncated = true;
    }

    // Keep a bounded rolling tail buffer so the completion sentinel is always
    // detected even after stdout exceeds MAX_CAPTURE_BYTES (2MB).
    job.tailBuf += text;
    if (job.tailBuf.length > 512) {
      job.tailBuf = job.tailBuf.slice(-512);
    }

    const tailSentinelIdx = job.tailBuf.indexOf(job.sentinelPrefix);
    if (tailSentinelIdx === -1) return;

    const afterPrefix = job.tailBuf.slice(tailSentinelIdx + job.sentinelPrefix.length);
    const nlIdx = afterPrefix.search(/\r?\n/);
    if (nlIdx === -1) return;

    const codeStr = afterPrefix.slice(0, nlIdx).trim();
    const exitCode = Number.parseInt(codeStr, 10);
    const resolvedExitCode = Number.isFinite(exitCode) ? exitCode : 0;

    const stdoutSentinelIdx = job.stdout.indexOf(job.sentinelPrefix);
    const cleanStdout =
      stdoutSentinelIdx !== -1
        ? job.stdout.slice(0, stdoutSentinelIdx).replace(/\r?\n$/, "")
        : job.stdoutTruncated
          ? `${job.stdout.replace(/\r?\n$/, "")}\n... (output truncated at ${Math.round(MAX_CAPTURE_BYTES / 1024)}KB)`
          : job.stdout.replace(/\r?\n$/, "");
    this.activeJob = null;
    clearTimeout(job.timer);
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener("abort", job.onAbort);
    }

    const parts: string[] = [];
    if (cleanStdout.trim()) parts.push(cleanStdout.trimEnd());
    if (job.stderr.trim()) parts.push(job.stderr.trimEnd());
    const rawCombined = parts.join("\n");
    const output = rawCombined
      ? distillShellOutput(rawCombined, { exitCode: resolvedExitCode, maxChars: 18_000 }) ||
        "(completed with no output)"
      : "(completed with no output)";

    this.scheduleIdleReap();
    job.resolve({
      output,
      exitCode: resolvedExitCode,
      cwd: job.cwd,
      warm: true,
      rawOutput: rawCombined,
    });
  }

  prewarm(deps: WarmShellDependencies): void {
    if (process.platform !== "win32") return;
    if (!this.proc || this.proc.killed) {
      this.spawnWorker(deps);
    }
  }

  private waitForReady(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }
    if (this.ready && this.proc && !this.proc.killed) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let settled = false;
      const onAbort = () => done(false);
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
        resolve(ok);
      };
      const t = setTimeout(() => done(false), timeoutMs);
      t.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.readyWaiters.push(done);
    });
  }

  /**
   * Attempts to execute `command` in the warm persistent PowerShell worker.
   * Returns `null` if the worker is busy or unavailable so caller falls back cleanly
   * to an isolated cold spawn without blocking parallel tool execution.
   */
  async tryRun(params: {
    command: string;
    cwd: string;
    timeoutMs: number;
    signal?: AbortSignal;
    slowGitHint?: string;
    deps: WarmShellDependencies;
  }): Promise<WarmShellResult | null> {
    if (process.platform !== "win32") return null;
    if (params.signal?.aborted) {
      return {
        output: "Command aborted by user.",
        exitCode: 130,
        cwd: params.cwd,
        warm: true,
        aborted: true,
      };
    }
    if (this.activeJob) return null; // Never block parallel run_command calls

    const spawnedForCall = !this.proc || this.proc.killed;
    if (spawnedForCall) {
      this.spawnWorker(params.deps);
    }

    // Keep the worker and pipes ref'd while a caller is actively awaiting readiness
    // so short-lived CLI/eval processes never exit via `beforeExit` mid-await.
    this.setProcRef(true);
    const isReady = await this.waitForReady(Math.min(8_000, params.timeoutMs), params.signal);
    if (params.signal?.aborted) {
      if (spawnedForCall && !this.activeJob) {
        const killed = this.destroyInternal();
        await waitForProcessClose(killed);
      } else if (!this.activeJob) {
        this.scheduleIdleReap();
      }
      return {
        output: "Command aborted by user.",
        exitCode: 130,
        cwd: params.cwd,
        warm: true,
        aborted: true,
      };
    }
    if (!isReady || !this.proc || !this.proc.stdin || this.proc.stdin.destroyed || this.activeJob) {
      if (!this.activeJob) this.scheduleIdleReap();
      return null;
    }

    const id = randomUUID().replace(/-/g, "").slice(0, 16);
    const sentinelPrefix = `__BITTER_DONE_${id}__:`;
    const cwdB64 = Buffer.from(params.cwd, "utf8").toString("base64");
    const cmdB64 = Buffer.from(params.command, "utf8").toString("base64");

    const startedAt = Date.now();
    return await new Promise<WarmShellResult>((resolve) => {
      const finishAndReset = (
        output: string,
        exitCode: number,
        meta?: { timedOut?: boolean; aborted?: boolean; rawOutput?: string }
      ) => {
        const job = this.activeJob;
        if (!job || job.id !== id) return;
        this.activeJob = null;
        clearTimeout(job.timer);
        if (job.signal && job.onAbort) {
          job.signal.removeEventListener("abort", job.onAbort);
        }
        const killed = this.destroyInternal();
        const emit = () => {
          resolve({
            output,
            exitCode,
            cwd: params.cwd,
            warm: true,
            durationMs: Date.now() - startedAt,
            timedOut: Boolean(meta?.timedOut),
            aborted: Boolean(meta?.aborted),
            ...(meta?.rawOutput !== undefined ? { rawOutput: meta.rawOutput } : {}),
          });
        };
        if (meta?.aborted || meta?.timedOut) {
          void waitForProcessClose(killed).then(emit);
        } else {
          emit();
        }
      };

      const onAbort = () => {
        const job = this.activeJob;
        const partial = job
          ? [job.stdout.trimEnd(), job.stderr.trimEnd()].filter(Boolean).join("\n")
          : "";
        finishAndReset(
          partial
            ? `${partial.slice(0, 12_000)}\n... (command aborted by user; child process tree terminated cleanly)`
            : "Command aborted by user (child process tree terminated cleanly).",
          130,
          { aborted: true, rawOutput: partial }
        );
      };

      const timer = setTimeout(() => {
        const job = this.activeJob;
        const secs = Math.round(params.timeoutMs / 1000);
        const partial = job
          ? [job.stdout.trimEnd(), job.stderr.trimEnd()].filter(Boolean).join("\n")
          : "";
        finishAndReset(
          partial
            ? `${partial.slice(0, 24_000)}\n... (command timed out after ${secs}s; child process tree terminated cleanly)${params.slowGitHint || ""}`
            : `Command timed out after ${secs}s (child process tree terminated cleanly).${params.slowGitHint || ""}`,
          124,
          { timedOut: true, rawOutput: partial }
        );
      }, params.timeoutMs);

      const job: ActiveJob = {
        id,
        sentinelPrefix,
        cwd: params.cwd,
        stdout: "",
        stdoutTruncated: false,
        tailBuf: "",
        stderr: "",
        timer,
        onAbort,
        signal: params.signal,
        resolve,
      };
      this.activeJob = job;
      this.setProcRef(true);

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        this.proc!.stdin!.write(`__bitter_exec '${cwdB64}' '${cmdB64}' '${id}'\n`);
      } catch {
        finishAndReset("Failed to write to warm shell worker.", 1);
      }
    });
  }

  private destroyInternal(): ChildProcess | null {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    this.resolveReadyWaiters(false);
    if (proc) {
      // Kill the full process tree FIRST while the parent PID is still alive so
      // `taskkill /T /F` cannot lose grandchild processes if __BITTER_QUIT__ exits
      // the PowerShell host first.
      if (this.deps) {
        this.deps.killTree(proc.pid, proc);
      } else {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
    }
    return proc;
  }

  destroy(): void {
    this.destroyInternal();
  }

  async destroyAndWait(): Promise<void> {
    const killed = this.destroyInternal();
    await waitForProcessClose(killed);
  }
}

const gWarmShell = globalThis as unknown as {
  __bitterWarmPowerShell?: WarmPowerShellManager;
};
if (!gWarmShell.__bitterWarmPowerShell) {
  gWarmShell.__bitterWarmPowerShell = new WarmPowerShellManager();
}

export function getWarmPowerShellManager(): WarmPowerShellManager {
  return gWarmShell.__bitterWarmPowerShell!;
}

export function shutdownWarmPowerShellWorker(): void {
  gWarmShell.__bitterWarmPowerShell?.destroy();
}

export async function shutdownWarmPowerShellWorkerAsync(): Promise<void> {
  await gWarmShell.__bitterWarmPowerShell?.destroyAndWait();
}
