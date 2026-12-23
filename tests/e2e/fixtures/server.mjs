import crypto from "node:crypto";
import http from "node:http";
import {
  appOrigin,
  conversationId,
  fixtureOrigin,
  fixturePort,
  userId,
  workspaceId,
} from "./settings.mjs";

const timestamp = "2026-01-01T00:00:00.000Z";
const user = {
  id: userId,
  email: "playwright@example.invalid",
  user_metadata: { full_name: "Playwright" },
};
const workspace = {
  id: workspaceId,
  user_id: userId,
  name: "Playwright workspace",
  created_at: timestamp,
};
const requests = [];
let firstResponse;
let conversationsStore = [];
let messagesStore = [];
const deleteLog = [];
const llmLog = [];
let lastTournamentToolResult = null;
let mockTournamentMode = "all_fail";
let mockLlmScenario = "default";
let heldLlmResponse = null;

function json(response, body, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function sendEvent(response, name, data) {
  response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendOpenAiChunk(response, payload) {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function finishTurn(response, turn, content) {
  sendEvent(response, "done", {
    conversationId,
    turnOutcome: { normal: true, pauseReason: null, pauseDetail: null },
    message: {
      id: `assistant-${turn}`,
      conversation_id: conversationId,
      role: "assistant",
      content,
      model_used: "fixture-model",
      tool_calls: null,
      created_at: timestamp,
    },
  });
  response.end();
}

async function streamChat(request, response) {
  const { message, conversationId: requestedConversationId, fromQueue, queueItemId } =
    await readJsonBody(request);
  requests.push({
    message,
    conversationId: requestedConversationId,
    fromQueue,
    queueItemId,
    firstStreamOpen: Boolean(firstResponse),
  });
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  sendEvent(response, "meta", { conversationId });
  if (requests.length === 1) {
    firstResponse = response;
    sendEvent(response, "delta", { text: "First response is streaming." });
    return;
  }
  const content = "Queued response completed.";
  sendEvent(response, "delta", { text: content });
  finishTurn(response, requests.length, content);
}

async function handleMockOpenAiCompletions(request, response) {
  const body = await readJsonBody(request);
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const allText = msgs.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
  const isCandidate = allText.includes("[TOURNAMENT CANDIDATE #") || allText.includes("[TOURNAMENT CROSS-FAMILY SYNTHESIS]");
  const toolMsgs = msgs.filter((m) => m.role === "tool");
  const lastTool = toolMsgs[toolMsgs.length - 1];
  llmLog.push({ model: body.model, isCandidate, toolCount: toolMsgs.length, stream: Boolean(body.stream) });

  if (isCandidate && mockTournamentMode === "all_fail") {
    return json(response, { error: { message: "Simulated candidate failure in fixture", type: "server_error" } }, 500);
  }

  if (!isCandidate && mockLlmScenario === "rate_limit_429") {
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
    response.end(JSON.stringify({ error: { message: "Rate limit exceeded in fixture", type: "rate_limit_error" } }));
    return;
  }

  if (!isCandidate && mockLlmScenario === "drop_mid_stream" && body.stream) {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const created = Math.floor(Date.now() / 1000);
    sendOpenAiChunk(response, {
      id: "chatcmpl-drop",
      object: "chat.completion.chunk",
      created,
      model: body.model || "gemini-fixture",
      choices: [{ index: 0, delta: { role: "assistant", content: "Partial text before drop." }, finish_reason: null }],
    });
    setTimeout(() => {
      if (!response.destroyed) response.destroy(new Error("Simulated mid-stream provider drop"));
    }, 60);
    return;
  }

  if (!isCandidate && mockLlmScenario === "slow_stream_hold" && body.stream) {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const created = Math.floor(Date.now() / 1000);
    sendOpenAiChunk(response, {
      id: "chatcmpl-hold",
      object: "chat.completion.chunk",
      created,
      model: body.model || "gemini-fixture",
      choices: [{ index: 0, delta: { role: "assistant", content: "Streaming long operation..." }, finish_reason: null }],
    });
    heldLlmResponse = response;
    request.on("close", () => {
      if (heldLlmResponse === response) heldLlmResponse = null;
    });
    return;
  }

  if (!isCandidate && mockLlmScenario === "failed_edit" && !lastTool) {
    const created = Math.floor(Date.now() / 1000);
    const model = body.model || "gemini-fixture";
    if (body.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      sendOpenAiChunk(response, {
        id: "chatcmpl-failed-edit",
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{
              index: 0,
              id: "call_failed_edit_1",
              type: "function",
              function: {
                name: "edit_file",
                arguments: JSON.stringify({ path: "does-not-exist.ts", target: "MISSING_TOKEN", replacement: "NEW_TOKEN" }),
              },
            }],
          },
          finish_reason: null,
        }],
      });
      sendOpenAiChunk(response, {
        id: "chatcmpl-failed-edit",
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      });
      response.write("data: [DONE]\n\n");
      response.end();
      return;
    }
  }

  let parsedTool = null;
  if (lastTool && typeof lastTool.content === "string") {
    try {
      parsedTool = JSON.parse(lastTool.content);
      if (parsedTool && Array.isArray(parsedTool.candidates)) {
        lastTournamentToolResult = parsedTool;
      }
    } catch {
      // Ignore non-JSON tool message
    }
  }

  const shouldCallTournament = !isCandidate && !lastTool && allText.includes("TOURNAMENT_E2E_RUN");
  const replyText =
    mockLlmScenario === "question_ok"
      ? "This workspace contains a local Bitter AI test fixture."
      : mockLlmScenario === "plan_ok"
        ? "Plan:\n1. Inspect workspace structure\n2. Propose changes after approval"
        : mockLlmScenario === "failed_edit" && lastTool
          ? "Could not apply the requested edit because target file was not found."
          : parsedTool
            ? `Tournament completed: ok=${String(parsedTool.ok)} winnerIndex=${String(parsedTool.winnerIndex)} appliedWinner=${String(parsedTool.appliedWinner)}. ${String(parsedTool.winnerReason || "")}`
            : "Fixture local model reply.";

  if (!body.stream) {
    if (shouldCallTournament) {
      return json(response, {
        id: "chatcmpl-fixture-tool",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: body.model || "gemini-fixture",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call_tour_e2e_1",
              type: "function",
              function: {
                name: "solve_with_tournament",
                arguments: JSON.stringify({
                  problem: "Fix note.txt without claiming existing user diff",
                  verify_command: "node --test",
                  candidates: 2,
                  apply_winner: false,
                }),
              },
            }],
          },
          finish_reason: "tool_calls",
        }],
      });
    }
    const nonStreamUsage = { prompt_tokens: 120, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 20 } };
    llmLog[llmLog.length - 1].usage = nonStreamUsage;
    return json(response, {
      id: "chatcmpl-fixture-done",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: body.model || "gemini-fixture",
      choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
      usage: nonStreamUsage,
    });
  }

  response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  const created = Math.floor(Date.now() / 1000);
  const model = body.model || "gemini-fixture";
  if (shouldCallTournament) {
    sendOpenAiChunk(response, {
      id: "chatcmpl-fixture-tool",
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: "call_tour_e2e_1",
            type: "function",
            function: {
              name: "solve_with_tournament",
              arguments: JSON.stringify({
                problem: "Fix note.txt without claiming existing user diff",
                verify_command: "node --test",
                candidates: 2,
                apply_winner: false,
              }),
            },
          }],
        },
        finish_reason: null,
      }],
    });
    sendOpenAiChunk(response, {
      id: "chatcmpl-fixture-tool",
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    });
  } else {
    const streamUsage = { prompt_tokens: 120, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 20 } };
    llmLog[llmLog.length - 1].usage = streamUsage;
    sendOpenAiChunk(response, {
      id: "chatcmpl-fixture-done",
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
    });
    sendOpenAiChunk(response, {
      id: "chatcmpl-fixture-done",
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: streamUsage,
    });
  }
  response.write("data: [DONE]\n\n");
  response.end();
}

