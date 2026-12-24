import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { getTrustedOrigin } from "@/lib/request-security";
import { getBitterDataDir } from "@/lib/mcp-store";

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
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { token?: unknown };
      if (typeof parsed.token === "string" && parsed.token.trim().startsWith("btr_")) return parsed.token.trim();
    } catch {
      // Ignore malformed token file
    }
  }
  return "";
}

interface PromptSseAccum {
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
    case "tool_call":
      if (typeof data.name === "string") {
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
      if (typeof data.conversationId === "string") acc.conversationIdOut = data.conversationId;
      if (typeof data.modelUsed === "string") acc.modelUsedOut = data.modelUsed;
      return;
    case "error":
      if (typeof data.message === "string") acc.streamError = data.message;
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

function buildSendPromptPayload(
  prompt: string,
  args: Record<string, unknown>,
  defaultCwd: string
): Record<string, unknown> {
  const targetCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
  const convId = typeof args.conversation_id === "string" ? args.conversation_id.trim() : "";
  const modelPreset = typeof args.model_preset === "string" ? args.model_preset.trim() : "";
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
    return {
      payload: {
        ok: !acc.streamError,
        conversationId: acc.conversationIdOut,
        modelUsed: acc.modelUsedOut,
        durationMs: Date.now() - startedAt,
        response: acc.responseText.trim(),
        planSteps: acc.planSteps,
        toolsCalled: acc.toolsCalled.slice(0, 40),
        ...(acc.streamError ? { error: acc.streamError } : {}),
      },
      isError: Boolean(acc.streamError && !acc.responseText.trim()),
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
