import { useSyncExternalStore, type ReactNode } from "react";
import { Brain, Code, Eye, FileText, Globe, ImagePlus, Mic, Wrench, type LucideIcon } from "lucide-react";
import { getNumberFormatter } from "@/lib/number-format";
import { toTime, type TimeInput } from "@/lib/relative-time";
import type { Tone } from "@/lib/tones";

// Wingo UI Pro · https://wingo-ui.com/legal/license

// ---------- the chat vocabulary: one shape per idea, shared by every AI component ----------

export type ChatRole = "user" | "assistant" | "system";

// pending: sent, nothing back yet. streaming: text is arriving. stopped: the user pressed stop
export type ChatStatus = "pending" | "streaming" | "complete" | "stopped" | "error";

export type ChatPerson = { id: string; name: string; avatar?: string };

export type ChatAttachment = {
  id: string;
  name: string;
  // mime type, e.g. "image/png", "application/pdf"
  type?: string;
  // bytes
  size?: number;
  url?: string;
  // a thumbnail for images (an object URL while uploading)
  previewUrl?: string;
  status?: "uploading" | "ready" | "error";
  // 0..1 while uploading
  progress?: number;
  error?: string;
};

export type ChatSource = { id: string; title: string; url?: string; snippet?: string; favicon?: string };

export type ToolCallStatus = "pending" | "running" | "complete" | "error" | "canceled" | "awaiting-approval";

export type ToolCall = {
  id: string;
  // the tool id the model called, e.g. "search_invoices"
  name: string;
  // what people read, e.g. "Searching overdue invoices"; falls back to a humanized name
  title?: string;
  description?: string;
  status: ToolCallStatus;
  // the arguments and the result, usually JSON-able; strings are shown as they are
  input?: unknown;
  output?: unknown;
  error?: string;
  startedAt?: TimeInput;
  endedAt?: TimeInput;
  // wins over startedAt / endedAt when the server already measured it
  durationMs?: number;
  logs?: string[];
  // sub-steps of an agent step
  steps?: ToolCall[];
};

export type ChatReasoning = {
  content: string;
  status?: "streaming" | "complete";
  startedAt?: TimeInput;
  endedAt?: TimeInput;
  durationMs?: number;
};

export type ChatFeedback = "up" | "down" | null;

export type ChatMessageData = {
  id: string;
  role: ChatRole;
  // markdown
  content: string;
  status?: ChatStatus;
  createdAt?: TimeInput;
  author?: ChatPerson;
  // the model that wrote an assistant message, shown in its meta line
  model?: string;
  attachments?: ChatAttachment[];
  reasoning?: ChatReasoning;
  toolCalls?: ToolCall[];
  sources?: ChatSource[];
  error?: string;
  feedback?: ChatFeedback;
  edited?: boolean;
  // regenerated answers: which version this is, 1-based, of how many
  branch?: { index: number; count: number };
};

export type AiCapability = "vision" | "tools" | "reasoning" | "web" | "files" | "code" | "image" | "voice";

export type AiModel = {
  id: string;
  name: string;
  provider?: string;
  description?: string;
  icon?: ReactNode;
  // groups in the picker, e.g. the provider or "Rapide" / "Avansate"
  group?: string;
  capabilities?: AiCapability[];
  // tokens
  contextWindow?: number;
  // 1 slow .. 3 fast, 1 cheap .. 3 expensive
  speed?: 1 | 2 | 3;
  cost?: 1 | 2 | 3;
  // per 1M tokens, in `currency` (default USD)
  pricing?: { input: number; output: number; currency?: string };
  badge?: { label: string; tone?: Tone };
  recommended?: boolean;
  isNew?: boolean;
  disabled?: boolean;
  // why it is disabled, e.g. "Available on the Pro plan"
  disabledReason?: string;
  keywords?: string[];
};

export type ChatSuggestion = {
  id: string;
  label: string;
  // the text sent or inserted; defaults to label
  prompt?: string;
  description?: string;
  icon?: ReactNode;
  group?: string;
};

// ---------- capabilities and statuses ----------

