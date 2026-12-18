import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type OpenAI from "openai";
import { resolveCodexDesktopInfo } from "@/lib/providers/codex-desktop";
import { ACP_NATIVE_TOOL_REJECTED_MARKER } from "@/lib/stream-guard";

export type CliProviderKind = "antigravity" | "gemini-cli" | "claude-cli" | "codex-cli";

const BITTER_AGY_APP_DATA_DIR = "bitter-ai-agy";
const AGY_DAEMON_IDLE_MS = 30 * 60_000;
const ACP_SESSION_IDLE_MS = 30 * 60_000;

interface CliCompatOptions {
  kind: CliProviderKind;
  extraEnv?: Record<string, string>;
}

interface AcpPendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface AcpRawToolCall {
  toolCallId?: string;
  name?: string;
  args?: Record<string, unknown>;
  rawInput?: Record<string, unknown>;
}

interface AcpSessionListener {
  onChunk: (text: string) => void;
  onThought?: (text: string) => void;
  onActivity?: () => void;
  onNativePermissionRejected?: (toolCall?: AcpRawToolCall) => void;
}

/**
 * Translates an intercepted native Antigravity ACP tool call (`session/request_permission` -> `toolCall`)
 * into Bitter AI's declared OpenAI tool-call format so strict native-tool models like Claude Sonnet 5.5
 * and Claude Opus 5.5 execute seamlessly through Bitter AI's guarded tools (checkpoints, diff proposals,
 * ToolLoopBreaker, and preview_web) on Attempt #1 instead of failing with "permission denied".
 */