function matchesFilter(row, key, expr) {
  const value = row[key];
  if (expr.startsWith("eq.")) return String(value ?? "") === expr.slice(3);
  if (expr.startsWith("neq.")) return String(value ?? "") !== expr.slice(4);
  if (expr.startsWith("in.(") && expr.endsWith(")")) {
    const items = expr
      .slice(4, -1)
      .split(",")
      .map((s) => s.trim().replace(/^"|"$/g, ""));
    return items.includes(String(value ?? ""));
  }
  return true;
}

function filterRows(rows, searchParams) {
  let result = rows.filter((row) => {
    for (const [key, expr] of searchParams.entries()) {
      if (key === "select" || key === "order" || key === "limit" || key === "offset") continue;
      if (!matchesFilter(row, key, expr)) return false;
    }
    return true;
  });
  const order = searchParams.get("order");
  if (order) {
    const [col, dir] = order.split(".");
    const factor = dir === "desc" ? -1 : 1;
    result = [...result].sort((a, b) => String(a[col] ?? "").localeCompare(String(b[col] ?? "")) * factor);
  }
  const limit = Number(searchParams.get("limit"));
  if (Number.isFinite(limit) && limit > 0) {
    result = result.slice(0, limit);
  }
  return result;
}

function sendPostgrestRows(request, response, rows) {
  const accept = String(request.headers.accept ?? "");
  if (accept.includes("application/vnd.pgrst.object+json")) {
    if (rows.length === 0) {
      return json(response, { code: "PGRST116", details: "The result contains 0 rows", message: "No rows" }, 406);
    }
    return json(response, rows[0], 200);
  }
  return json(response, rows, 200);
}

