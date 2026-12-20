import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCodexDesktopInfo } from "@/lib/providers/codex-desktop";
import type { CliProviderKind } from "./types";

export function getIsolatedAcpSandboxDir(): string {
  const dir = path.join(os.tmpdir(), "bitter-acp-sandbox");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return os.tmpdir();
  }
  return dir;
}

export function sanitizeCliModelArg(model: string): string {
  return model.replace(/[^a-zA-Z0-9._:/-]/g, "");
}

export function resolveFastEffortModel(model: string, reasoningEffort?: string): string {
  const safe = sanitizeCliModelArg(model);
  if (!safe || safe === "auto") return safe;
  if (reasoningEffort === "low" && /-(?:medium|high|xhigh)$/i.test(safe)) {
    return safe.replace(/-(?:medium|high|xhigh)$/i, "-low");
  }
  return safe;
}

export function resolveAgyBinaryPath(): string | null {
  const candidates: string[] = [];
  const home = os.homedir();
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);

  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"));
    }
    candidates.push(path.join(home, "AppData", "Local", "agy", "bin", "agy.exe"));
    candidates.push(path.join(home, ".gemini", "bin", "agy.exe"));
    candidates.push(path.join(home, ".local", "bin", "agy.exe"));
    for (const dir of pathDirs) {
      candidates.push(path.join(dir, "agy.exe"));
    }
  } else {
    candidates.push(path.join(home, ".local", "bin", "agy"));
    candidates.push(path.join(home, ".gemini", "bin", "agy"));
    for (const dir of pathDirs) {
      candidates.push(path.join(dir, "agy"));
    }
  }

  for (const fp of candidates) {
    try {
      if (fp && fs.existsSync(fp)) return fp;
    } catch {
      // Skip unreadable path
    }
  }
  return null;
}

export function buildCliEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GEMINI_CLI_TRUST_WORKSPACE: "true",
    ...(extraEnv ?? {}),
  };
  if (process.platform === "win32") {
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    const current = env[pathKey] || "";
    const parts = current.split(path.delimiter).filter(Boolean);
    const extras = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "agy", "bin") : "",
      path.join(os.homedir(), ".gemini", "bin"),
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : "",
      "C:\\Program Files\\nodejs",
    ].filter(Boolean);
    for (const dir of extras) {
      if (!parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
        parts.unshift(dir);
      }
    }
    env[pathKey] = parts.join(path.delimiter);
  }
  return env;
}

function spawnShellLine(cmdLine: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (process.platform === "win32") {
    return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
      env,
      windowsHide: true,
    });
  }
  return spawn("/bin/sh", ["-c", cmdLine], { env });
}

function spawnCodexProcess(safeModel: string, env: NodeJS.ProcessEnv) {
  const codexArgs = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    ...(safeModel ? ["-m", safeModel] : []),
    "-",
  ];
  const codexBin = resolveCodexDesktopInfo().codexCliPath;
  if (codexBin) {
    return {
      child: spawn(codexBin, codexArgs, { env, windowsHide: true }),
      writeStdin: true,
    };
  }
  const modelFlag = safeModel ? `-m ${safeModel}` : "";
  const cmdLine = `codex exec --json --skip-git-repo-check --ephemeral ${modelFlag} -`.replace(
    /\s+/g,
    " "
  );
  return { child: spawnShellLine(cmdLine, env), writeStdin: true };
}

export function spawnProviderProcess(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>
) {
  const env = buildCliEnv(extraEnv);
  const safeModel = sanitizeCliModelArg(model);

  if (kind === "antigravity") {
    const agyBin = resolveAgyBinaryPath() || "agy";
    const args = [
      ...(safeModel && safeModel !== "auto" ? ["--model", safeModel] : []),
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--print",
      prompt || "Hello",
    ];
    return {
      child: spawn(agyBin, args, { env, windowsHide: true }),
      writeStdin: false,
    };
  }

  if (kind === "codex-cli") {
    return spawnCodexProcess(safeModel, env);
  }

  const cmdLine =
    kind === "gemini-cli"
      ? `gemini --skip-trust ${safeModel && safeModel !== "auto" ? `-m ${safeModel}` : ""} -o stream-json -p ""`.replace(
          /\s+/g,
          " "
        )
      : `claude -p ${safeModel ? `--model ${safeModel}` : ""} --output-format text`.replace(
          /\s+/g,
          " "
        );

  return { child: spawnShellLine(cmdLine, env), writeStdin: true };
}

export function normalizeCliError(
  kind: CliProviderKind,
  stderr: string,
  exitCode: number
): string {
  const clean = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith("Warning: Basic terminal") &&
        !l.startsWith("Warning: 256-color") &&
        !l.startsWith("Ripgrep is not available") &&
        !l.startsWith("Loaded cached credentials")
    )
    .join(" ");

  if (
    kind === "gemini-cli" &&
    /no longer supported for Gemini Code Assist for individuals/i.test(clean)
  ) {
    return "Google blocked personal Gemini CLI OAuth. Sign in via Antigravity CLI (Settings > Providers > Gemini) or add a free Google AI Studio API key.";
  }

  if (kind === "codex-cli" && /not logged in|codex login|CODEX_API_KEY/i.test(clean)) {
    return "Codex Desktop is not signed in. Open Settings > Providers > ChatGPT and sign in via Codex Desktop.";
  }

  if (kind === "claude-cli" && /not logged in|invalid api key|authentication|login/i.test(clean)) {
    return "Claude CLI is not signed in. Open Settings > Providers > Claude to sign in or add an Anthropic API key.";
  }

  return clean.slice(0, 320) || `${kind} exited with code ${exitCode}`;
}
