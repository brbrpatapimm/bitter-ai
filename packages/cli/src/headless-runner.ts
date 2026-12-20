import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

export interface BitterConfig {
  url: string;
  token: string;
  model?: string;
}

export interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

export type CliTurnStatus =
  | "verified"
  | "completed_unverified"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "no_changes";

export interface CliTurnOutcome {
  status?: CliTurnStatus;
  taskKind?: string;
  normal?: boolean;
  queueAction?: string;
  pauseReason?: string | null;
  pauseDetail?: string | null;
  summary?: string;
  noChangesReason?: "already_satisfied" | "no_patch_produced" | null;
  [key: string]: unknown;
}

export interface HeadlessSummary {
  ok: boolean;
  exitCode: number;
  status?: CliTurnStatus;
  turnOutcome?: CliTurnOutcome | null;
  conversationId?: string;
  modelUsed?: string;
  text: string;
  toolCalls: Array<Record<string, unknown>>;
  proposals: Array<Record<string, unknown>>;
  commands: Array<Record<string, unknown>>;
  errors: string[];
}

export const CONFIG_DIR = path.join(os.homedir(), ".bitter");
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

export function loadConfig(modelOverride?: string): BitterConfig {
  let fileCfg: Partial<BitterConfig> = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as Partial<BitterConfig>;
    } catch {
      fileCfg = {};
    }
  }
  const url = (process.env.BITTER_URL || fileCfg.url || "http://localhost:3000").replace(/\/+$/, "");
  const token = (process.env.BITTER_TOKEN || fileCfg.token || "").trim();
  const model = (modelOverride || process.env.BITTER_MODEL || fileCfg.model || "").trim() || undefined;
  return { url, token, model };
}