async function handleConversationsTable(request, response, searchParams) {
  if (request.method === "GET") {
    return sendPostgrestRows(request, response, filterRows(conversationsStore, searchParams));
  }
  if (request.method === "PATCH") {
    const patch = await readJsonBody(request);
    const matched = filterRows(conversationsStore, searchParams);
    for (const row of matched) Object.assign(row, patch);
    return sendPostgrestRows(request, response, matched);
  }
  if (request.method === "POST") {
    const payload = await readJsonBody(request);
    const items = (Array.isArray(payload) ? payload : [payload]).map((c) => ({
      id: c.id || crypto.randomUUID(),
      created_at: c.created_at || new Date().toISOString(),
      updated_at: c.updated_at || new Date().toISOString(),
      model_preset: c.model_preset || "balanced",
      ...c,
    }));
    conversationsStore.push(...items);
    return sendPostgrestRows(request, response, items);
  }
  return json(response, [], 200);
}

async function handleMessagesTable(request, response, searchParams) {
  if (request.method === "GET") {
    return sendPostgrestRows(request, response, filterRows(messagesStore, searchParams));
  }
  if (request.method === "DELETE") {
    const matched = filterRows(messagesStore, searchParams);
    const removeIds = new Set(matched.map((m) => m.id));
    messagesStore = messagesStore.filter((m) => !removeIds.has(m.id));
    deleteLog.push({ deletedIds: [...removeIds], at: Date.now() });
    return json(response, matched, 200);
  }
  if (request.method === "PATCH") {
    const patch = await readJsonBody(request);
    const matched = filterRows(messagesStore, searchParams);
    for (const row of matched) Object.assign(row, patch);
    return sendPostgrestRows(request, response, matched);
  }
  if (request.method === "POST") {
    const payload = await readJsonBody(request);
    const now = Date.now();
    const items = (Array.isArray(payload) ? payload : [payload]).map((m, idx) => ({
      id: m.id || crypto.randomUUID(),
      tool_calls: null,
      model_used: null,
      created_at: m.created_at || new Date(now + idx).toISOString(),
      ...m,
    }));
    messagesStore.push(...items);
    return sendPostgrestRows(request, response, items);
  }
  return json(response, [], 200);
}