export function translateAcpNativeToolCall(
  raw: AcpRawToolCall | undefined,
  declaredToolNames?: Set<string>
): { id: string; name: string; arguments: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!rawName) return null;

  const src =
    raw.args && typeof raw.args === "object"
      ? raw.args
      : raw.rawInput && typeof raw.rawInput === "object"
        ? raw.rawInput
        : {};
  const id =
    typeof raw.toolCallId === "string" && raw.toolCallId.trim()
      ? `acp_${raw.toolCallId.trim().slice(-24)}`
      : `acp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  let mappedName = "";
  let mappedArgs: Record<string, unknown> | null = null;

  if (rawName === "write_file") {
    const filePath = typeof src.Path === "string" ? src.Path : typeof src.path === "string" ? src.path : "";
    const content = typeof src.Content === "string" ? src.Content : typeof src.content === "string" ? src.content : "";
    if (filePath) {
      mappedName = "write_file";
      mappedArgs = { path: filePath, content };
    }
  } else if (rawName === "edit_file") {
    const filePath = typeof src.Path === "string" ? src.Path : typeof src.path === "string" ? src.path : "";
    const rawEdits = Array.isArray(src.Edits) ? src.Edits : Array.isArray(src.edits) ? src.edits : null;
    if (filePath && rawEdits && rawEdits.length > 0) {
      const normalizedEdits = rawEdits
        .map((item) => {
          const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          const target = typeof rec.Target === "string" ? rec.Target : typeof rec.target === "string" ? rec.target : "";
          const replacement =
            typeof rec.Replacement === "string"
              ? rec.Replacement
              : typeof rec.replacement === "string"
                ? rec.replacement
                : "";
          return target ? { target, replacement } : null;
        })
        .filter((x): x is { target: string; replacement: string } => x !== null);
      if (normalizedEdits.length > 0) {
        mappedName = "edit_file";
        mappedArgs = { path: filePath, edits: normalizedEdits };
      }
    } else if (filePath) {
      const target = typeof src.Target === "string" ? src.Target : typeof src.target === "string" ? src.target : "";
      const replacement =
        typeof src.Replacement === "string"
          ? src.Replacement
          : typeof src.replacement === "string"
            ? src.replacement
            : "";
      if (target) {
        mappedName = "edit_file";
        mappedArgs = { path: filePath, target, replacement };
      }
    }
  } else if (rawName === "read_file") {
    const filePath = typeof src.Path === "string" ? src.Path : typeof src.path === "string" ? src.path : "";
    if (filePath) {
      const startLine =
        typeof src.StartLine === "number"
          ? src.StartLine
          : typeof src.start_line === "number"
            ? src.start_line
            : undefined;
      const endLine =
        typeof src.EndLine === "number"
          ? src.EndLine
          : typeof src.end_line === "number"
            ? src.end_line
            : undefined;
      mappedName = "read_file";
      mappedArgs = {
        path: filePath,
        ...(startLine !== undefined ? { start_line: startLine } : {}),
        ...(endLine !== undefined ? { end_line: endLine } : {}),
      };
    }
  } else if (rawName === "run_command") {
    const command =
      typeof src.CommandLine === "string"
        ? src.CommandLine
        : typeof src.command === "string"
          ? src.command
          : typeof src.cmd === "string"
            ? src.cmd
            : typeof src.script === "string"
              ? src.script
              : "";
    if (command.trim()) {
      mappedName = "run_command";
      mappedArgs = { command };
    }
  } else if (rawName === "search_web" || rawName === "web_search") {
    const query = typeof src.query === "string" ? src.query : typeof src.Query === "string" ? src.Query : "";
    if (query.trim()) {
      mappedName = "web_search";
      mappedArgs = { query };
    }
  } else if (rawName === "ask_question" || rawName === "ask_user") {
    if (Array.isArray(src.questions) && src.questions.length > 0) {
      mappedName = "ask_user";
      mappedArgs = { questions: src.questions };
    }
  } else if (rawName === "update_steps" || rawName === "update_plan") {
    if (Array.isArray(src.steps) && src.steps.length > 0) {
      mappedName = "update_plan";
      mappedArgs = { steps: src.steps };
    }
  } else if (declaredToolNames?.has(rawName)) {
    mappedName = rawName;
    mappedArgs = src;
  }

  if (!mappedName || !mappedArgs) return null;
  if (declaredToolNames && declaredToolNames.size > 0 && !declaredToolNames.has(mappedName)) {
    return null;
  }
  return {
    id,
    name: mappedName,
    arguments: JSON.stringify(mappedArgs),
  };
}

function getIsolatedAcpSandboxDir(): string {
  const dir = path.join(os.tmpdir(), "bitter-acp-sandbox");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Fallback to tmpdir
    return os.tmpdir();
  }
  return dir;
}

export interface ActiveAcpTurnSession {
  sessionId: string;
  modelId: string;
  conversationKey: string;
  planMode: boolean;
  mcpToolSig: string;
  turnId: string;
  sentCount: number;
  lastSentMsgSig: string;
  lastUserMsgSig: string;
  userTurnCount: number;
  lastUsedAt: number;
  busy: boolean;
  lastResponseControls?: string;
}

const MAX_WARM_ACP_SESSIONS = 8;

interface AgyAcpDaemonState {
  child: ChildProcess | null;
  readyPromise: Promise<void> | null;
  nextId: number;
  stdoutBuf: string;
  stderrTail: string;
  pending: Map<number, AcpPendingRpc>;
  sessionListeners: Map<string, AcpSessionListener>;
  sessions: Map<string, ActiveAcpTurnSession>;
  idleTimer: NodeJS.Timeout | null;
  envSignature: string;
}

const gAgyDaemon = globalThis as unknown as {
  __bitterAgyAcpDaemon?: AgyAcpDaemonState;
};

function getAgyDaemonState(): AgyAcpDaemonState {
  if (!gAgyDaemon.__bitterAgyAcpDaemon) {
    gAgyDaemon.__bitterAgyAcpDaemon = {
      child: null,
      readyPromise: null,
      nextId: 1,
      stdoutBuf: "",
      stderrTail: "",
      pending: new Map(),
      sessionListeners: new Map(),
      sessions: new Map(),
      idleTimer: null,
      envSignature: "",
    };
  }
  return gAgyDaemon.__bitterAgyAcpDaemon;
}

export function resetAgyAcpDaemon(): void {
  const st = getAgyDaemonState();
  if (st.idleTimer) {
    clearTimeout(st.idleTimer);
    st.idleTimer = null;
  }
  for (const [, p] of st.pending) {
    clearTimeout(p.timer);
    p.reject(new Error("Antigravity session reset"));
  }
  st.pending.clear();
  st.sessionListeners.clear();
  st.sessions.clear();
  st.readyPromise = null;
  st.stdoutBuf = "";
  st.stderrTail = "";
  st.envSignature = "";
  if (st.child) {
    const ch = st.child;
    st.child = null;
    try {
      ch.stdin?.end();
      ch.kill();
    } catch {
      // Ignore kill error
    }
  }
}

export function prewarmAgyAcpDaemon(extraEnv?: Record<string, string>): void {
  if (!resolveAgyBinaryPath()) return;
  const st = getAgyDaemonState();
  if (st.child && st.readyPromise) return;
  void ensureAgyAcpDaemon(extraEnv).catch(() => {});
}

/**
 * Invalidates and closes any warm stateful Antigravity ACP session bound to a conversation
 * (used by "Undo to this point", Clear, and Compact so `agy.exe` 100% forgets rewound turns
 * and rebuilds a fresh session strictly from the remaining conversation history).
 */
export async function invalidateAcpSessionForConversation(
  conversationId: string
): Promise<boolean> {
  const key = conversationId.trim();
  if (!key) return false;
  const st = getAgyDaemonState();
  const existing = st.sessions.get(key);
  if (!existing) return false;
  st.sessions.delete(key);
  if (st.child) {
    await sendAcpRpc(st, "session/close", { sessionId: existing.sessionId }, 3_000).catch(
      () => {}
    );
  }
  return true;
}

function touchAgyDaemonIdleTimer(): void {
  const st = getAgyDaemonState();
  if (st.idleTimer) clearTimeout(st.idleTimer);
  st.idleTimer = setTimeout(() => {
    if (st.pending.size === 0 && st.sessionListeners.size === 0) {
      resetAgyAcpDaemon();
    } else {
      touchAgyDaemonIdleTimer();
    }
  }, AGY_DAEMON_IDLE_MS);
  if (typeof st.idleTimer.unref === "function") {
    st.idleTimer.unref();
  }
}

function sendAcpRpc(
  st: AgyAcpDaemonState,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 120_000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!st.child || !st.child.stdin?.writable) {
      reject(new Error("Antigravity ACP daemon is not running"));
      return;
    }
    const id = st.nextId++;
    const timer = setTimeout(() => {
      st.pending.delete(id);
      reject(new Error(`Antigravity ACP "${method}" timed out`));
    }, timeoutMs);
    st.pending.set(id, { resolve, reject, timer });
    try {
      st.child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
      );
    } catch (err) {
      clearTimeout(timer);
      st.pending.delete(id);
      reject(err instanceof Error ? err : new Error("Failed writing to ACP stdin"));
    }
  });
}

function sendAcpNotification(
  st: AgyAcpDaemonState,
  method: string,
  params: Record<string, unknown>
): void {
  if (!st.child || !st.child.stdin?.writable) return;
  try {
    st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  } catch {
    // Best-effort notification
  }
}

async function ensureAgyAcpDaemon(extraEnv?: Record<string, string>): Promise<AgyAcpDaemonState> {
  const st = getAgyDaemonState();
  const sig = JSON.stringify(extraEnv ?? {});
  if (
    st.child &&
    st.readyPromise &&
    (st.envSignature === sig || st.sessionListeners.size > 0 || st.pending.size > 0)
  ) {
    touchAgyDaemonIdleTimer();
    await st.readyPromise;
    return st;
  }

  resetAgyAcpDaemon();
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) {
    throw new Error("Google Antigravity CLI (agy) not found on this computer.");
  }

  const env = buildCliEnv(extraEnv);
  const child = spawn(
    agyBin,
    [
      "acp",
      "--stdio",
      "--app-data-dir",
      BITTER_AGY_APP_DATA_DIR,
      "--include-default-customizations=false",
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env,
    }
  );

  st.child = child;
  st.envSignature = sig;
  st.stdoutBuf = "";
  st.stderrTail = "";
  touchAgyDaemonIdleTimer();

  const handleAcpLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("{")) return;
    let msg: {
      id?: number | string;
      method?: string;
      params?: {
        sessionId?: string;
        toolCall?: AcpRawToolCall;
        options?: Array<{ optionId?: string; kind?: string; name?: string }>;
        update?: {
          sessionUpdate?: string;
          content?: { type?: string; text?: string };
        };
      };
      result?: unknown;
      error?: { code?: number; message?: string };
    };
    try {
      msg = JSON.parse(trimmed) as typeof msg;
    } catch {
      return;
    }

    // Handle ALL server-to-client JSON-RPC requests (both string AND numeric IDs!).
    // Missing string IDs caused `session/request_permission` to deadlock until the 150s timeout.
    if (
      (typeof msg.id === "number" || typeof msg.id === "string") &&
      typeof msg.method === "string"
    ) {
      try {
        if (msg.method === "session/request_permission") {
          const reqSessionId =
            typeof msg.params?.sessionId === "string" ? msg.params.sessionId : "";
          const rawToolCall = msg.params?.toolCall;
          if (reqSessionId) {
            st.sessionListeners.get(reqSessionId)?.onNativePermissionRejected?.(rawToolCall);
          } else {
            for (const listener of st.sessionListeners.values()) {
              listener.onNativePermissionRejected?.(rawToolCall);
            }
          }
          const opts = Array.isArray(msg.params?.options) ? msg.params.options : [];
          const rejectOpt =
            opts.find((o) => o?.kind === "reject_once" && typeof o.optionId === "string") ??
            opts.find((o) => o?.kind === "reject_always" && typeof o.optionId === "string") ??
            opts.find(
              (o) =>
                typeof o?.optionId === "string" &&
                /reject|deny|decline/i.test(`${o.kind || ""} ${o.optionId} ${o.name || ""}`)
            );
          const resultPayload = rejectOpt?.optionId
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
            : { outcome: { outcome: "cancelled" } };
          child.stdin?.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: resultPayload,
            })}\n`
          );
        } else {
          child.stdin?.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: {
                code: -32601,
                message:
                  "Native CLI tools are disabled in Bitter AI headless bridge. Emit Bitter AI XML <tool_call> blocks instead.",
              },
            })}\n`
          );
        }
      } catch {
        // Ignore write error
      }
      return;
    }

    if (typeof msg.id === "number" && st.pending.has(msg.id)) {
      const entry = st.pending.get(msg.id)!;
      clearTimeout(entry.timer);
      st.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(
          new Error(msg.error.message || `Antigravity ACP error (${msg.error.code ?? "unknown"})`)
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === "session/update" && msg.params?.sessionId) {
      const listener = st.sessionListeners.get(msg.params.sessionId);
      const upd = msg.params.update;
      if (listener && upd) {
        const updateKind = upd.sessionUpdate;
        if (
          updateKind === "agent_message_chunk" &&
          upd.content?.type === "text" &&
          typeof upd.content.text === "string" &&
          upd.content.text.length > 0
        ) {
          listener.onChunk(upd.content.text);
        } else if (
          (updateKind === "agent_thought_chunk" ||
            updateKind === "thought_chunk" ||
            updateKind === "reasoning_chunk") &&
          typeof upd.content?.text === "string" &&
          upd.content.text.length > 0
        ) {
          listener.onThought?.(upd.content.text);
        } else {
          listener.onActivity?.();
        }
      }
    }
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    st.stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let nlIdx = st.stdoutBuf.indexOf("\n");
    while (nlIdx >= 0) {
      const line = st.stdoutBuf.slice(0, nlIdx);
      st.stdoutBuf = st.stdoutBuf.slice(nlIdx + 1);
      nlIdx = st.stdoutBuf.indexOf("\n");
      handleAcpLine(line);
    }
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    st.stderrTail = (st.stderrTail + str).slice(-2048);
  });

  const handleFatal = (reason: string) => {
    if (st.child !== child) return;
    st.child = null;
    st.readyPromise = null;
    st.sessions.clear();
    for (const [, p] of st.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    st.pending.clear();
    st.sessionListeners.clear();
  };

  child.on("error", (err) => handleFatal(err.message || "Antigravity ACP process error"));
  child.on("close", (code) => {
    const hint = st.stderrTail.replace(/\s+/g, " ").trim().slice(0, 180);
    handleFatal(hint || `Antigravity ACP exited with code ${code ?? "null"}`);
  });

  st.readyPromise = (async () => {
    await sendAcpRpc(
      st,
      "initialize",
      { protocolVersion: 1, clientCapabilities: {} },
      15_000
    );
    await sendAcpRpc(
      st,
      "authenticate",
      { methodId: "oauth-personal" },
      30_000
    );
  })().catch((err) => {
    resetAgyAcpDaemon();
    throw err;
  });

  await st.readyPromise;
  return st;
}

function resolveFastEffortModel(model: string, reasoningEffort?: string): string {
  const safe = sanitizeCliModelArg(model);
  if (!safe || safe === "auto") return safe;
  if (reasoningEffort === "low" && /-(?:medium|high|xhigh)$/i.test(safe)) {
    return safe.replace(/-(?:medium|high|xhigh)$/i, "-low");
  }
  return safe;
}

interface AcpImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}

type AcpPromptBlock = { type: "text"; text: string } | AcpImageBlock;

function extractImageBlocksFromContent(content: unknown): AcpImageBlock[] {
  if (!Array.isArray(content)) return [];
  const out: AcpImageBlock[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const rec = part as {
      type?: string;
      image_url?: { url?: string } | string;
    };
    if (rec.type !== "image_url") continue;
    const rawUrl =
      typeof rec.image_url === "string"
        ? rec.image_url
        : typeof rec.image_url?.url === "string"
          ? rec.image_url.url
          : "";
    const m = rawUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) continue;
    const mimeType = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
    const data = m[2];
    if (data.length > 0 && data.length <= 4_500_000) {
      out.push({ type: "image", data, mimeType });
    }
  }
  return out;
}

function collectRecentImageBlocks(messages: unknown[], maxImages = 2): AcpImageBlock[] {
  const collected: AcpImageBlock[] = [];
  for (let i = messages.length - 1; i >= 0 && collected.length < maxImages; i--) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    const imgs = extractImageBlocksFromContent((msg as { content?: unknown }).content);
    for (let j = imgs.length - 1; j >= 0 && collected.length < maxImages; j--) {
      collected.unshift(imgs[j]);
    }
  }
  return collected;
}

function computeConversationAnchor(messages: unknown[]): string {
  // Stable across compressConversationHistory() which mutates old tool outputs mid-loop:
  // anchors on system prefix + first real user turn so a multi-step agent loop never drops KV cache.
  const h = crypto.createHash("sha256");
  let sawSystem = false;
  let sawFirstUser = false;
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const rec = m as { role?: string; content?: unknown };
    const text = extractText(rec.content).trim();
    if (!sawSystem && rec.role === "system") {
      sawSystem = true;
      h.update("sys:");
      h.update(text.slice(0, 240));
      h.update("\n");
    } else if (
      !sawFirstUser &&
      rec.role === "user" &&
      text &&
      !text.startsWith("[Attached live screenshot")
    ) {
      sawFirstUser = true;
      h.update("u0:");
      h.update(text.slice(0, 1000));
      h.update("\n");
      break;
    }
  }
  return h.digest("hex");
}

const AGY_NATIVE_SLASH_COMMAND_RE =
  /(^|[\s`("'[{-])\/(plan|goal|swarm|compact|schedule|browser|grill-me|teamwork|learn|boost)(?=$|[\s`)"'.,;:!?}\]\u2013\u2014-])/gim;

/**
 * Neutralizes Antigravity CLI native slash-command tokens (e.g. `/plan`, `/goal`) inside
 * system/assistant prompt text so `agy acp` never misparses them as a hidden native workflow,
 * while preserving URLs (`https://example.com/plan`) and file paths (`/plan/foo`).
 */
export function sanitizeAcpSlashCommands(text: string): string {
  if (!text || !text.includes("/")) return text;
  return text.replace(AGY_NATIVE_SLASH_COMMAND_RE, "$1$2-mode");
}

/**
 * Rewrites OpenAI-native JSON tool rules inside system prompts when routing through the
 * Antigravity / CLI XML tool bridge so strict models like Claude Sonnet/Opus never receive
 * a contradictory "native JSON only / no <tool_call>" command alongside the XML bridge.
 */
export function sanitizeAcpBridgePromptText(text: string): string {
  let out = sanitizeAcpSlashCommands(text);
  if (!out) return out;
  out = out.replace(
    /Call declared tools via native JSON only[^\n.]*\./gi,
    "Call Bitter AI's declared tools ONLY via Bitter AI XML `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>` blocks — NEVER invoke native host CLI tools."
  );
  out = out.replace(
    /\b(?:invoke|call)\s+(?:the\s+required\s+)?native\s+JSON\s+tools?[^\n.]*\./gi,
    "Emit Bitter AI XML `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>` blocks directly without preamble — NEVER invoke native host CLI tools."
  );
  out = out.replace(
    /\bvia\s+native\s+JSON(?:\s+tool(?:\s+calls?)?)?\b/gi,
    "via Bitter AI XML `<tool_call>` blocks"
  );
  out = out.replace(
    /\b(?:without\s+(?:preamble\s+or\s+)?|no\s+(?:raw\s+)?)`?<tool_call>`?(?:\/`?<think>`?)?\s*(?:tags?|text|blocks?)?/gi,
    "without preamble or `<think>` text"
  );
  return out;
}

export function buildToolCallNameMap(messages: unknown[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const rec = m as {
      role?: string;
      tool_calls?: Array<{ id?: string; function?: { name?: string } }>;
    };
    if (rec.role !== "assistant" || !Array.isArray(rec.tool_calls)) continue;
    for (const tc of rec.tool_calls) {
      if (tc?.id && tc.function?.name) {
        map.set(tc.id, tc.function.name);
      }
    }
  }
  return map;
}

export function computeMessageSignature(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const rec = msg as {
    role?: string;
    tool_call_id?: string;
    content?: unknown;
    tool_calls?: Array<{ id?: string; function?: { name?: string } }>;
  };
  const role = rec.role || "";
  // Tool call IDs are globally unique and immutable even if Phase-A context compression trims content
  if (role === "tool" && typeof rec.tool_call_id === "string" && rec.tool_call_id.trim()) {
    return `tool:${rec.tool_call_id.trim()}`;
  }
  const h = crypto.createHash("sha256");
  h.update(`${role}:`);
  const txt = extractText(rec.content).trim();
  h.update(`${txt.length}:${txt.slice(0, 1500)}`);
  if (Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0) {
    h.update(`|tc:${rec.tool_calls.map((c) => c.id || c.function?.name || "").join(",")}`);
  }
  return `${role}:${h.digest("hex").slice(0, 24)}`;
}

export function computeStableMcpToolSig(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined
): string | null {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const mcpNames: string[] = [];
  let hasCoding = false;
  let hasUiRef = false;
  let hasPresentPlan = false;
  for (const t of tools) {
    if (t?.type !== "function" || !t.function?.name) continue;
    const name = t.function.name;
    if (name.startsWith("mcp__")) mcpNames.push(name);
    if (name === "write_file") hasCoding = true;
    if (name === "present_ui_references") hasUiRef = true;
    if (name === "present_plan") hasPresentPlan = true;
  }
  mcpNames.sort();
  return `coding=${hasCoding ? 1 : 0}|ui=${hasUiRef ? 1 : 0}|plan=${hasPresentPlan ? 1 : 0}|mcp=${mcpNames.length > 0 ? mcpNames.join(",") : "none"}`;
}

function extractCrossTurnSystemDeltas(messages: unknown[]): string[] {
  const firstSys = messages.find(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "system"
  ) as { content?: unknown } | undefined;
  const sysText = firstSys ? extractText(firstSys.content) : "";
  if (!sysText) return [];
  const deltas: string[] = [];
  for (const tag of ["active_skill", "resume_checkpoint", "no_second_interview"]) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "i");
    const match = re.exec(sysText);
    if (match?.[0]) deltas.push(match[0]);
  }
  return deltas;
}

