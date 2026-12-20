import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readRecentTurnTraces } from "@/lib/chat/turn-state";
import { redactSecrets } from "@/lib/secret-mask";
import {
  EMPTY_COST,
  EMPTY_TOKENS,
  parseCostRecord,
  parseTokenUsage,
} from "./swebench-live-guards";
import type { EvalCostRecord, EvalTokenUsage } from "./swebench-types";

export {
  checkLivePreflight,
  evaluateLiveStopCondition,
  type LivePreflightConfig,
  type LivePreflightResult,
  type LiveStopEvaluationInput,
} from "./swebench-live-guards";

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

export interface LiveBitterTurnResult {
  ok: boolean;
  httpStatus?: number;
  modelUsed: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  agentStatus: string | null;
  agentClaimedSuccess: boolean;
  timedOut: boolean;
  tokens: EvalTokenUsage;
  cost: EvalCostRecord;
  error?: string;
}

const STEP2_TOOLS = new Set(["repo_map", "find_callers", "read_symbol", "solve_with_tournament"]);

function resolveTurnOk(agentStatus: string | null, streamError: string | undefined, doneReceived: boolean) {
  if (streamError) return { ok: false, claimed: false };
  if (agentStatus === null) return { ok: doneReceived, claimed: doneReceived };
  const succeeded = agentStatus === "verified" || agentStatus === "completed_unverified";
  return { ok: succeeded, claimed: succeeded };
}

function reconcileWithTraces(params: {
  cwd: string;
  conversationId: string;
  toolsCalled: number;
  toolErrors: number;
  failovers: number;
  modelUsed: string;
  addStep2Tool: (name: string) => void;
}) {
  try {
    const targetScope = params.cwd.replace(/\\/g, "/").toLowerCase();
    const matched = readRecentTurnTraces(20).find(
      (tr) =>
        (params.conversationId && tr.conversationId === params.conversationId) ||
        tr.workspaceScope.replace(/\\/g, "/").toLowerCase() === targetScope
    );
    if (!matched) return params;
    for (const t of matched.tools) params.addStep2Tool(t.name);
    return {
      ...params,
      toolsCalled: matched.tools.length,
      toolErrors: matched.tools.filter((t) => !t.ok).length,
      failovers: matched.failovers.length,
      modelUsed: matched.modelUsed || params.modelUsed,
    };
  } catch {
    return params;
  }
}

export async function runLiveBitterTurn(params: {
  baseUrl: string;
  token: string;
  cwd: string;
  modelPreset: string;
  prompt: string;
  timeoutMs: number;
}): Promise<LiveBitterTurnResult> {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, params.timeoutMs);

  let modelUsed = params.modelPreset;
  let conversationId = "";
  let toolsCalled = 0;
  let toolErrors = 0;
  const failoverTransitions = new Set<string>();
  const step2Set = new Set<string>();
  let streamError: string | undefined;
  let agentStatus: string | null = null;
  let tokens: EvalTokenUsage = { ...EMPTY_TOKENS };
  let cost: EvalCostRecord = { ...EMPTY_COST };
  let doneReceived = false;

  const addStep2Tool = (name: string) => {
    if (STEP2_TOOLS.has(name)) step2Set.add(name);
  };

  const applyMeta = (payload: Record<string, unknown>) => {
    if (typeof payload.conversationId === "string" && payload.conversationId) conversationId = payload.conversationId;
    if (typeof payload.modelUsed === "string" && payload.modelUsed) modelUsed = payload.modelUsed;
    if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
      failoverTransitions.add(`${payload.fallbackFrom}->${modelUsed}`);
    }
    const parsedTokens = parseTokenUsage(payload);
    if (parsedTokens) tokens = parsedTokens;
    const parsedCost = parseCostRecord(payload);
    if (parsedCost) cost = parsedCost;
    const outcome = payload.turnOutcome as { status?: unknown } | undefined;
    if (outcome && typeof outcome.status === "string" && outcome.status) agentStatus = outcome.status;
  };

  const handleEvent = (eventName: string, payload: Record<string, unknown>) => {
    if (eventName === "meta") applyMeta(payload);
    else if (eventName === "done") {
      doneReceived = true;
      applyMeta(payload);
    } else if (eventName === "tool_call") {
      const name = String(payload.name || payload.tool || "");
      if (name) {
        toolsCalled += 1;
        addStep2Tool(name);
      }
    } else if (eventName === "command_request" && typeof payload.exitCode === "number" && payload.exitCode !== 0) {
      toolErrors += 1;
    } else if (eventName === "error") {
      streamError = redactSecrets(String(payload.message || "stream error"), [params.token]);
    }
  };

  try {
    const res = await fetch(`${params.baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.token}` },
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
        httpStatus: res.status,
        modelUsed,
        toolsCalled: 0,
        toolErrors: 0,
        step2ToolsUsed: [],
        hashAnchoredEdits: 0,
        failovers: 0,
        agentStatus: res.status === 401 ? "blocked" : "failed",
        agentClaimedSuccess: false,
        timedOut: false,
        tokens: { ...EMPTY_TOKENS },
        cost: { ...EMPTY_COST },
        error: `HTTP ${res.status}`,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "";

    const processLine = (line: string) => {
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith("data:")) return;
      const rawData = line.slice(5).trim();
      if (!rawData) return;
      try {
        handleEvent(currentEvent, JSON.parse(rawData) as Record<string, unknown>);
      } catch {
        // Skip malformed SSE JSON line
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

    const reconciled = reconcileWithTraces({
      cwd: params.cwd,
      conversationId,
      toolsCalled,
      toolErrors,
      failovers: failoverTransitions.size,
      modelUsed,
      addStep2Tool,
    });
    const statusInfo = resolveTurnOk(agentStatus, streamError, doneReceived);

    return {
      ok: statusInfo.ok,
      httpStatus: res.status,
      modelUsed: reconciled.modelUsed,
      toolsCalled: reconciled.toolsCalled,
      toolErrors: reconciled.toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits: 0,
      failovers: reconciled.failovers,
      agentStatus,
      agentClaimedSuccess: statusInfo.claimed,
      timedOut,
      tokens,
      cost,
      ...(streamError ? { error: streamError } : {}),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      modelUsed,
      toolsCalled,
      toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits: 0,
      failovers: failoverTransitions.size,
      agentStatus: timedOut ? "cancelled" : "failed",
      agentClaimedSuccess: false,
      timedOut,
      tokens,
      cost,
      error: redactSecrets(rawMsg, [params.token]),
    };
  } finally {
    clearTimeout(timer);
  }
}
