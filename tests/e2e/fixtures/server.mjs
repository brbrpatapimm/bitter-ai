import http from "node:http";
import { appOrigin, conversationId, fixtureOrigin, fixturePort } from "./settings.mjs";

const timestamp = "2026-01-01T00:00:00.000Z";
const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "playwright@example.invalid",
  user_metadata: { full_name: "Playwright" },
};
const workspace = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Playwright workspace",
  created_at: timestamp,
};
const requests = [];
let firstResponse;

function json(response, body, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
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
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const { message, conversationId: requestedConversationId, fromQueue, queueItemId } = JSON.parse(raw);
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

async function handleRequest(request, response) {
  response.setHeader("Access-Control-Allow-Origin", appOrigin);
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }

  const { pathname } = new URL(request.url, fixtureOrigin);
  switch (pathname) {
    case "/health":
      return json(response, { ok: true });
    case "/auth/v1/user":
      return json(response, user);
    case "/rest/v1/workspaces":
      return json(response, [workspace]);
    case "/rest/v1/profiles":
    case "/rest/v1/conversations":
    case "/rest/v1/files":
      return json(response, []);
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
