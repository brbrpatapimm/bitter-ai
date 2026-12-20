export interface HeadlessRunOptions {
  message: string;
  conversationId?: string;
  workspaceId?: string;
  modelPreset?: string;
  executionMode?: "auto" | "plan";
  effort?: "low" | "medium" | "high" | "max";
  cwd?: string;
  signal?: AbortSignal;
}

export interface HeadlessSseEvent {
  event: string;
  data: Record<string, unknown>;
}

export type HeadlessTurnStatus =
  | "verified"
  | "completed_unverified"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "no_changes";

export interface HeadlessTurnOutcome {
  status?: HeadlessTurnStatus;
  taskKind?: string;
  normal?: boolean;
  queueAction?: string;
  pauseReason?: string | null;
  pauseDetail?: string | null;
  summary?: string;
  noChangesReason?: "already_satisfied" | "no_patch_produced" | null;
  [key: string]: unknown;
}

export interface HeadlessRunResult {
  ok: boolean;
  exitCode: number;
  status?: HeadlessTurnStatus;
  turnOutcome?: HeadlessTurnOutcome | null;
  conversationId?: string;
  modelUsed?: string;
  text: string;
  toolCalls: Array<Record<string, unknown>>;
  proposals: Array<Record<string, unknown>>;
  commands: Array<Record<string, unknown>>;
  errors: string[];
}

export interface CheckpointSummary {
  id: string;
  createdAt: string;
  label: string;
  fileCount: number;
  files: string[];
}

export interface RollbackResult {
  ok: boolean;
  cwd: string;
  checkpointId: string;
  restored: string[];
  deleted: string[];
  skipped: string[];
}

/**
 * Parses a single Server-Sent Event frame emitted by `/api/chat`.
 */