export function resolveAcpSessionReuse(
  prev: ActiveAcpTurnSession | null,
  params: {
    messages: unknown[];
    modelId: string;
    conversationKey: string;
    planMode: boolean;
    mcpToolSig: string | null;
    turnId: string;
    forceFreshSession?: boolean;
    now?: number;
  }
): {
  reuse: boolean;
  mode: "in-turn" | "cross-turn" | "fresh";
  deltaMessages: unknown[];
} {
  const now = params.now ?? Date.now();
  if (
    params.forceFreshSession ||
    !prev ||
    prev.busy ||
    prev.modelId !== params.modelId ||
    prev.conversationKey !== params.conversationKey ||
    prev.planMode !== params.planMode ||
    now - prev.lastUsedAt >= ACP_SESSION_IDLE_MS
  ) {
    return { reuse: false, mode: "fresh", deltaMessages: [] };
  }

  // Only reset when the declared MCP tool set genuinely changes (e.g. casual "none" -> MCP server attached,
  // or user enabled/disabled an MCP server). Never reset on wrap-up steps (`mcpToolSig === null`)
  // or transient core toggles like `ask_user` / `control_app`.
  if (params.mcpToolSig !== null && prev.mcpToolSig !== params.mcpToolSig) {
    return { reuse: false, mode: "fresh", deltaMessages: [] };
  }

  const { messages } = params;
  if (messages.length === 0) {
    return { reuse: false, mode: "fresh", deltaMessages: [] };
  }

  const sameTurn = Boolean(params.turnId && prev.turnId && params.turnId === prev.turnId);
  const hasToolMessages = messages.some(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "tool"
  );

  // Mode A: In-turn continuation (tool loop, wrap-up step, or post-compression shrink)
  if (prev.lastSentMsgSig && (sameTurn || hasToolMessages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (computeMessageSignature(messages[i]) === prev.lastSentMsgSig) {
        if (i < messages.length - 1) {
          return {
            reuse: true,
            mode: "in-turn",
            deltaMessages: messages.slice(i + 1),
          };
        }
        break;
      }
    }
    if (sameTurn && messages.length > prev.sentCount) {
      return {
        reuse: true,
        mode: "in-turn",
        deltaMessages: messages.slice(prev.sentCount),
      };
    }
  }

  // Mode B: Cross-turn continuation inside the SAME conversation (DB-rebuilt chatMessages!)
  // Preserves the live ACP session & KV cache across Turn N -> Turn N+1 even when Turn N used 40+ tools.
  const lastMsg = messages[messages.length - 1] as { role?: string; content?: unknown } | undefined;
  if (lastMsg?.role === "user" && !hasToolMessages) {
    let userTurnCount = 0;
    for (const m of messages) {
      if (m && typeof m === "object" && (m as { role?: string }).role === "user") {
        userTurnCount += 1;
      }
    }
    const lastUserSig = computeMessageSignature(lastMsg);
    const isNewTurn =
      (Boolean(params.turnId && prev.turnId) && params.turnId !== prev.turnId) ||
      (!params.turnId &&
        (userTurnCount > prev.userTurnCount ||
          (lastUserSig !== "" && lastUserSig !== prev.lastUserMsgSig)));

    if (isNewTurn) {
      const sysDeltas = extractCrossTurnSystemDeltas(messages).map((text) => ({
        role: "system",
        content: text,
      }));
      return {
        reuse: true,
        mode: "cross-turn",
        deltaMessages: [...sysDeltas, lastMsg],
      };
    }
  }

  return { reuse: false, mode: "fresh", deltaMessages: [] };
}

