import "server-only";
import { spawnSync } from "node:child_process";

export const HEAVY_COMMAND_TIMEOUT_RE =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|create|update|upgrade|run\s+(?:build|test|tauri(?::build)?))|npx\s+(?:--yes\s+)?(?:create-|shadcn|next\s+build|vite\s+build|vitest|jest|tsc|tauri)|(?:pip|pip3|uv)\s+(?:install|sync|add)|python\s+-m\s+pip\s+install|cargo\s+(?:build|test|check|run|install)|next\s+build|vite\s+build|pytest|git\s+clone|winget\s+install|choco\s+install)\b/i;

export const SLOW_GIT_HISTORY_RE =
  /\bgit\b(?:\s+-c\s+\S+)*\s+(?:log\b[\s\S]*(?:\s-[SGL]\b|--pickaxe-all)|blame\b)/i;

export const SLOW_GIT_HINT =
  "\nHint: `git log -S/-G/-L` and `git blame` scan deep history and stall on large/partial clones. Use `search_code`, `find_symbol`, or bounded `git log -n 5 --oneline <file>` instead.";

function updateNestingDepth(ch: string, state: { paren: number; brace: number }): void {
  if (ch === "(") state.paren++;
  else if (ch === ")" && state.paren > 0) state.paren--;
  else if (ch === "{") state.brace++;
  else if (ch === "}" && state.brace > 0) state.brace--;
}

function splitTopLevelAndSegments(cmd: string): string[] {
  const segments: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;
  const depth = { paren: 0, brace: 0 };

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const prev = i > 0 ? cmd[i - 1] : "";
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== "`" && prev !== "\\") {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      updateNestingDepth(ch, depth);
      if (ch === "&" && cmd[i + 1] === "&" && depth.paren === 0 && depth.brace === 0) {
        if (buf.trim()) segments.push(buf.trim());
        buf = "";
        i++;
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments;
}

export function normalizeWindowsPowerShellCommand(raw: string): string {
  let cmd = raw.replace(/(^|[\s"'=])\/mnt\/([a-zA-Z])\//g, (_m, pre: string, drive: string) => {
    return `${pre}${drive.toUpperCase()}:/`;
  });

  cmd = cmd
    .replace(/\b2\s*>\s*\/dev\/null\b/gi, "2>$null")
    .replace(/\b2\s*>\s*nul\b/gi, "2>$null")
    .replace(/\b1\s*>\s*\/dev\/null\b/gi, ">$null")
    .replace(/\|\s*head\s+(?:-n\s*|-)?(\d+)(?=\s*(?:\||;|$))/gi, "| Select-Object -First $1")
    .replace(/\|\s*tail\s+(?:-n\s*|-)?(\d+)(?=\s*(?:\||;|$))/gi, "| Select-Object -Last $1");

  const segments = splitTopLevelAndSegments(cmd);
  if (segments.length <= 1) return cmd;

  let nested = `$LASTEXITCODE = 0; ${segments[segments.length - 1]}`;
  for (let i = segments.length - 2; i >= 0; i--) {
    nested = `$LASTEXITCODE = 0; ${segments[i]}; if ($? -and ($LASTEXITCODE -eq 0)) { ${nested} }`;
  }
  return nested;
}

export function detectUnsupportedBashInWindows(cmd: string): string | null {
  const s = cmd.trim();
  if (
    /\bfor\s+[a-zA-Z_]\w*\s+in\b[\s\S]*;\s*do\b/i.test(s) ||
    /^\s*(?:grep|sed|awk|wc)\b/i.test(s) ||
    /\|\s*(?:grep|sed|awk|wc|uniq)\b/i.test(s) ||
    /\bdir\s+[^|;&\n]+\s+\/[sb]\b/i.test(s) ||
    /\bdir\s+\/[sb]\b/i.test(s)
  ) {
    return (
      "Windows PowerShell 5.1 does not support bash syntax or CMD /s /b switches on dir. " +
      "Use Bitter AI's native tools instead: search_code, find_symbol, get_dependency_graph, list_files, read_file " +
      "— or use PowerShell cmdlets (Get-ChildItem -Recurse -File, Select-String, Measure-Object -Line)."
    );
  }
  return null;
}

export function resolveAdaptiveCommandTimeoutMs(
  command: string,
  explicitTimeoutMs?: number
): number {
  if (typeof explicitTimeoutMs === "number" && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0) {
    return Math.min(300_000, Math.max(5_000, Math.floor(explicitTimeoutMs)));
  }
  if (SLOW_GIT_HISTORY_RE.test(command)) return 12_000;
  return HEAVY_COMMAND_TIMEOUT_RE.test(command) ? 180_000 : 45_000;
}

export function buildSanitizedChildEnv(
  overrides?: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const stripKeys = [
    "NODE_ENV", "PORT", "HOSTNAME", "NEXT_RUNTIME", "NEXT_DEPLOYMENT_ID",
    "__NEXT_PRIVATE_ORIGIN", "__NEXT_PRIVATE_RENDER_WORKER",
    "__NEXT_PRIVATE_STANDALONE_CONFIG", "__NEXT_PRIVATE_PREBUNDLED_REACT",
    "BITTER_LOCAL_MODE", "BITTER_SERVER_PORT",
  ];
  for (const key of stripKeys) delete env[key];
  env.CI = "1";
  env.FORCE_COLOR = "0";
  env.NO_COLOR = "1";
  env.npm_config_yes = "true";
  env.npm_config_audit = "false";
  env.npm_config_fund = "false";
  env.NEXT_TELEMETRY_DISABLED = "1";
  env.DO_NOT_TRACK = "1";
  env.PYTHONIOENCODING = "utf-8";
  env.PYTHONUTF8 = "1";

  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return env;
}

export function killCommandProcessTree(
  pid: number | undefined,
  proc?: { kill: (sig?: NodeJS.Signals) => boolean }
): void {
  if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
    let treeKilledCleanly = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          encoding: "utf8",
          timeout: 8000,
        });
        const stderr = String(res.stderr ?? "");
        if (res.status === 0) {
          treeKilledCleanly = true;
          break;
        }
        if (/not found/i.test(stderr)) {
          break;
        }
      } catch {
        // Retry once or fall back to direct kill below
      }
    }
    // Scoped Windows orphan reap: only needed when taskkill /PID <pid> /T /F did NOT exit 0
    // (for example, parent PID died mid-CreateProcess leaving direct children with ParentProcessId == <pid> alive).
    // Skipping this ~2s synchronous PowerShell/WMI query on clean taskkill success eliminates abort contention
    // without weakening owned-child termination safety.
    if (!treeKilledCleanly) {
      try {
        const reapCmd = `Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${pid}' -ErrorAction SilentlyContinue | ForEach-Object { & taskkill /PID $_.ProcessId /T /F 2>$null | Out-Null }`;
        spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", reapCmd], {
          windowsHide: true,
          timeout: 4000,
        });
      } catch {
        // Best-effort scoped orphan reap
      }
    }
  }
  try {
    proc?.kill("SIGKILL");
  } catch {
    // Ignore kill failure
  }
}
