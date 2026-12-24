import { NextResponse } from "next/server";
import { listMcpActivity, subscribeMcpActivity } from "@/lib/mcp-server/activity-log";
import { isLoopbackMcpRequest } from "@/lib/mcp-server/request-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isLoopbackMcpRequest(request)) {
    return NextResponse.json(
      { error: "Bitter AI MCP events are restricted to local loopback connections." },
      { status: 403 }
    );
  }

  const url = new URL(request.url);
  if (url.searchParams.get("format") === "json") {
    return NextResponse.json(
      { events: listMcpActivity(50) },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (eventName: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Stream already closed
        }
      };

      send("snapshot", { events: listMcpActivity(50) });
      unsubscribe = subscribeMcpActivity((event) => send("activity", event));
      heartbeat = setInterval(() => send("ping", { ts: Date.now() }), 15_000);
      heartbeat.unref?.();

      request.signal.addEventListener(
        "abort",
        () => {
          if (heartbeat) clearInterval(heartbeat);
          unsubscribe?.();
          try {
            controller.close();
          } catch {
            // Already closed
          }
        },
        { once: true }
      );
    },
    cancel() {
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