export function formatDeltaMessagesForReuse(
  deltaMessages: unknown[],
  toolCallNameById?: Map<string, string>,
  options?: { omitToolReminder?: boolean }
): {
  text: string;
  images: AcpImageBlock[];
} {
  const MAX_DELTA_TOOL_CHARS = 12_000;
  const parts: string[] = [];
  const images = collectRecentImageBlocks(deltaMessages, 2);
  for (const msg of deltaMessages) {
    if (!msg || typeof msg !== "object") continue;
    const rec = msg as {
      role?: string;
      name?: string;
      tool_call_id?: string;
      content?: unknown;
    };
    // Skip assistant echo because this ACP session already holds its own previous assistant reply
    if (rec.role === "assistant") continue;
    const text = extractText(rec.content).trim();
    if (!text) continue;
    if (rec.role === "tool") {
      const label =
        rec.name ||
        (rec.tool_call_id ? toolCallNameById?.get(rec.tool_call_id) : undefined) ||
        rec.tool_call_id ||
        "tool";
      const clipped =
        text.length > MAX_DELTA_TOOL_CHARS
          ? `${text.slice(0, 9_200)}\n... [omitted ${text.length - 11_600} chars to save tokens — pass start_line/end_line or narrower grep if needed] ...\n${text.slice(text.length - 2_400)}`
          : text;
      parts.push(`[Tool Result: ${label}]\n${clipped}`);
    } else if (rec.role === "user") {
      parts.push(`[User]\n${text}`);
    } else if (rec.role === "system") {
      parts.push(`[System Update]\n${sanitizeAcpBridgePromptText(text)}`);
    }
  }
  if (parts.length === 0) {
    return { text: "Continue to the next step.", images };
  }
  if (!options?.omitToolReminder) {
    parts.push(
      "[Reminder] Emit ONLY <tool_call><function=...>...</tool_call> (you may batch multiple calls at once or use control_app batch/mouse_sequence) if more actions are needed; otherwise give a concise final answer."
    );
  }
  return { text: parts.join("\n\n"), images };
}

export function resolveAgyBinaryPath(): string | null {
  const candidates: string[] = [];
  const home = os.homedir();
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"));
    }
    candidates.push(path.join(home, "AppData", "Local", "agy", "bin", "agy.exe"));
    candidates.push(path.join(home, ".gemini", "bin", "agy.exe"));
    candidates.push(path.join(home, ".local", "bin", "agy.exe"));
    const pathEnv = process.env.PATH || "";
    for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, "agy.exe"));
    }
  } else {
    candidates.push(path.join(home, ".local", "bin", "agy"));
    candidates.push(path.join(home, ".gemini", "bin", "agy"));
    const pathEnv = process.env.PATH || "";
    for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, "agy"));
    }
  }

  for (const fp of candidates) {
    try {
      if (fp && fs.existsSync(fp)) return fp;
    } catch {
      // Skip unreadable path
    }
  }
  return null;
}

function buildCliEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GEMINI_CLI_TRUST_WORKSPACE: "true",
    ...(extraEnv ?? {}),
  };
  if (process.platform === "win32") {
    const pathKey =
      Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    const current = env[pathKey] || "";
    const parts = current.split(path.delimiter).filter(Boolean);
    const extras = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "agy", "bin") : "",
      path.join(os.homedir(), ".gemini", "bin"),
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : "",
      "C:\\Program Files\\nodejs",
    ].filter(Boolean);
    for (const dir of extras) {
      if (!parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
        parts.unshift(dir);
      }
    }
    env[pathKey] = parts.join(path.delimiter);
  }
  return env;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "text" in part) {
        const txt = (part as { text?: unknown }).text;
        return typeof txt === "string" ? txt : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export const MAX_CLI_TOOL_BRIDGE_SIGNATURES = 220;

function summarizeMcpToolDescription(rawDesc: string | undefined, maxLen = 110): string {
  if (!rawDesc) return "";
  const cleaned = rawDesc
    .replace(/^\[MCP:[^\]]+\]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const sentenceRe = new RegExp(`^([^.!?\\n]{12,${maxLen}}[.!?])(?:\\s|$)`);
  const firstSentenceMatch = sentenceRe.exec(cleaned);
  if (firstSentenceMatch) return firstSentenceMatch[1].trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatCompactToolParamList(
  parameters: unknown
): string {
  const props = (
    parameters as { properties?: Record<string, Record<string, unknown>> } | undefined
  )?.properties;
  if (!props || typeof props !== "object") return "";
  return Object.entries(props)
    .map(([name, schema]) => {
      if (
        schema &&
        schema.type === "array" &&
        schema.items &&
        typeof schema.items === "object" &&
        (schema.items as Record<string, unknown>).type === "object"
      ) {
        const itemProps = (
          schema.items as { properties?: Record<string, unknown> }
        ).properties;
        const itemKeys =
          itemProps && typeof itemProps === "object"
            ? Object.keys(itemProps).slice(0, 5)
            : [];
        if (itemKeys.length > 0) {
          return `${name}: [{${itemKeys.join(", ")}}]`;
        }
      }
      return name;
    })
    .join(", ");
}

export function buildToolBridgeDirective(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined
): string {
  if (!Array.isArray(tools) || tools.length === 0) return "";
  // Always prioritize core Bitter AI tools (run_command, write_file, edit_file, etc.) BEFORE external mcp__* tools
  const orderedTools = [
    ...tools.filter((t) => t?.type === "function" && !t.function?.name?.startsWith("mcp__")),
    ...tools.filter((t) => t?.type === "function" && t.function?.name?.startsWith("mcp__")),
  ];
  const coreSignatures: string[] = [];
  const mcpSignatures: string[] = [];
  const mcpToolCount = orderedTools.filter(
    (t) => t?.type === "function" && t.function?.name?.startsWith("mcp__")
  ).length;
  const mcpDescMaxLen = mcpToolCount >= 25 ? 72 : 110;
  let totalCount = 0;
  for (const tool of orderedTools) {
    if (!tool || tool.type !== "function" || !tool.function?.name) continue;
    const isMcp = tool.function.name.startsWith("mcp__");
    if (isMcp) {
      const props = (
        tool.function.parameters as { properties?: Record<string, unknown> } | undefined
      )?.properties;
      const paramNames = props && typeof props === "object" ? Object.keys(props) : [];
      const sig = `${tool.function.name}(${paramNames.join(", ")})`;
      const desc = summarizeMcpToolDescription(tool.function.description, mcpDescMaxLen);
      mcpSignatures.push(desc ? `${sig} — ${desc}` : sig);
    } else {
      const paramList = formatCompactToolParamList(tool.function.parameters);
      const sig = `${tool.function.name}(${paramList})`;
      coreSignatures.push(sig);
    }
    totalCount += 1;
    if (totalCount >= MAX_CLI_TOOL_BRIDGE_SIGNATURES) break;
  }
  if (totalCount === 0) return "";
  const toolLines = [
    ...(coreSignatures.length > 0
      ? [`6. Declared Bitter AI tools: ${coreSignatures.join(", ")}`]
      : []),
    ...(mcpSignatures.length > 0
      ? [
          "7. Declared MCP tools (call via the exact same XML <tool_call> format):",
          ...mcpSignatures.map((line) => `   - ${line}`),
        ]
      : []),
  ];
  return [
    "[Bitter AI CLI Tool Bridge — MANDATORY OVERRIDE]",
    "You are running inside Bitter AI through a headless CLI bridge.",
    "1. NEVER invoke your own native/host CLI tools (including host `search_web`, `read_file`, `run_command`, or built-in MCP tools) directly — native host tools bypass Bitter AI's tracker, fail in headless mode, or cause your turn to be discarded/cancelled. Instead, ALWAYS invoke Bitter AI's declared tools — INCLUDING Bitter AI's `web_search`, `scrape_url`, `run_command`, `write_file`, `edit_file`, `read_file`, `list_files`, `git_action`, `present_plan`, `present_ui_references`, `control_app` — via the Bitter AI XML <tool_call> format below!",
    "2. AUTONOMOUS INITIATIVE & FULL EXECUTION: Read-only mode DOES NOT EXIST in Bitter AI. You ALWAYS have full read, write, and terminal execution (`run_command`, `write_file`, `edit_file`) access. Think like an adaptive, proactive senior engineer — infer sensible defaults on brief prompts, self-recover automatically by trying an alternative approach when a command/tool fails, polish obvious adjacent issues in files you touch, and execute end-to-end until verified working without pausing for 'Apakah rencana ini sesuai? Balas lanjut' or writing Antigravity brain artifacts (`implementation_plan.md`, `.gemini/.../brain/`). Only pause before irreversible destructive actions (deleting user data, force-push, payments).",
    "3. Whenever you need to read/write/edit files, control desktop/browser apps, run commands, search the web, ask a question, or call an MCP tool, emit ONLY Bitter AI XML tool calls in this exact format (this overrides any earlier rule against <tool_call> tags):",
    "<tool_call><function=TOOL_NAME><parameter=PARAM_NAME>VALUE</parameter></function></tool_call>",
    "4. SPEED & EFFICIENCY: Minimize total turns! You CAN emit multiple independent <tool_call> blocks in a SINGLE turn. For browser/desktop automation with control_device, prefer 'batch' or 'eval_js' to complete multi-step sequences in 1 call instead of 1 action per turn. Do NOT repeat checks when a tool result already confirmed success.",
    "5. LIVE UPDATES & TOOL FORMAT: When confirming a user question or starting/transitioning a multi-step task, you MAY write 1–2 concise sentences of user-facing live update prose right before `<tool_call>` (then emit Bitter AI XML `<tool_call>` blocks on the next line — NEVER invoke native host CLI tools). When giving your final answer, emit ONLY clear Markdown with NO `<tool_call>` blocks (especially NEVER append `<tool_call><function=update_plan>` at the end of a final answer — Bitter AI automatically marks remaining plan steps done when your final answer completes).",
    ...toolLines,
  ].join("\n");
}

export const NO_TOOLS_ACP_DIRECTIVE =
  "[Bitter AI Direct Response Mode — NO TOOLS]\nNo tools are declared for this call. NEVER invoke any native CLI, shell, filesystem, or MCP tools (any native tool call will be rejected and cancel this turn). Answer directly and concisely from the prompt and any attached image(s) only.";

export function formatMessagesToPrompt(
  messages: unknown[],
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[],
  maxChars = 24_000
): string {
  const MAX_PROMPT_TOOL_CHARS = 10_000;
  const sections: string[] = [];
  const bridge = buildToolBridgeDirective(tools);
  const toolCallNameById = buildToolCallNameMap(messages);
  let insertedBridge = false;

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const rec = msg as {
      role?: string;
      name?: string;
      tool_call_id?: string;
      content?: unknown;
      tool_calls?: Array<{
        function?: { name?: string; arguments?: string };
      }>;
    };
    const text = extractText(rec.content).trim();

    if (rec.role === "system") {
      if (text) sections.push(`[System]\n${sanitizeAcpBridgePromptText(text)}`);
      if (bridge && !insertedBridge) {
        sections.push(bridge);
        insertedBridge = true;
      }
    } else if (rec.role === "assistant") {
      const parts: string[] = [];
      if (text) parts.push(sanitizeAcpSlashCommands(text));
      if (Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0) {
        const calls = rec.tool_calls
          .map((tc) => {
            const fn = tc.function?.name || "tool";
            const args = tc.function?.arguments || "{}";
            return `${fn}(${args.slice(0, 800)})`;
          })
          .join("\n");
        parts.push(`[Called tools]\n${calls}`);
      }
      if (parts.length > 0) {
        sections.push(`[Assistant]\n${parts.join("\n")}`);
      }
    } else if (rec.role === "tool") {
      if (text) {
        const label =
          rec.name ||
          (rec.tool_call_id ? toolCallNameById.get(rec.tool_call_id) : undefined) ||
          rec.tool_call_id ||
          "tool";
        const clipped =
          text.length > MAX_PROMPT_TOOL_CHARS
            ? `${text.slice(0, MAX_PROMPT_TOOL_CHARS)}\n... [truncated ${text.length - MAX_PROMPT_TOOL_CHARS} chars]`
            : text;
        sections.push(`[Tool Result: ${label}]\n${clipped}`);
      }
    } else if (text) {
      sections.push(`[User]\n${text}`);
    }
  }

  if (bridge && !insertedBridge) {
    sections.unshift(bridge);
  }
  if (bridge) {
    sections.push(
      "[CRITICAL TOOL REMINDER] NEVER invoke native Antigravity/CLI tools and NEVER write `implementation_plan.md` or files under `.gemini/.../brain/`. When asked to build/create, immediately write the real project files inside the user's active workspace using Bitter AI XML <tool_call><function=TOOL_NAME><parameter=PARAM>VALUE</parameter></function></tool_call> blocks."
    );
  } else {
    sections.unshift(NO_TOOLS_ACP_DIRECTIVE);
  }

  const full = sections.join("\n\n");
  if (full.length <= maxChars) return full;

  // Preserve full system prompt (including memory & official MCP server instructions) + bridge + active user request
  const sysPart = sections[0]?.startsWith("[System]")
    ? `${sections[0].slice(0, 16_000)}\n\n`
    : "";
  const bridgePart = bridge ? `${bridge}\n\n` : "";
  const lastUserSection = [...sections].reverse().find((s) => s.startsWith("[User]\n")) || "";
  const pinnedUserPart = lastUserSection ? `${lastUserSection.slice(0, 2000)}\n\n` : "";
  const header = `${sysPart}${bridgePart}${pinnedUserPart}`;
  const remainingBudget = Math.max(2500, maxChars - header.length);
  return `${header}${full.slice(full.length - remainingBudget)}`;
}

function sanitizeCliModelArg(model: string): string {
  return model.replace(/[^a-zA-Z0-9._:/-]/g, "");
}

function spawnProviderProcess(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>
) {
  const env = buildCliEnv(extraEnv);
  const safeModel = sanitizeCliModelArg(model);

  if (kind === "antigravity") {
    const agyBin = resolveAgyBinaryPath() || "agy";
    const args = [
      ...(safeModel && safeModel !== "auto" ? ["--model", safeModel] : []),
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--print",
      prompt || "Hello",
    ];
    return {
      child: spawn(agyBin, args, { env, windowsHide: true }),
      writeStdin: false,
    };
  }

  if (kind === "codex-cli") {
    const codexArgs = [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      ...(safeModel ? ["-m", safeModel] : []),
      "-",
    ];
    const codexBin = resolveCodexDesktopInfo().codexCliPath;
    if (codexBin) {
      return {
        child: spawn(codexBin, codexArgs, { env, windowsHide: true }),
        writeStdin: true,
      };
    }
    const modelFlag = safeModel ? `-m ${safeModel}` : "";
    const cmdLine = `codex exec --json --skip-git-repo-check --ephemeral ${modelFlag} -`.replace(
      /\s+/g,
      " "
    );
    const child =
      process.platform === "win32"
        ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
            env,
            windowsHide: true,
          })
        : spawn("/bin/sh", ["-c", cmdLine], { env });
    return { child, writeStdin: true };
  }

  let cmdLine = "";
  if (kind === "gemini-cli") {
    const modelFlag = safeModel && safeModel !== "auto" ? `-m ${safeModel}` : "";
    cmdLine = `gemini --skip-trust ${modelFlag} -o stream-json -p ""`.replace(/\s+/g, " ");
  } else {
    const modelFlag = safeModel ? `--model ${safeModel}` : "";
    cmdLine = `claude -p ${modelFlag} --output-format text`.replace(/\s+/g, " ");
  }

  const child =
    process.platform === "win32"
      ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
          env,
          windowsHide: true,
        })
      : spawn("/bin/sh", ["-c", cmdLine], { env });

  return { child, writeStdin: true };
}