export const AI_CAPABILITIES: AiCapability[] = ["vision", "tools", "reasoning", "web", "files", "code", "image", "voice"];

export const AI_CAPABILITY_ICONS: Record<AiCapability, LucideIcon> = {
  vision: Eye,
  tools: Wrench,
  reasoning: Brain,
  web: Globe,
  files: FileText,
  code: Code,
  image: ImagePlus,
  voice: Mic,
};

export const DEFAULT_AI_CAPABILITY_LABELS: Record<AiCapability, string> = {
  vision: "Vision",
  tools: "Tools",
  reasoning: "Reasoning",
  web: "Web search",
  files: "Files",
  code: "Code",
  image: "Image generation",
  voice: "Voice",
};

// success done, info in progress, warning waits for a person, danger failed, neutral queued or canceled
export const TOOL_CALL_STATUS_TONES: Record<ToolCallStatus, Tone> = {
  pending: "neutral",
  running: "info",
  complete: "success",
  error: "danger",
  canceled: "neutral",
  "awaiting-approval": "warning",
};

export const DEFAULT_TOOL_CALL_STATUS_LABELS: Record<ToolCallStatus, string> = {
  pending: "Queued",
  running: "Running",
  complete: "Done",
  error: "Failed",
  canceled: "Canceled",
  "awaiting-approval": "Needs approval",
};

// ---------- tokens ----------

// a fast estimate for hints and meters (about 4 characters per token for Latin text, one per CJK character);
// real counts come from the provider's tokenizer
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let cjk = 0;
  for (const char of text) if (/[　-鿿가-힯＀-￯]/.test(char)) cjk += 1;
  const rest = text.length - cjk;
  return cjk + Math.ceil(rest / 4);
}

