import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { getTrustedOrigin } from "@/lib/request-security";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

export interface McpToolCallOutcome {
  payload: unknown;
  isError?: boolean;
}

function resolveLocalBitterCliToken(explicitToken?: string, authHeader?: string | null): string {
  const direct = (explicitToken || "").trim();
  if (direct.startsWith("btr_")) return direct;

  if (authHeader?.startsWith("Bearer ")) {
    const hdrToken = authHeader.slice(7).trim();
    if (hdrToken.startsWith("btr_")) return hdrToken;
  }

  for (const envKey of ["BITTER_TOKEN", "BITTER_CLI_TOKEN"] as const) {
    const v = (process.env[envKey] || "").trim();
    if (v.startsWith("btr_")) return v;
  }

  for (const filePath of [
    path.join(getBitterDataDir(), "local-mcp-token.json"),
    path.join(os.homedir(), ".bitter", "config.json"),
  ]) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = readJsonFileSync<{ token?: unknown }>(filePath);
      if (typeof parsed.token === "string" && parsed.token.trim().startsWith("btr_")) return parsed.token.trim();
    } catch {
      // Ignore malformed token file
    }
  }
  return "";
}

interface ChildEvidence {
  groupId: string;
  id: string;
  role?: string;
  status: "running" | "done" | "failed";
  autoSpawned: boolean;
  routingMode?: string;
  requestedModel?: string;
  modelUsed?: string;
  lastAttemptedModel?: string;
  stepsCount?: number;
  durationMs?: number;
  queueWaitMs?: number;
  attemptCount?: number;
  attemptedModels?: string[];
  usageSource?: string;
  tokensTotal?: number;
  failureKind?: string;
  dismissed?: boolean;
}

function classifyFailure(error: unknown): string {
  const message = typeof error === "string" ? error : "";
  if (/abort|cancel/i.test(message)) return "aborted";
  if (/\b401\b|\b403\b|invalid api key|unauthorized|forbidden|authentication/i.test(message)) return "auth";
  if (/\b429\b|rate[\s-]*limit|quota/i.test(message)) return "rate_limit";
  if (/timed?\s*out/i.test(message)) return "timeout";
  if (/cooldown/i.test(message)) return "cooldown";
  if (/budget|allowance/i.test(message)) return "budget";
  if (/empty report/i.test(message)) return "empty_report";
  if (/connection|econn|fetch failed/i.test(message)) return "connection";
  return "unknown";
}

function copyChildMetrics(agent: Record<string, unknown>, item: ChildEvidence) {
  for (const field of ["role", "routingMode", "requestedModel", "modelUsed", "lastAttemptedModel", "usageSource"] as const) {
    const value = agent[field];
    if (typeof value === "string") item[field] = value.slice(0, 160);
  }
  for (const field of ["stepsCount", "durationMs", "queueWaitMs", "tokensTotal"] as const) {
    const value = agent[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) item[field] = value;
  }
  if (Array.isArray(agent.attempts)) {
    item.attemptCount = agent.attempts.length;
    item.attemptedModels = agent.attempts
      .map((a) => (a && typeof a === "object" && typeof (a as Record<string, unknown>).model === "string"
        ? String((a as Record<string, unknown>).model).slice(0, 160)
        : null))
      .filter((v): v is string => Boolean(v))
      .slice(0, 12);
  }
}

// Snapshots repeat during each wave. Do not copy prompts, summaries or raw errors.
function collectChildEvidence(data: Record<string, unknown>, children: Map<string, ChildEvidence>) {
  if (typeof data.id !== "string" || !Array.isArray(data.agents)) return;
  if (data.dismissed === true) {
    for (const item of children.values()) {
      if (item.groupId === data.id) item.dismissed = true;
    }
  }
  for (const raw of data.agents) {
    if (!raw || typeof raw !== "object") continue;
    const agent = raw as Record<string, unknown>;
    if (typeof agent.id !== "string" || /^pending_\d+$/.test(agent.id)) continue;
    const status = agent.status;
    if (status !== "running" && status !== "done" && status !== "failed") continue;
    const key = JSON.stringify([data.id, agent.id]);
    const previous = children.get(key);
    const item: ChildEvidence = {
      ...previous, id: agent.id, groupId: data.id, status,
      autoSpawned: data.autoSpawned === true || previous?.autoSpawned === true,
    };
    copyChildMetrics(agent, item);
    if (status === "failed") {
      item.failureKind =
        typeof agent.failureKind === "string" && agent.failureKind.trim()
          ? agent.failureKind.trim().slice(0, 40)
          : classifyFailure(agent.error);
    } else delete item.failureKind;
    children.set(key, item);
  }
}

interface PromptSseAccum {
  sawDone: boolean;
  children: Map<string, ChildEvidence>;
  toolCallCount: number;
  responseText: string;
  conversationIdOut: string | null;
  modelUsedOut: string | null;
  planSteps: Array<{ title: string; status: string }>;
  toolsCalled: Array<{ name: string; path?: string }>;
  streamError: string | null;
}

