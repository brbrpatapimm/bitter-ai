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
    const items = Array.isArray(payload) ? payload : [payload];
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
    const items = Array.isArray(payload) ? payload : [payload];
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
    case "/auth/v1/user":
      return json(response, user);
    case "/rest/v1/workspaces":
      return sendPostgrestRows(request, response, filterRows([workspace], searchParams));
    case "/rest/v1/profiles":
    case "/rest/v1/files":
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
      return json(response, { ok: true });
    }
    case "/test/reset":
      conversationsStore = [];
      messagesStore = [];
      deleteLog.length = 0;
      return json(response, { ok: true });
    case "/test/state":
      return json(response, {
        conversations: conversationsStore,
        messages: messagesStore,
        deleteLog,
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