export function saveConfig(cfg: BitterConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

export function promptQuestion(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

export async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

export function parseSseFrame(rawFrame: string): ParsedSseEvent | null {
  const normalized = rawFrame.replace(/\r\n/g, "\n").trim();
  if (!normalized) return null;

  let eventName = "message";
  const dataLines: string[] = [];
  for (const line of normalized.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join("\n");
  try {
    const parsed = JSON.parse(joined) as unknown;
    const data =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { value: parsed };
    return { event: eventName, data };
  } catch {
    return { event: eventName, data: { raw: joined } };
  }
}

export async function executeHeadlessRun(
  cfg: BitterConfig,
  opts: {
    prompt: string;
    conversationId?: string;
    format: "text" | "json" | "jsonl";
    mode: "build" | "plan";
    effort?: string;
    cwd?: string;
    quiet?: boolean;
    signal?: AbortSignal;
  }
): Promise<HeadlessSummary> {
  const executionMode = opts.mode === "plan" ? "plan" : "auto";
  const resolvedCwd = opts.cwd ? path.resolve(opts.cwd) : undefined;

  const res = await fetch(`${cfg.url}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.token}`,
    },
    signal: opts.signal,
    body: JSON.stringify({
      conversationId: opts.conversationId,
      message: opts.prompt,
      modelPreset: cfg.model || undefined,
      executionMode,
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(resolvedCwd ? { localContext: { enabled: true, cwd: resolvedCwd } } : {}),
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => res.statusText);
    return {
      ok: false, exitCode: 1, status: "failed", turnOutcome: null, conversationId: opts.conversationId,
      text: "", toolCalls: [], proposals: [], commands: [],
      errors: [`HTTP ${res.status}: ${errText}`],
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let activeConvId = opts.conversationId;
  let modelUsed: string | undefined;
  let fullText = "";
  let receivedDone = false;
  let terminalLocked = false;
  let turnOutcome: CliTurnOutcome | null = null;
  const toolCalls: Array<Record<string, unknown>> = [];
  const proposals: Array<Record<string, unknown>> = [];
  const commands: Array<Record<string, unknown>> = [];
  const errors: string[] = [];

  const handleEvent = (ev: ParsedSseEvent) => {
    if (opts.format === "jsonl") process.stdout.write(`${JSON.stringify(ev)}\n`);

    if (ev.event === "meta" && typeof ev.data.conversationId === "string") {
      activeConvId = ev.data.conversationId;
    } else if (ev.event === "delta" && typeof ev.data.text === "string" && !terminalLocked) {
      fullText += ev.data.text;
      if (opts.format === "text") process.stdout.write(ev.data.text);
    } else if (ev.event === "replace_text" && typeof ev.data.text === "string" && !terminalLocked) {
      fullText = ev.data.text;
    } else if (ev.event === "tool_call") {
      toolCalls.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        const name = String(ev.data.name ?? "tool");
        const target = typeof ev.data.path === "string" ? ` (${ev.data.path})` : "";
        process.stderr.write(`[tool] ${name}${target}\n`);
      }
    } else if (ev.event === "proposal") {
      proposals.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        process.stderr.write(`[diff proposal] ${String(ev.data.path ?? "")}\n`);
      }
    } else if (ev.event === "command_request") {
      commands.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        process.stderr.write(`[command request] ${String(ev.data.command ?? "")}\n`);
      }
    } else if (ev.event === "error") {
      if (terminalLocked) return;
      terminalLocked = true;
      const msg = typeof ev.data.message === "string" ? ev.data.message : JSON.stringify(ev.data);
      errors.push(msg);
      if (ev.data.turnOutcome && typeof ev.data.turnOutcome === "object") {
        turnOutcome = ev.data.turnOutcome as CliTurnOutcome;
      }
      if (opts.format === "text") process.stderr.write(`\nError: ${msg}\n`);
    } else if (ev.event === "done") {
      if (terminalLocked) return;
      terminalLocked = true;
      receivedDone = true;
      if (typeof ev.data.conversationId === "string") activeConvId = ev.data.conversationId;
      if (typeof ev.data.modelUsed === "string") modelUsed = ev.data.modelUsed;
      if (ev.data.turnOutcome && typeof ev.data.turnOutcome === "object") {
        turnOutcome = ev.data.turnOutcome as CliTurnOutcome;
      }
    }
  };

  while (true) {
    if (opts.signal?.aborted) break;
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.replace(/\r\n/g, "\n").split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const parsed = parseSseFrame(frame);
      if (parsed) handleEvent(parsed);
    }
  }

  if (buffer.trim() && !opts.signal?.aborted) {
    const tail = parseSseFrame(buffer);
    if (tail) handleEvent(tail);
  }
  if (opts.format === "text") process.stdout.write("\n");
  if (opts.signal?.aborted) {
    if (errors.length === 0) errors.push("Run cancelled by abort signal.");
    return {
      ok: false, exitCode: 1, status: "cancelled", turnOutcome, conversationId: activeConvId, modelUsed,
      text: fullText, toolCalls, proposals, commands, errors,
    };
  }
  if (!receivedDone && errors.length === 0) {
    const message = "Chat stream ended before the done event.";
    errors.push(message);
    if (opts.format === "text") process.stderr.write(`Error: ${message}\n`);
  }

  const outcome = turnOutcome as CliTurnOutcome | null;
  const status: CliTurnStatus =
    errors.length > 0
      ? (outcome?.status ?? "failed")
      : outcome?.status
        ? outcome.status
        : outcome?.normal === false
          ? "failed"
          : "verified";

  const outcomeOk =
    status === "verified" ||
    status === "completed_unverified" ||
    (status === "no_changes" && outcome?.noChangesReason === "already_satisfied");

  if (!outcomeOk && errors.length === 0) {
    const detail =
      (typeof outcome?.pauseDetail === "string" && outcome.pauseDetail) ||
      (typeof outcome?.summary === "string" && outcome.summary) ||
      `Turn finished with status: ${status}`;
    errors.push(detail);
    if (opts.format === "text") process.stderr.write(`Error: ${detail}\n`);
  }

  const ok = errors.length === 0 && outcomeOk;
  return {
    ok, exitCode: ok ? 0 : 1, status, turnOutcome: outcome, conversationId: activeConvId, modelUsed,
    text: fullText, toolCalls, proposals, commands, errors,
  };
}