// "12.4K" in en-US, "12,4 K" in ro-RO; compact false gives "12,480"
export function formatTokens(count: number, locale?: string, { compact = true }: { compact?: boolean } = {}): string {
  const value = Number.isFinite(count) ? Math.max(0, count) : 0;
  if (!compact || value < 1000) return getNumberFormatter(locale, { maximumFractionDigits: 0 }).format(value);
  return getNumberFormatter(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

// ---------- durations ----------

export type DurationStyle = "long" | "short" | "narrow";

const unit = (value: number, name: "hour" | "minute" | "second", locale: string | undefined, style: DurationStyle, fraction = 0) =>
  getNumberFormatter(locale, { style: "unit", unit: name, unitDisplay: style, maximumFractionDigits: fraction }).format(value);

// "0.4 sec", "2.4 sec", "42 sec", "2 min, 5 sec", "1 hr, 12 min" (short, en-US): tenths below 10 s, then whole units,
// at most two units
export function formatDuration(ms: number, { locale, style = "short" }: { locale?: string; style?: DurationStyle } = {}): string {
  const total = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const seconds = total / 1000;
  if (seconds < 10) return unit(Math.floor(seconds * 10) / 10, "second", locale, style, 1);
  if (seconds < 60) return unit(Math.floor(seconds), "second", locale, style);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = Math.floor(seconds % 60);
    return rest ? `${unit(minutes, "minute", locale, style)} ${unit(rest, "second", locale, style)}` : unit(minutes, "minute", locale, style);
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${unit(hours, "hour", locale, style)} ${unit(rest, "minute", locale, style)}` : unit(hours, "hour", locale, style);
}

// a stopwatch: "0:42", "12:05", "1:02:03"
export function formatTimer(ms: number): string {
  const total = Math.floor((Number.isFinite(ms) ? Math.max(0, ms) : 0) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ms from start to end (or to `now` while it runs); null when the start is unknown
export function getElapsed(
  { startedAt, endedAt, durationMs }: { startedAt?: TimeInput; endedAt?: TimeInput; durationMs?: number },
  now?: number | null,
): number | null {
  if (typeof durationMs === "number" && Number.isFinite(durationMs)) return Math.max(0, durationMs);
  const start = toTime(startedAt);
  if (start === null) return null;
  const end = toTime(endedAt) ?? now ?? null;
  return end === null ? null : Math.max(0, end - start);
}

const ticks = new Map<number, { listeners: Set<() => void>; timer: ReturnType<typeof setInterval> | null }>();

function subscribeTick(interval: number) {
  return (onChange: () => void) => {
    let tick = ticks.get(interval);
    if (!tick) {
      tick = { listeners: new Set(), timer: null };
      ticks.set(interval, tick);
    }
    const entry = tick;
    entry.listeners.add(onChange);
    if (!entry.timer) entry.timer = setInterval(() => entry.listeners.forEach((listener) => listener()), interval);
    return () => {
      entry.listeners.delete(onChange);
      if (!entry.listeners.size && entry.timer) {
        clearInterval(entry.timer);
        entry.timer = null;
      }
    };
  };
}

const idle = () => () => {};
const subscribers = new Map<number, (onChange: () => void) => () => void>();

// one stable subscribe function per interval, so React never resubscribes on a re-render
function tickSubscriber(interval: number) {
  let subscribe = subscribers.get(interval);
  if (!subscribe) {
    subscribe = subscribeTick(interval);
    subscribers.set(interval, subscribe);
  }
  return subscribe;
}

// a clock for live timers ("Thinking… 4 s", a running tool, an agent's elapsed time). ticks every `interval` ms
// only while `running`; null on the server and during hydration so the markup matches, then Date.now()
export function useTicker(running: boolean, interval = 1000): number | null {
  const step = Math.max(100, interval);
  return useSyncExternalStore<number | null>(
    running ? tickSubscriber(step) : idle,
    () => (running ? Math.floor(Date.now() / step) * step : null),
    () => null,
  );
}

// ---------- tool calls ----------

// "search_invoices" / "searchInvoices" → "Search invoices"
export function humanizeToolName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.:/]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

export function getToolCallTitle(call: Pick<ToolCall, "name" | "title">): string {
  return call.title?.trim() || humanizeToolName(call.name);
}

export type ToolCallSummary = { total: number; running: number; complete: number; error: number; pending: number; awaiting: number };

// counts over a list and its sub-steps, for a header like "3 steps · 1 error"
export function summarizeToolCalls(calls: readonly ToolCall[] | null | undefined): ToolCallSummary {
  const out: ToolCallSummary = { total: 0, running: 0, complete: 0, error: 0, pending: 0, awaiting: 0 };
  const walk = (list: readonly ToolCall[]) => {
    for (const call of list) {
      out.total += 1;
      if (call.status === "running") out.running += 1;
      else if (call.status === "complete") out.complete += 1;
      else if (call.status === "error") out.error += 1;
      else if (call.status === "pending") out.pending += 1;
      else if (call.status === "awaiting-approval") out.awaiting += 1;
      if (call.steps?.length) walk(call.steps);
    }
  };
  walk(calls ?? []);
  return out;
}

// input / output as readable text: strings as they are, everything else as indented JSON
export function stringifyToolValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

// ---------- streaming ----------

export type MockStreamOptions = {
  // ms between chunks (default 28)
  delay?: number;
  // "word" keeps words whole (the way models stream), "char" types one character at a time
  chunk?: "word" | "char";
  // wait before the first chunk, like a model's time to first token (default 350)
  firstDelay?: number;
  signal?: AbortSignal;
};

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal?.aborted) return resolve(false);
    const timer = setTimeout(() => resolve(true), ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve(false);
      },
      { once: true },
    );
  });

// a fake model for demos, tests and prototypes: yields `text` in chunks on a timer until done or aborted.
// for await (const delta of mockStream(answer, { signal })) setText((t) => t + delta)
export async function* mockStream(text: string, { delay = 28, chunk = "word", firstDelay = 350, signal }: MockStreamOptions = {}): AsyncGenerator<string> {
  const parts = chunk === "char" ? Array.from(text) : (text.match(/\s*\S+\s*/g) ?? [text]);
  if (!(await wait(firstDelay, signal))) return;
  for (const part of parts) {
    yield part;
    if (!(await wait(delay, signal))) return;
  }
}

// a random-enough id for messages, attachments and tool calls created in the browser (never during render)
export function createChatId(prefix = "msg"): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}