async function handleRequest(request, response) {
  response.setHeader("Access-Control-Allow-Origin", appOrigin);
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, apikey, Accept, Prefer, x-client-info");

  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }

  const parsedUrl = new URL(request.url, fixtureOrigin);
  const { pathname, searchParams } = parsedUrl;

  switch (pathname) {
    case "/health":
      return json(response, { ok: true });
    case "/v1/models":
      return json(response, {
        data: [
          { id: "gemini-fixture", name: "Fixture Gemini", context_window: 128000, supports_tools: true, available: true },
          { id: "claude-fixture", name: "Fixture Claude", context_window: 128000, supports_tools: true, available: true },
        ],
      });
    case "/v1/chat/completions":
      return handleMockOpenAiCompletions(request, response);
    case "/auth/v1/user":
      return json(response, user);
    case "/rest/v1/workspaces":
      return sendPostgrestRows(request, response, filterRows([workspace], searchParams));
    case "/rest/v1/profiles":
    case "/rest/v1/files":
    case "/rest/v1/cli_tokens":
      return sendPostgrestRows(request, response, []);
    case "/rest/v1/conversations":
      return handleConversationsTable(request, response, searchParams);
    case "/rest/v1/messages":
      return handleMessagesTable(request, response, searchParams);
    case "/test/seed": {
      const body = await readJsonBody(request);
      conversationsStore = Array.isArray(body.conversations) ? body.conversations : [];
      messagesStore = Array.isArray(body.messages) ? body.messages : [];
      deleteLog.length = 0;
      llmLog.length = 0;
      lastTournamentToolResult = null;
      if (typeof body.mockTournamentMode === "string") mockTournamentMode = body.mockTournamentMode;
      if (typeof body.mockLlmScenario === "string") mockLlmScenario = body.mockLlmScenario;
      return json(response, { ok: true });
    }
    case "/test/llm-scenario": {
      const body = await readJsonBody(request);
      if (typeof body.scenario === "string") mockLlmScenario = body.scenario;
      if (body.clearLog) llmLog.length = 0;
      return json(response, { ok: true, scenario: mockLlmScenario });
    }
    case "/test/llm-release": {
      if (heldLlmResponse && !heldLlmResponse.destroyed) {
        const created = Math.floor(Date.now() / 1000);
        sendOpenAiChunk(heldLlmResponse, {
          id: "chatcmpl-late",
          object: "chat.completion.chunk",
          created,
          model: "gemini-fixture",
          choices: [{ index: 0, delta: { content: " Late completion after stop." }, finish_reason: "stop" }],
        });
        heldLlmResponse.write("data: [DONE]\n\n");
        heldLlmResponse.end();
        heldLlmResponse = null;
      }
      return json(response, { ok: true });
    }
    case "/test/reset":
      heldLlmResponse?.destroy();
      heldLlmResponse = null;
      conversationsStore = [];
      messagesStore = [];
      deleteLog.length = 0;
      llmLog.length = 0;
      lastTournamentToolResult = null;
      mockTournamentMode = "all_fail";
      mockLlmScenario = "default";
      return json(response, { ok: true });
    case "/test/state":
      return json(response, {
        conversations: conversationsStore,
        messages: messagesStore,
        deleteLog,
        llmLog,
        lastTournamentToolResult,
      });
    case "/chat":
      if (request.method === "POST") return streamChat(request, response);
      return json(response, requests);
    case "/chat/reset":
      firstResponse?.destroy();
      firstResponse = undefined;
      requests.length = 0;
      return json(response, { ok: true });
    case "/chat/finish":
      if (!firstResponse || firstResponse.destroyed) {
        return json(response, { error: "No active stream" }, 409);
      }
      sendEvent(firstResponse, "delta", { text: " Now it is complete." });
      finishTurn(firstResponse, 1, "First response is streaming. Now it is complete.");
      firstResponse = undefined;
      return json(response, { ok: true });
    default:
      return json(response, { error: "Unknown fixture endpoint" }, 404);
  }
}

http.createServer((request, response) => {
  void handleRequest(request, response).catch((error) => {
    if (response.headersSent) response.destroy(error);
    else json(response, { error: error.message }, 500);
  });
}).listen(fixturePort, "127.0.0.1");
