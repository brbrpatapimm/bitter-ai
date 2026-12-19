import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readRecentTurnTraces } from "@/lib/chat/turn-state";

export function readLocalAuthToken(): string {
  const tokenFile = path.join(getBitterDataDir(), "local-mcp-token.json");
  if (!fs.existsSync(tokenFile)) {
    throw new Error(`Missing local Bitter AI token file at ${tokenFile}. Is Bitter AI running?`);
  }
  const parsed = JSON.parse(fs.readFileSync(tokenFile, "utf8")) as { token?: string };
  if (!parsed.token) {
    throw new Error(`Invalid token file at ${tokenFile}`);
  }
  return parsed.token;
}

export async function runLiveBitterTurn(params: {
  baseUrl: string;
  token: string;
  cwd: string;
  modelPreset: string;
  prompt: string;
  timeoutMs: number;
}): Promise<{
  ok: boolean;
  modelUsed: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  error?: string;
}> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), params.timeoutMs);

  let modelUsed = params.modelPreset;
  let conversationId = "";
  let toolsCalled = 0;
  let toolErrors = 0;
  const hashAnchoredEdits = 0;
  const failoverTransitions = new Set<string>();
  const step2Set = new Set<string>();
  const STEP2_TOOLS = new Set(["repo_map", "find_callers", "read_symbol", "solve_with_tournament"]);
  let streamError: string | undefined;

  try {
    const res = await fetch(`${params.baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        message: params.prompt,
        modelPreset: params.modelPreset,
        localContext: { enabled: true, cwd: params.cwd },
      }),
      signal: ac.signal,
    });

    if (!res.ok || !res.body) {
      return {
        ok: false,
        modelUsed,
        toolsCalled: 0,
        toolErrors: 0,
        step2ToolsUsed: [],
        hashAnchoredEdits: 0,
        failovers: 0,
        error: `HTTP ${res.status}`,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "";

    const addStep2Tool = (name: string) => {
      if (STEP2_TOOLS.has(name)) step2Set.add(name);
    };

    const recordMetadata = (payload: Record<string, unknown>) => {
      if (typeof payload.conversationId === "string" && payload.conversationId) {
        conversationId = payload.conversationId;
      }
      if (typeof payload.modelUsed === "string" && payload.modelUsed) {
        modelUsed = payload.modelUsed;
      }
      if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
        failoverTransitions.add(`${payload.fallbackFrom}->${modelUsed}`);
      }
    };

    const processLine = (line: string) => {
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith("data:")) return;
      const rawData = line.slice(5).trim();
      if (!rawData) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        return;
      }

      if (currentEvent === "meta" || currentEvent === "done") {
        recordMetadata(payload);
      } else if (currentEvent === "tool_call") {
        const name = String(payload.name || payload.tool || "");
        if (name) {
          toolsCalled += 1;
          addStep2Tool(name);
        }
      } else if (currentEvent === "command_request") {
        if (typeof payload.exitCode === "number" && payload.exitCode !== 0) {
          toolErrors += 1;
        }
      } else if (currentEvent === "error") {
        streamError = String(payload.message || "stream error");
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const l of lines) processLine(l);
    }
    if (buffer.trim()) processLine(buffer);

    let failovers = failoverTransitions.size;

    // Reconcile with ground-truth persisted TurnTraceRecord for exact tool, error & failover telemetry
    try {
      const targetScope = params.cwd.replace(/\\/g, "/").toLowerCase();
      const recent = readRecentTurnTraces(20);
      const matched = recent.find(
        (tr) =>
          (conversationId && tr.conversationId === conversationId) ||
          tr.workspaceScope.replace(/\\/g, "/").toLowerCase() === targetScope
      );
      if (matched) {
        toolsCalled = matched.tools.length;
        toolErrors = matched.tools.filter((t) => !t.ok).length;
        failovers = matched.failovers.length;
        if (matched.modelUsed) modelUsed = matched.modelUsed;
        for (const t of matched.tools) addStep2Tool(t.name);
      }
    } catch {
      // Fallback to SSE counters when trace file is unavailable
    }

    return {
      ok: !streamError,
      modelUsed,
      toolsCalled,
      toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits,
      failovers,
      ...(streamError ? { error: streamError } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      modelUsed,
      toolsCalled,
      toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits,
      failovers: failoverTransitions.size,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