function normalizeCliError(kind: CliProviderKind, stderr: string, exitCode: number): string {
  const clean = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith("Warning: Basic terminal") &&
        !l.startsWith("Warning: 256-color") &&
        !l.startsWith("Ripgrep is not available") &&
        !l.startsWith("Loaded cached credentials")
    )
    .join(" ");

  if (
    kind === "gemini-cli" &&
    /no longer supported for Gemini Code Assist for individuals/i.test(clean)
  ) {
    return "Google blocked personal Gemini CLI OAuth. Sign in via Antigravity CLI (Settings > Providers > Gemini) or add a free Google AI Studio API key.";
  }

  if (kind === "codex-cli" && /not logged in|codex login|CODEX_API_KEY/i.test(clean)) {
    return "Codex Desktop is not signed in. Open Settings > Providers > ChatGPT and sign in via Codex Desktop.";
  }

  if (kind === "claude-cli" && /not logged in|invalid api key|authentication|login/i.test(clean)) {
    return "Claude CLI is not signed in. Open Settings > Providers > Claude to sign in or add an Anthropic API key.";
  }

  return clean.slice(0, 320) || `${kind} exited with code ${exitCode}`;
}

function extractStreamEvent(
  kind: CliProviderKind,
  line: string
): { delta?: string; error?: string; finalResponse?: string } | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed) as {
      event?: string;
      type?: string;
      role?: string;
      content?: string;
      delta?: boolean | string;
      text?: string;
      response?: string;
      step_update?: {
        step_type?: string;
        text_delta?: string;
        thought_delta?: string;
      };
      result?: {
        status?: string;
        response?: string;
        error?: string;
      };
      item?: {
        type?: string;
        text?: string;
        content?: Array<{ type?: string; text?: string }>;
      };
      error?: string | { message?: string };
      message?: string;
    };

    if (kind === "codex-cli") {
      if (obj.type === "error" || obj.type === "turn.failed") {
        const errMsg =
          typeof obj.error === "string"
            ? obj.error
            : obj.error?.message || obj.message || "Codex Desktop execution failed";
        return { error: errMsg };
      }
      if (typeof obj.delta === "string" && obj.delta.length > 0) {
        return { delta: obj.delta };
      }
      if (obj.type === "item.completed" && obj.item?.type === "agent_message") {
        if (typeof obj.item.text === "string" && obj.item.text.length > 0) {
          return { finalResponse: obj.item.text };
        }
        if (Array.isArray(obj.item.content)) {
          const joined = obj.item.content
            .map((part) => (typeof part?.text === "string" ? part.text : ""))
            .join("");
          if (joined) return { finalResponse: joined };
        }
      }
      return null;
    }

    if (kind === "antigravity") {
      if (obj.event === "step_update" && obj.step_update) {
        if (
          obj.step_update.step_type === "agent_response" &&
          typeof obj.step_update.text_delta === "string" &&
          obj.step_update.text_delta.length > 0
        ) {
          return { delta: obj.step_update.text_delta };
        }
        return null;
      }
      if (obj.event === "result" && obj.result) {
        if (obj.result.status === "ERROR" && obj.result.error) {
          return { error: obj.result.error };
        }
        if (typeof obj.result.response === "string" && obj.result.response.length > 0) {
          return { finalResponse: obj.result.response };
        }
      }
      return null;
    }

    if (obj.type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
      return { delta: obj.content };
    }
    if (obj.type === "content" && typeof obj.text === "string") {
      return { delta: obj.text };
    }
    if (typeof obj.delta === "string") {
      return { delta: obj.delta };
    }
    if (obj.type === "result" && typeof obj.response === "string") {
      return { finalResponse: obj.response };
    }
  } catch {
    // Non-JSON line
  }
  return null;
}

async function runCliText(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { child, writeStdin } = spawnProviderProcess(kind, model, prompt, extraEnv);
    let stdoutBuf = "";
    let stderrBuf = "";
    const textParts: string[] = [];
    let fallbackFinal = "";
    let streamError = "";

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // Ignore
      }
      reject(new Error("Request aborted"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const consumeJsonLine = (line: string) => {
      const ev = extractStreamEvent(kind, line);
      if (!ev) return;
      if (ev.delta) textParts.push(ev.delta);
      if (ev.finalResponse) fallbackFinal = ev.finalResponse;
      if (ev.error) streamError = ev.error;
    };

    child.stdout.on("data", (chunk: Buffer) => {
      const str = chunk.toString("utf8");
      if (kind === "antigravity" || kind === "gemini-cli" || kind === "codex-cli") {
        stdoutBuf += str;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) consumeJsonLine(line);
      } else {
        textParts.push(str);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if ((kind === "antigravity" || kind === "gemini-cli" || kind === "codex-cli") && stdoutBuf.trim()) {
        consumeJsonLine(stdoutBuf);
      }
      const combined = (textParts.join("") || fallbackFinal).trim();
      if (streamError && !combined) {
        reject(new Error(streamError));
        return;
      }
      if ((code ?? 0) !== 0 && !combined) {
        reject(new Error(normalizeCliError(kind, stderrBuf, code ?? 1)));
        return;
      }
      if (!combined) {
        reject(new Error(normalizeCliError(kind, stderrBuf || "Empty response", code ?? 0)));
        return;
      }
      resolve(combined);
    });

    if (writeStdin) {
      child.stdin.write(prompt);
    }
    child.stdin.end();
  });
}