function applySseEventPayload(
  eventName: string,
  data: Record<string, unknown>,
  acc: PromptSseAccum
): void {
  switch (eventName) {
    case "delta":
      if (typeof data.text === "string") acc.responseText += data.text;
      return;
    case "replace_text":
      if (typeof data.text === "string") acc.responseText = data.text;
      return;
    case "subagent_update":
      collectChildEvidence(data, acc.children);
      return;
    case "tool_call":
      if (typeof data.name === "string") {
        acc.toolCallCount++;
        if (acc.toolsCalled.length >= 40) return;
        acc.toolsCalled.push({ name: data.name, path: typeof data.path === "string" ? data.path : undefined });
      }
      return;
    case "plan":
      if (Array.isArray(data.steps)) {
        acc.planSteps = data.steps
          .filter((s): s is { title: string; status: string } => Boolean(s && typeof s === "object"))
          .map((s) => ({ title: String(s.title ?? ""), status: String(s.status ?? "pending") }));
      }
      return;
    case "done":
    case "partial_saved":
      if (eventName === "done") acc.sawDone = true;
      if (typeof data.conversationId === "string") acc.conversationIdOut = data.conversationId;
      if (typeof data.modelUsed === "string") acc.modelUsedOut = data.modelUsed;
      return;
    case "error":
      acc.streamError = typeof data.message === "string" && data.message.trim() ? data.message : "Chat stream failed.";
      return;
    default:
      return;
  }
}

function applySseBlock(block: string, acc: PromptSseAccum): void {
  let eventName = "";
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return;

  try {
    const data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
    applySseEventPayload(eventName, data, acc);
  } catch {
    // Ignore malformed SSE JSON payload
  }
}

function pickNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function buildSendPromptPayload(
  prompt: string,
  args: Record<string, unknown>,
  defaultCwd: string
): Record<string, unknown> {
  const targetCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
  const convId = typeof args.conversation_id === "string" ? args.conversation_id.trim() : "";
  const modelPreset = pickNonEmptyString(args.model_preset, args.modelPreset, args.model);
  return {
    message: prompt,
    executionMode: args.execution_mode === "plan" ? "plan" : "auto",
    localContext: { enabled: true, cwd: targetCwd },
    clientRequestId: crypto.randomUUID(),
    ...(convId ? { conversationId: convId } : {}),
    ...(modelPreset ? { modelPreset } : {}),
  };
}

async function consumeChatSseStream(res: Response): Promise<PromptSseAccum> {
  const acc: PromptSseAccum = {
    sawDone: false, children: new Map(), toolCallCount: 0,
    responseText: "", conversationIdOut: null, modelUsedOut: null, planSteps: [], toolsCalled: [], streamError: null,
  };
  const reader = res.body?.getReader();
  if (!reader) return acc;
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? "";
    for (const b of blocks) applySseBlock(b, acc);
  }
  if (buffer.trim()) applySseBlock(buffer, acc);
  return acc;
}

export async function handleBitterSendPrompt(
  args: Record<string, unknown>,
  defaultCwd: string,
  request: Request
): Promise<McpToolCallOutcome> {
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) return { payload: { ok: false, error: "prompt is required for bitter_send_prompt" }, isError: true };

  const token = resolveLocalBitterCliToken(
    typeof args.cli_token === "string" ? args.cli_token : undefined,
    request.headers.get("authorization")
  );
  const cookieHdr = request.headers.get("cookie") || "";
  if (!token && !cookieHdr) {
    return {
      payload: {
        ok: false,
        needsAuth: true,
        error:
          "No local Bitter AI CLI token found. Open Bitter AI -> Settings -> Tokens and click Create Token once (it auto-saves locally for MCP), or pass `cli_token: 'btr_...'`.",
      },
      isError: true,
    };
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const onRequestAbort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) {
    controller.abort(request.signal.reason);
  } else {
    request.signal.addEventListener("abort", onRequestAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("bitter_send_prompt timed out")), 420_000);
  try {
    const chatRes = await fetch(`${getTrustedOrigin(request)}/api/chat`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookieHdr ? { Cookie: cookieHdr } : {}),
      },
      body: JSON.stringify(buildSendPromptPayload(prompt, args, defaultCwd)),
    });

    if (!chatRes.ok) {
      const errBody = await chatRes.text().catch(() => "");
      return {
        payload: { ok: false, status: chatRes.status, error: errBody.slice(0, 400) || `HTTP ${chatRes.status} from /api/chat` },
        isError: true,
      };
    }

    const acc = await consumeChatSseStream(chatRes);
    controller.signal.throwIfAborted();
    if (!acc.sawDone && !acc.streamError) acc.streamError = "Chat stream ended before done.";
    return {
      payload: {
        ok: !acc.streamError,
        conversationId: acc.conversationIdOut,
        modelUsed: acc.modelUsedOut,
        durationMs: Date.now() - startedAt,
        response: acc.responseText.trim(),
        planSteps: acc.planSteps,
        toolsCalled: acc.toolsCalled,
        toolCallCount: acc.toolCallCount,
        toolsTruncated: acc.toolCallCount > acc.toolsCalled.length,
        subagents: [...acc.children.values()],
        ...(acc.streamError ? { error: acc.streamError } : {}),
      },
      isError: Boolean(acc.streamError),
    };
  } catch (err) {
    if (request.signal.aborted) {
      return {
        payload: {
          ok: false,
          aborted: true,
          durationMs: Date.now() - startedAt,
          error: "Request aborted by client.",
        },
        isError: true,
      };
    }
    throw err;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", onRequestAbort);
  }
}
