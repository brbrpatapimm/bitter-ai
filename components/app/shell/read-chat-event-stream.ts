import type { StreamEventHandler } from "./chat-stream-context";

function parseSseFrame(frame: string): { eventName: string; payload: Record<string, unknown> } | null {
  const lines = frame.split(/\r?\n/);
  let eventName = "message";
  let dataLine = "";
  for (const line of lines) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
  }
  if (!dataLine) return null;
  try {
    const parsed = JSON.parse(dataLine);
    if (parsed && typeof parsed === "object") {
      return { eventName, payload: parsed as Record<string, unknown> };
    }
    return null;
  } catch {
    return null;
  }
}

export async function readChatEventStream(body: ReadableStream<Uint8Array>, handlers: Record<string, StreamEventHandler>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (frame: string) => {
    const parsedFrame = parseSseFrame(frame);
    if (!parsedFrame) return;
    const { eventName, payload } = parsedFrame;
    if (Object.hasOwn(handlers, eventName)) handlers[eventName](payload);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      processFrame(frame);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    processFrame(buffer);
  }
}