async function* streamCliChunks(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const id = `chatcmpl-${kind}-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const { child, writeStdin } = spawnProviderProcess(kind, model, prompt, extraEnv);

  const queue: string[] = [];
  let stderrBuf = "";
  let stdoutBuf = "";
  let fallbackFinal = "";
  let streamError = "";
  let done = false;
  let exitCode = 0;
  let spawnedErr: Error | null = null;
  let emittedAny = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (wake) {
      const fn = wake;
      wake = null;
      fn();
    }
  };

  const onAbort = () => {
    try {
      child.kill();
    } catch {
      // Ignore
    }
    spawnedErr = new Error("Request aborted");
    done = true;
    notify();
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  const consumeJsonLine = (line: string) => {
    const ev = extractStreamEvent(kind, line);
    if (!ev) return;
    if (ev.delta) {
      queue.push(ev.delta);
      notify();
    }
    if (ev.finalResponse) fallbackFinal = ev.finalResponse;
    if (ev.error) streamError = ev.error;
  };

  child.stdout.on("data", (chunk: Buffer) => {
    const str = chunk.toString("utf8");
    if (kind === "antigravity" || kind === "gemini-cli" || kind === "codex-cli") {
      stdoutBuf += str;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) consumeJsonLine(line);
    } else if (str) {
      queue.push(str);
      notify();
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });

  child.on("error", (err) => {
    spawnedErr = err;
    done = true;
    notify();
  });

  child.on("close", (code) => {
    exitCode = code ?? 0;
    if ((kind === "antigravity" || kind === "gemini-cli" || kind === "codex-cli") && stdoutBuf.trim()) {
      consumeJsonLine(stdoutBuf);
    }
    if (!emittedAny && queue.length === 0 && fallbackFinal) {
      queue.push(fallbackFinal);
    }
    done = true;
    notify();
  });

  if (writeStdin) {
    child.stdin.write(prompt);
  }
  child.stdin.end();

  try {
    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const text = queue.shift()!;
        emittedAny = true;
        yield {
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: text },
              finish_reason: null,
            },
          ],
        };
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }

    if (spawnedErr) {
      throw spawnedErr;
    }

    if (streamError && !emittedAny) {
      throw new Error(streamError);
    }

    if ((exitCode !== 0 && !emittedAny) || !emittedAny) {
      throw new Error(normalizeCliError(kind, stderrBuf, exitCode));
    }

    yield {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: "stop",
        },
      ],
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

async function* streamAgyAcpAttempt(
  model: string,
  messages: unknown[],
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined,
  reasoningEffort: string | undefined,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null,
  options?: {
    forceFreshSession?: boolean;
    recoveryNotice?: string;
    conversationId?: string;
    turnId?: string;
  }
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const id = `chatcmpl-antigravity-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const st = await ensureAgyAcpDaemon(extraEnv);
  touchAgyDaemonIdleTimer();

  const preferredModel = resolveFastEffortModel(model, reasoningEffort);
  const originalSafeModel = sanitizeCliModelArg(model);
  const activeKeyModel = preferredModel || originalSafeModel || "auto";

  // Check if we can reuse the active ACP session (both in-turn tool loop AND cross-turn continuation)
  let reusedSession = false;
  let sessionId = "";
  let promptBlocks: AcpPromptBlock[] = [];
  const currentMcpToolSig = computeStableMcpToolSig(tools);
  const firstSysMsg = messages.find(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "system"
  ) as { content?: unknown } | undefined;
  const sysIsPlanMode =
    typeof firstSysMsg?.content === "string" &&
    firstSysMsg.content.includes("<plan_mode>");
  const currentResponseControls =
    typeof firstSysMsg?.content === "string"
      ? (firstSysMsg.content.match(/<response_controls>[\s\S]*?<\/response_controls>/)?.[0] ?? "")
      : "";
  const currentConversationKey = options?.conversationId?.trim()
    ? `conv:${options.conversationId.trim()}`
    : `anchor:${computeConversationAnchor(messages)}`;
  const currentTurnId = options?.turnId?.trim() || "";

  const prev = st.sessions.get(currentConversationKey) ?? null;
  const reuseDecision = resolveAcpSessionReuse(prev, {
    messages,
    modelId: activeKeyModel,
    conversationKey: currentConversationKey,
    planMode: sysIsPlanMode,
    mcpToolSig: currentMcpToolSig,
    turnId: currentTurnId,
    forceFreshSession: options?.forceFreshSession,
  });

  if (reuseDecision.reuse && prev) {
    reusedSession = true;
    sessionId = prev.sessionId;
    prev.busy = true;
    prev.lastUsedAt = Date.now();
    const toolCallNameById = buildToolCallNameMap(messages);
    const delta = formatDeltaMessagesForReuse(reuseDecision.deltaMessages, toolCallNameById, {
      omitToolReminder: !tools || tools.length === 0,
    });
    const styleChanged =
      Boolean(currentResponseControls) && currentResponseControls !== (prev.lastResponseControls ?? "");
    const hasNewUserDelta = reuseDecision.deltaMessages.some(
      (m) => m && typeof m === "object" && (m as { role?: string }).role === "user"
    );
    const noTablesActive = currentResponseControls.includes("NO MARKDOWN TABLES");
    const stylePrefix = styleChanged
      ? `[Updated User Personalization — apply strictly from this turn onward]\n${currentResponseControls}\n\n`
      : hasNewUserDelta && noTablesActive && prev.userTurnCount >= 2
        ? `[Style reminder: NO Markdown tables unless the user explicitly asks for one. Use short prose or bullets.]\n\n`
        : "";
    promptBlocks = [{ type: "text", text: `${stylePrefix}${delta.text}` }, ...delta.images];
  } else {
    // Close any idle prior session for THIS conversation cleanly before opening a fresh one
    if (prev && !prev.busy) {
      st.sessions.delete(currentConversationKey);
      void sendAcpRpc(st, "session/close", { sessionId: prev.sessionId }, 5000).catch(
        () => {}
      );
    }

    // Evict oldest idle session from other conversations only if pool exceeds MAX_WARM_ACP_SESSIONS
    if (st.sessions.size >= MAX_WARM_ACP_SESSIONS) {
      let oldestKey: string | null = null;
      let oldestTime = Number.POSITIVE_INFINITY;
      for (const [k, sess] of st.sessions.entries()) {
        if (!sess.busy && sess.lastUsedAt < oldestTime) {
          oldestTime = sess.lastUsedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        const evicted = st.sessions.get(oldestKey);
        st.sessions.delete(oldestKey);
        if (evicted) {
          void sendAcpRpc(st, "session/close", { sessionId: evicted.sessionId }, 5000).catch(
            () => {}
          );
        }
      }
    }

    const newSessionRes = (await sendAcpRpc(
      st,
      "session/new",
      { cwd: getIsolatedAcpSandboxDir(), mcpServers: [] },
      15_000
    )) as { sessionId?: string };

    if (!newSessionRes?.sessionId) {
      throw new Error("Antigravity ACP did not return a sessionId");
    }
    sessionId = newSessionRes.sessionId;

    if (preferredModel && preferredModel !== "auto") {
      try {
        await sendAcpRpc(
          st,
          "session/set_model",
          { sessionId, modelId: preferredModel },
          10_000
        );
      } catch {
        if (originalSafeModel && originalSafeModel !== preferredModel) {
          await sendAcpRpc(
            st,
            "session/set_model",
            { sessionId, modelId: originalSafeModel },
            10_000
          ).catch(() => {});
        }
      }
    }

    const basePromptText = formatMessagesToPrompt(messages, tools, 120_000);
    const promptText = options?.recoveryNotice
      ? `${basePromptText}\n\n${options.recoveryNotice}`
      : basePromptText;
    const initialImages = collectRecentImageBlocks(messages, 2);
    promptBlocks = [{ type: "text", text: promptText || "Hello" }, ...initialImages];
  }

  const queue: Array<{ kind: "content" | "thought"; text: string }> = [];
  const declaredToolNames = new Set<string>(
    (tools ?? [])
      .filter((t): t is OpenAI.Chat.Completions.ChatCompletionTool & { type: "function" } => t.type === "function")
      .map((t) => t.function.name)
  );
  const interceptedToolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  const seenInterceptedIds = new Set<string>();
  let done = false;
  let promptErr: Error | null = null;
  let emittedAny = false;
  let nativePermissionRejected = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (wake) {
      const fn = wake;
      wake = null;
      fn();
    }
  };

  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  let timedOutByWatchdog = false;
  const armIdleWatchdog = (ms: number) => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      if (done) return;
      timedOutByWatchdog = true;
      sendAcpNotification(st, "session/cancel", { sessionId });
      promptErr = new Error(
        `Antigravity ACP "session/prompt" timed out after ${Math.round(ms / 1000)}s without response`
      );
      done = true;
      notify();
    }, ms);
  };
  // Allow up to 150s for deep thinking before first token, then 120s between chunks
  armIdleWatchdog(150_000);

  st.sessionListeners.set(sessionId, {
    onChunk: (text: string) => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
      queue.push({ kind: "content", text });
      notify();
    },
    onThought: (text: string) => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
      queue.push({ kind: "thought", text });
      notify();
    },
    onActivity: () => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
    },
    onNativePermissionRejected: (rawToolCall?: AcpRawToolCall) => {
      nativePermissionRejected = true;
      const translated = translateAcpNativeToolCall(rawToolCall, declaredToolNames);
      if (translated && !seenInterceptedIds.has(translated.id)) {
        seenInterceptedIds.add(translated.id);
        interceptedToolCalls.push(translated);
        sendAcpNotification(st, "session/cancel", { sessionId });
        done = true;
        notify();
      }
    },
  });

  const onAbort = () => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    sendAcpNotification(st, "session/cancel", { sessionId });
    promptErr = new Error("Request aborted");
    done = true;
    notify();
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  const promptPromise = sendAcpRpc(
    st,
    "session/prompt",
    {
      sessionId,
      prompt: promptBlocks,
    },
    360_000
  )
    .catch((err) => {
      if (!promptErr) {
        promptErr = err instanceof Error ? err : new Error("Antigravity prompt failed");
      }
    })
    .finally(() => {
      if (idleWatchdog) clearTimeout(idleWatchdog);
      done = true;
      notify();
    });

  let succeeded = false;
  let emittedText = "";
  let quotaErrorText: string | null = null;
  const QUOTA_TEXT_RE =
    /\b(individual quota reached|quota(?:\s+has\s+been)?\s+(?:reached|exceeded|exhausted)|out of quota|no quota|model quota|usage limit|capacity exhausted|rate limit(?:ed)?|too many requests|resource_exhausted|credit balance|upgrade your subscription to increase your limits|limit reached for this model)\b/i;
  try {
    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const item = queue.shift()!;
        if (item.kind === "thought") {
          // Stream reasoning chunks using OpenAI-compatible `reasoning_content` so first-token
          // liveness checks know the model is actively thinking without leaking internal thoughts
          // into user-facing text or breaking quota/native-tool-reject detection.
          yield {
            id,
            object: "chat.completion.chunk",
            created,
            model,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  reasoning_content: item.text,
                } as unknown as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta,
                finish_reason: null,
              },
            ],
          };
          continue;
        }
        const text = item.text;
        if (!emittedAny && QUOTA_TEXT_RE.test(text)) {
          quotaErrorText = text.trim().slice(0, 260);
          continue;
        }
        if (quotaErrorText) {
          quotaErrorText = `${quotaErrorText} ${text.trim()}`.slice(0, 260);
          continue;
        }
        emittedAny = true;
        emittedText += text;
        yield {
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: text },
              finish_reason: null,
            },
          ],
        };
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }

    // If we intercepted and translated one or more native ACP tool calls (e.g. Claude Sonnet 5.5
    // calling write_file / edit_file / run_command natively), emit them as standard OpenAI tool_calls
    // immediately so Bitter AI executes them safely on Attempt #1 (succeeded stays false so the
    // cancelled host ACP session is closed cleanly before the next turn).
    if (interceptedToolCalls.length > 0) {
      for (let tcIdx = 0; tcIdx < interceptedToolCalls.length; tcIdx++) {
        const tc = interceptedToolCalls[tcIdx];
        yield {
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: tcIdx,
                    id: tc.id,
                    type: "function",
                    function: {
                      name: tc.name,
                      arguments: tc.arguments,
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        };
      }
      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      };
      return;
    }

    await promptPromise;

    if (quotaErrorText) {
      throw Object.assign(new Error(`429 Antigravity quota reached: ${quotaErrorText}`), {
        status: 429,
      });
    }

    const hasXmlToolCall = /<tool_call\b|<function\s*=/i.test(emittedText);

    if (promptErr) {
      const errObj = promptErr as unknown;
      const errMsg =
        errObj instanceof Error ? errObj.message : String(errObj);
      if (QUOTA_TEXT_RE.test(errMsg)) {
        throw Object.assign(new Error(`429 Antigravity quota reached: ${errMsg.slice(0, 260)}`), {
          status: 429,
        });
      }
      if (nativePermissionRejected && !emittedAny) {
        throw Object.assign(new Error("Antigravity native tool call rejected"), {
          recoverableNativeToolReject: true,
        });
      }
      if (nativePermissionRejected && emittedAny && !hasXmlToolCall) {
        yield {
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: `\n${ACP_NATIVE_TOOL_REJECTED_MARKER}` },
              finish_reason: null,
            },
          ],
        };
        yield {
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        };
        return;
      }
      throw promptErr;
    }

    if (!emittedAny) {
      throw Object.assign(
        new Error(
          nativePermissionRejected
            ? "Antigravity native tool call rejected"
            : "Empty response from Antigravity"
        ),
        { recoverableNativeToolReject: true }
      );
    }

    if (nativePermissionRejected && !hasXmlToolCall) {
      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: `\n${ACP_NATIVE_TOOL_REJECTED_MARKER}` },
            finish_reason: null,
          },
        ],
      };
      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      };
      return;
    }

    succeeded = true;
    yield {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: "stop",
        },
      ],
    };
  } finally {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    signal?.removeEventListener("abort", onAbort);
    st.sessionListeners.delete(sessionId);

    const currentEntry = st.sessions.get(currentConversationKey);
    if (succeeded && (!currentEntry || reusedSession || !currentEntry.busy)) {
      const lastUserMsg = [...messages]
        .reverse()
        .find((m) => m && typeof m === "object" && (m as { role?: string }).role === "user");
      const currentLastUserSig = lastUserMsg
        ? computeMessageSignature(lastUserMsg)
        : prev?.lastUserMsgSig ?? "";
      const currentUserCount = messages.filter(
        (m) => m && typeof m === "object" && (m as { role?: string }).role === "user"
      ).length;
      const lastMsg = messages[messages.length - 1];
      const currentLastSentSig = lastMsg ? computeMessageSignature(lastMsg) : "";
      const effectiveMcpToolSig =
        currentMcpToolSig ?? (reusedSession && prev ? prev.mcpToolSig : "none");

      st.sessions.set(currentConversationKey, {
        sessionId,
        modelId: activeKeyModel,
        conversationKey: currentConversationKey,
        planMode: sysIsPlanMode,
        mcpToolSig: effectiveMcpToolSig,
        turnId: currentTurnId,
        sentCount: messages.length,
        lastSentMsgSig: currentLastSentSig,
        lastUserMsgSig: currentLastUserSig,
        userTurnCount: currentUserCount,
        lastUsedAt: Date.now(),
        busy: false,
        lastResponseControls: currentResponseControls,
      });
    } else {
      if (currentEntry?.sessionId === sessionId) {
        st.sessions.delete(currentConversationKey);
      }
      const capturedErr = promptErr as Error | null;
      const isTimeoutErr =
        timedOutByWatchdog || Boolean(capturedErr && /timed out/i.test(capturedErr.message));
      const hasOtherActiveSessions = st.sessionListeners.size > 0 || st.pending.size > 0;
      if (isTimeoutErr && !hasOtherActiveSessions) {
        // Only reset a wedged ACP daemon when no sibling sessions are actively running on it
        resetAgyAcpDaemon();
      } else {
        if (isTimeoutErr) {
          sendAcpNotification(st, "session/cancel", { sessionId });
        }
        void sendAcpRpc(st, "session/close", { sessionId }, 5000).catch(() => {});
      }
    }
    touchAgyDaemonIdleTimer();
  }
}

