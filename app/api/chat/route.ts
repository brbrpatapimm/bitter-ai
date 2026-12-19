import { runChatTurn } from "@/lib/chat/turn-orchestrator";
import { prepareChatTurn } from "@/lib/chat/prepare-chat-turn";
import { chatSchema } from "@/lib/chat/request-schema";
import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";

export async function POST(request: Request) {
  const reqStartMs = Date.now();
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = chatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid chat payload" }, { status: 400 });
  }

  const prepared = await prepareChatTurn(auth, parsed.data);
  if (prepared instanceof Response) return prepared;

  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => runChatTurn(request, controller, prepared),
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Bitter-Setup-Ms": String(Date.now() - reqStartMs),
    },
  });
}