export function parseSseFrame(rawFrame: string): HeadlessSseEvent | null {
  const normalized = rawFrame.replace(/\r\n/g, "\n").trim();
  if (!normalized) return null;

  let eventName = "message";
  const dataLines: string[] = [];

  for (const line of normalized.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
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

export interface BitterHeadlessClientOptions {
  url?: string;
  token?: string;
}

/**
 * Typed HTTP/SSE client for scripting and automating a running Bitter AI server.
 */
export class BitterHeadlessClient {
  private readonly url: string;
  private readonly token: string;

  constructor(options: BitterHeadlessClientOptions = {}) {
    this.url = (options.url || process.env.BITTER_URL || "http://localhost:3000").replace(
      /\/+$/,
      ""
    );
    this.token = (options.token || process.env.BITTER_TOKEN || "").trim();
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    };
  }

  async *streamHeadless(opts: HeadlessRunOptions): AsyncGenerator<HeadlessSseEvent> {
    const res = await fetch(`${this.url}/api/chat`, {
      method: "POST",
      headers: this.authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        message: opts.message,
        ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
        ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
        ...(opts.modelPreset ? { modelPreset: opts.modelPreset } : {}),
        executionMode: opts.executionMode ?? "auto",
        ...(opts.effort ? { effort: opts.effort } : {}),
        ...(opts.cwd ? { localContext: { enabled: true, cwd: opts.cwd } } : {}),
      }),
      signal: opts.signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${errText || res.statusText}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const normalized = buffer.replace(/\r\n/g, "\n");
      const frames = normalized.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const parsed = parseSseFrame(frame);
        if (parsed) yield parsed;
      }
    }

    if (buffer.trim()) {
      const tail = parseSseFrame(buffer);
      if (tail) yield tail;
    }
  }

  async runHeadless(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
    let conversationId = opts.conversationId;
    let modelUsed: string | undefined;
    let text = "";
    let receivedDone = false;
    let terminalLocked = false;
    let turnOutcome: HeadlessTurnOutcome | null = null;
    const toolCalls: Array<Record<string, unknown>> = [];
    const proposals: Array<Record<string, unknown>> = [];
    const commands: Array<Record<string, unknown>> = [];
    const errors: string[] = [];

    for await (const ev of this.streamHeadless(opts)) {
      if (opts.signal?.aborted) break;
      if (ev.event === "meta" && typeof ev.data.conversationId === "string") {
        conversationId = ev.data.conversationId;
      } else if (ev.event === "delta" && typeof ev.data.text === "string" && !terminalLocked) {
        text += ev.data.text;
      } else if (ev.event === "replace_text" && typeof ev.data.text === "string" && !terminalLocked) {
        text = ev.data.text;
      } else if (ev.event === "tool_call") {
        toolCalls.push(ev.data);
      } else if (ev.event === "proposal") {
        proposals.push(ev.data);
      } else if (ev.event === "command_request") {
        commands.push(ev.data);
      } else if (ev.event === "error") {
        if (terminalLocked) continue;
        terminalLocked = true;
        const msg =
          typeof ev.data.message === "string" ? ev.data.message : JSON.stringify(ev.data);
        errors.push(msg);
        if (ev.data.turnOutcome && typeof ev.data.turnOutcome === "object") {
          turnOutcome = ev.data.turnOutcome as HeadlessTurnOutcome;
        }
      } else if (ev.event === "done") {
        if (terminalLocked) continue;
        terminalLocked = true;
        receivedDone = true;
        if (typeof ev.data.conversationId === "string") {
          conversationId = ev.data.conversationId;
        }
        if (typeof ev.data.modelUsed === "string") {
          modelUsed = ev.data.modelUsed;
        }
        if (ev.data.turnOutcome && typeof ev.data.turnOutcome === "object") {
          turnOutcome = ev.data.turnOutcome as HeadlessTurnOutcome;
        }
      }
    }

    if (opts.signal?.aborted) {
      if (errors.length === 0) errors.push("Run cancelled by abort signal.");
      return {
        ok: false,
        exitCode: 1,
        status: "cancelled",
        turnOutcome,
        conversationId,
        modelUsed,
        text,
        toolCalls,
        proposals,
        commands,
        errors,
      };
    }

    if (!receivedDone && errors.length === 0) {
      errors.push("Chat stream ended before the done event.");
    }

    const status: HeadlessTurnStatus =
      errors.length > 0
        ? (turnOutcome?.status ?? "failed")
        : turnOutcome?.status
          ? turnOutcome.status
          : turnOutcome?.normal === false
            ? "failed"
            : "verified";

    const outcomeOk =
      status === "verified" ||
      status === "completed_unverified" ||
      (status === "no_changes" && turnOutcome?.noChangesReason === "already_satisfied");

    if (!outcomeOk && errors.length === 0) {
      errors.push(
        (typeof turnOutcome?.pauseDetail === "string" && turnOutcome.pauseDetail) ||
        (typeof turnOutcome?.summary === "string" && turnOutcome.summary) ||
        `Turn finished with non-success status: ${status}`
      );
    }

    const ok = errors.length === 0 && outcomeOk;
    return {
      ok,
      exitCode: ok ? 0 : 1,
      status,
      turnOutcome,
      conversationId,
      modelUsed,
      text,
      toolCalls,
      proposals,
      commands,
      errors,
    };
  }

  async listCheckpoints(cwd?: string): Promise<{ cwd: string; checkpoints: CheckpointSummary[] }> {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
    const res = await fetch(`${this.url}/api/checkpoints${query}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => res.statusText)}`);
    }
    return (await res.json()) as { cwd: string; checkpoints: CheckpointSummary[] };
  }

  async rollback(cwd?: string, checkpointId?: string): Promise<RollbackResult> {
    const res = await fetch(`${this.url}/api/checkpoints`, {
      method: "POST",
      headers: this.authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        action: "rollback",
        ...(cwd ? { cwd } : {}),
        ...(checkpointId ? { checkpointId } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => res.statusText)}`);
    }
    return (await res.json()) as RollbackResult;
  }

  async doctor(cwd?: string): Promise<Record<string, unknown>> {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
    const res = await fetch(`${this.url}/api/doctor${query}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => res.statusText)}`);
    }
    return (await res.json()) as Record<string, unknown>;
  }
}