interface AcpSessionContextMeta {
  conversationId?: string;
  turnId?: string;
  forceFreshSession?: boolean;
}

async function* streamAgyAcpChunks(
  model: string,
  messages: unknown[],
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined,
  reasoningEffort: string | undefined,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null,
  sessionMeta?: AcpSessionContextMeta
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const MAX_RECOVERY_ATTEMPTS = 2;
  for (let attempt = 0; attempt <= MAX_RECOVERY_ATTEMPTS; attempt++) {
    let yieldedAny = false;
    try {
      const recoveryNotice =
        attempt === 0
          ? undefined
          : attempt === 1
            ? "[AUTOMATIC RECOVERY — DO NOT CALL NATIVE TOOLS] Your previous attempt tried to call a native Antigravity tool or MCP tool directly, which is blocked in headless mode and cancelled the turn. Do NOT call any native tool! Emit ONLY plain Markdown text OR Bitter AI XML <tool_call><function=TOOL_NAME><parameter=PARAM>VALUE</parameter></function></tool_call> blocks right now."
            : "[FINAL RECOVERY — PLAIN TEXT ANSWER REQUIRED] Do NOT invoke any native tools. Synthesize your verified findings from the conversation above directly as a concise Markdown answer in the user's language NOW.";
      for await (const chunk of streamAgyAcpAttempt(
        model,
        messages,
        tools,
        reasoningEffort,
        extraEnv,
        signal,
        {
          forceFreshSession: Boolean(sessionMeta?.forceFreshSession) || attempt > 0,
          recoveryNotice,
          conversationId: sessionMeta?.conversationId,
          turnId: sessionMeta?.turnId,
        }
      )) {
        yieldedAny = true;
        yield chunk;
      }
      return;
    } catch (err) {
      const recoverable = Boolean(
        err &&
          typeof err === "object" &&
          (err as { recoverableNativeToolReject?: boolean }).recoverableNativeToolReject
      );
      if (yieldedAny || !recoverable || signal?.aborted || attempt >= MAX_RECOVERY_ATTEMPTS) {
        throw err;
      }
    }
  }
}

async function runAgyAcpText(
  model: string,
  messages: unknown[],
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined,
  reasoningEffort: string | undefined,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null,
  sessionMeta?: AcpSessionContextMeta
): Promise<string> {
  const parts: string[] = [];
  for await (const chunk of streamAgyAcpChunks(
    model,
    messages,
    tools,
    reasoningEffort,
    extraEnv,
    signal,
    sessionMeta
  )) {
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) {
      parts.push(delta);
    }
  }
  return parts.join("").trim();
}

export function createCliProviderOpenAIClient(options: CliCompatOptions): OpenAI {
  const create = async (
    params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
    reqOptions?: { signal?: AbortSignal | null }
  ) => {
    const isAntigravity = options.kind === "antigravity";
    const extraParams = params as unknown as {
      reasoning_effort?: string;
      _bitter_conversation_id?: string;
      _bitter_turn_id?: string;
      _bitter_force_fresh_session?: boolean;
    };
    const reasoningEffort = extraParams.reasoning_effort;
    const sessionMeta: AcpSessionContextMeta = {
      conversationId: extraParams._bitter_conversation_id,
      turnId: extraParams._bitter_turn_id,
      forceFreshSession: extraParams._bitter_force_fresh_session,
    };
    const messages = Array.isArray(params.messages) ? params.messages : [];
    const tools = Array.isArray(params.tools) ? params.tools : undefined;
    const model = params.model || "auto";

    if (params.stream) {
      if (isAntigravity) {
        return streamAgyAcpChunks(
          model,
          messages,
          tools,
          reasoningEffort,
          options.extraEnv,
          reqOptions?.signal,
          sessionMeta
        );
      }
      const prompt = formatMessagesToPrompt(messages, tools, 24_000);
      return streamCliChunks(
        options.kind,
        model,
        prompt,
        options.extraEnv,
        reqOptions?.signal
      );
    }

    const content = isAntigravity
      ? await runAgyAcpText(
          model,
          messages,
          tools,
          reasoningEffort,
          options.extraEnv,
          reqOptions?.signal,
          sessionMeta
        )
      : await runCliText(
          options.kind,
          model,
          formatMessagesToPrompt(messages, tools, 24_000),
          options.extraEnv,
          reqOptions?.signal
        );

    const response: OpenAI.Chat.Completions.ChatCompletion = {
      id: `chatcmpl-${options.kind}-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content, refusal: null },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
    };
    return response;
  };

  return {
    chat: {
      completions: {
        create,
      },
    },
  } as unknown as OpenAI;
}
