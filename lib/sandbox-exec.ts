import "server-only";

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  buildSanitizedChildEnv,
  executeLocalShellCommand,
  killCommandProcessTree,
  resolveAdaptiveCommandTimeoutMs,
} from "@/lib/local-fs";

export type SandboxMode = "local" | "docker" | "wsl" | "auto";

export interface SandboxCapabilities {
  dockerAvailable: boolean;
  wslAvailable: boolean;
  checkedAt: number;
}

export interface SandboxedExecResult {
  output: string;
  exitCode: number;
  cwd: string;
  backendUsed: "local" | "docker" | "wsl";
}

const CAP_CACHE_TTL_MS = 60_000;
let cachedCaps: SandboxCapabilities | null = null;

/**
 * Probes whether Docker daemon and/or WSL2 are available on this Windows host
 * (cached for 60s so command execution incurs 0ms probe overhead).
 */
export function detectSandboxCapabilities(forceRefresh = false): SandboxCapabilities {
  if (!forceRefresh && cachedCaps && Date.now() - cachedCaps.checkedAt < CAP_CACHE_TTL_MS) {
    return cachedCaps;
  }

  let dockerAvailable = false;
  let wslAvailable = false;

  try {
    execFileSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    dockerAvailable = true;
  } catch {
    dockerAvailable = false;
  }

  if (process.platform === "win32") {
    try {
      const out = execFileSync("wsl", ["--status"], {
        timeout: 3_000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      wslAvailable = Boolean(out && out.trim().length > 0);
    } catch {
      wslAvailable = false;
    }
  }

  cachedCaps = { dockerAvailable, wslAvailable, checkedAt: Date.now() };
  return cachedCaps;
}

/**
 * Picks a lightweight official container image matching the project's runtime stack.
 */
export function selectDockerSandboxImage(cwd: string, command: string): string {
  const lower = command.toLowerCase();
  if (/\b(python|pytest|pip|unittest)\b/.test(lower) || fs.existsSync(path.join(cwd, "pyproject.toml"))) {
    return "python:3.12-slim";
  }
  if (/\b(cargo|rustc)\b/.test(lower) || fs.existsSync(path.join(cwd, "Cargo.toml"))) {
    return "rust:1.83-slim";
  }
  if (/\bgo\s+(?:test|build|vet)\b/.test(lower) || fs.existsSync(path.join(cwd, "go.mod"))) {
    return "golang:1.23-alpine";
  }
  return "node:22-slim";
}

/**
 * Builds hardened `docker run` arguments enforcing CPU, RAM, PIDs, and network isolation
 * (`--network=none` by default unless `allowNetwork: true`).
 */
export function buildDockerSandboxArgs(params: {
  cwd: string;
  command: string;
  image?: string;
  allowNetwork?: boolean;
}): string[] {
  const absCwd = path.resolve(params.cwd);
  const image = params.image || selectDockerSandboxImage(absCwd, params.command);
  const args = [
    "run",
    "--rm",
    "--cpus=2",
    "--memory=1g",
    "--pids-limit=256",
    "--security-opt=no-new-privileges:true",
  ];
  if (!params.allowNetwork) {
    args.push("--network=none");
  }
  args.push("-v", `${absCwd}:/workspace`, "-w", "/workspace", image, "sh", "-lc", params.command);
  return args;
}

/**
 * Converts a Windows path (`C:\Users\foo\repo`) into a clean WSL mount path (`/mnt/c/Users/foo/repo`).
 */
export function toWslMountPath(winPath: string): string {
  const resolved = path.resolve(winPath);
  const driveMatch = /^([a-zA-Z]):[\\/](.*)$/.exec(resolved);
  if (!driveMatch) return resolved.replace(/\\/g, "/");
  const drive = driveMatch[1].toLowerCase();
  const rest = driveMatch[2].replace(/\\/g, "/");
  return `/mnt/${drive}/${rest}`;
}

function runDirectExec(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ output: string; exitCode: number }> {
  if (signal?.aborted) {
    return Promise.resolve({ output: "Command aborted by user.", exitCode: 130 });
  }
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | null = null;
    const onAbort = () => {
      if (settled) return;
      if (child) {
        killCommandProcessTree(child.pid, child);
      }
      finish({ output: "Command aborted by user (child process tree terminated cleanly).", exitCode: 130 });
    };
    const finish = (res: { output: string; exitCode: number }) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(res);
    };
    child = execFile(
      bin,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: buildSanitizedChildEnv(),
      },
      (err, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
        if (!err) {
          finish({ output: combined.slice(0, 24_000), exitCode: 0 });
          return;
        }
        const rawCode = (err as { code?: unknown; status?: unknown }).status ?? (err as { code?: unknown }).code;
        const exitCode = typeof rawCode === "number" && rawCode !== 0 ? rawCode : 1;
        finish({
          output: (combined || err.message).slice(0, 24_000),
          exitCode,
        });
      }
    );
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Executes a shell command in the requested sandbox backend:
 *  - `local`: Native sanitized Windows PowerShell runner (default)
 *  - `docker`: Ephemeral hardened container (`--network=none`, 1GB RAM, 2 CPU, 256 PIDs)
 *  - `wsl`: Isolated WSL2 Linux shell mounted at `/mnt/<drive>/...`
 *  - `auto`: Prefers Docker if daemon is running, else WSL2 if available, else local sanitized runner
 */
export async function executeSandboxedCommand(
  command: string,
  cwd: string,
  options?: {
    sandbox?: SandboxMode;
    timeoutMs?: number;
    allowNetwork?: boolean;
    dockerImage?: string;
    signal?: AbortSignal;
  }
): Promise<SandboxedExecResult> {
  const mode: SandboxMode = options?.sandbox ?? "local";
  const timeoutMs = options?.timeoutMs ?? resolveAdaptiveCommandTimeoutMs(command);
  const signal = options?.signal;

  if (mode === "local") {
    const res = await executeLocalShellCommand(command, cwd, { timeoutMs, signal });
    return { ...res, backendUsed: "local" };
  }

  const caps = detectSandboxCapabilities();
  const useDocker = mode === "docker" || (mode === "auto" && caps.dockerAvailable);
  if (useDocker) {
    if (!caps.dockerAvailable) {
      return {
        output: "Requested Docker sandbox, but Docker daemon is not running or not installed. Falling back or retry with sandbox='local'.",
        exitCode: 127,
        cwd,
        backendUsed: "docker",
      };
    }
    const dockerArgs = buildDockerSandboxArgs({
      cwd,
      command,
      image: options?.dockerImage,
      allowNetwork: options?.allowNetwork,
    });
    const res = await runDirectExec("docker", dockerArgs, cwd, timeoutMs, signal);
    return { ...res, cwd, backendUsed: "docker" };
  }

  const useWsl = mode === "wsl" || (mode === "auto" && caps.wslAvailable);
  if (useWsl) {
    if (!caps.wslAvailable) {
      return {
        output: "Requested WSL sandbox, but WSL2 is unavailable on this machine.",
        exitCode: 127,
        cwd,
        backendUsed: "wsl",
      };
    }
    const wslCwd = toWslMountPath(cwd);
    const wrapped = `cd "${wslCwd.replace(/"/g, '\\"')}" && ${command}`;
    const res = await runDirectExec("wsl", ["--", "bash", "-lc", wrapped], cwd, timeoutMs, signal);
    return { ...res, cwd, backendUsed: "wsl" };
  }

  const fallback = await executeLocalShellCommand(command, cwd, { timeoutMs, signal });
  return { ...fallback, backendUsed: "local" };
}
