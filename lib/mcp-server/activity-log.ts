import "server-only";
import crypto from "node:crypto";
import { redactSecrets } from "@/lib/secret-mask";

export type McpActivityStatus = "running" | "ok" | "error";

export interface McpActivityEvent {
  id: string;
  toolName: string;
  status: McpActivityStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  summary: string;
  conversationId: string | null;
  error: string | null;
}

type ActivityListener = (event: McpActivityEvent) => void;

interface McpActivityBus {
  events: McpActivityEvent[];
  listeners: Set<ActivityListener>;
}

const MAX_EVENTS = 80;
const globalRef = globalThis as typeof globalThis & { __bitterMcpActivityBus?: McpActivityBus };

function getBus(): McpActivityBus {
  if (!globalRef.__bitterMcpActivityBus) {
    globalRef.__bitterMcpActivityBus = { events: [], listeners: new Set() };
  }
  return globalRef.__bitterMcpActivityBus;
}

function summarizeArgs(toolName: string, args: Record<string, unknown>): string {
  for (const key of ["prompt", "command", "path", "input_pdf", "query", "topic", "url", "name", "conversation_id"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      return redactSecrets(`${key}: ${val.trim().replace(/\s+/g, " ").slice(0, 120)}`);
    }
  }
  const keys = Object.keys(args).filter((k) => k !== "cli_token");
  return keys.length > 0 ? redactSecrets(`args: ${keys.join(", ")}`) : toolName;
}

function upsertAndEmit(event: McpActivityEvent): McpActivityEvent {
  const bus = getBus();
  const idx = bus.events.findIndex((e) => e.id === event.id);
  if (idx >= 0) bus.events[idx] = event;
  else {
    bus.events.push(event);
    if (bus.events.length > MAX_EVENTS) bus.events.splice(0, bus.events.length - MAX_EVENTS);
  }
  for (const listener of bus.listeners) {
    try {
      listener(event);
    } catch {
      // Never let a disconnected UI listener affect MCP execution
    }
  }
  return event;
}

export function recordMcpActivityStart(toolName: string, args: Record<string, unknown>): McpActivityEvent {
  const now = Date.now();
  return upsertAndEmit({
    id: `mcp_${crypto.randomBytes(5).toString("hex")}`,
    toolName,
    status: "running",
    startedAt: now,
    finishedAt: null,
    durationMs: null,
    summary: summarizeArgs(toolName, args),
    conversationId: typeof args.conversation_id === "string" ? args.conversation_id.trim() || null : null,
    error: null,
  });
}

export function recordMcpActivityFinish(
  started: McpActivityEvent,
  outcome: { ok: boolean; payload?: unknown; error?: string }
): McpActivityEvent {
  const finishedAt = Date.now();
  let conversationId = started.conversationId;
  if (outcome.payload && typeof outcome.payload === "object") {
    const conv = (outcome.payload as Record<string, unknown>).conversationId;
    if (typeof conv === "string" && conv.trim()) conversationId = conv.trim();
  }
  const rawErr =
    outcome.error ??
    (!outcome.ok && outcome.payload && typeof outcome.payload === "object"
      ? String((outcome.payload as Record<string, unknown>).error ?? "")
      : "");
  return upsertAndEmit({
    ...started,
    status: outcome.ok ? "ok" : "error",
    finishedAt,
    durationMs: Math.max(0, finishedAt - started.startedAt),
    conversationId,
    error: rawErr ? redactSecrets(rawErr.slice(0, 200)) : null,
  });
}

export function listMcpActivity(limit = 40): McpActivityEvent[] {
  const bus = getBus();
  return bus.events.slice(-Math.max(1, Math.min(MAX_EVENTS, limit))).reverse();
}

export function subscribeMcpActivity(listener: ActivityListener): () => void {
  const bus = getBus();
  bus.listeners.add(listener);
  return () => {
    bus.listeners.delete(listener);
  };
}

export function clearMcpActivityForTest(): void {
  getBus().events.length = 0;
}
