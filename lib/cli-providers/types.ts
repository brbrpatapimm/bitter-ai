import "server-only";

import type { ChildProcess } from "node:child_process";
import type OpenAI from "openai";

export type CliProviderKind = "antigravity" | "gemini-cli" | "claude-cli" | "codex-cli";

export const BITTER_AGY_APP_DATA_DIR = "bitter-ai-agy";
export const AGY_DAEMON_IDLE_MS = 30 * 60_000;
export const ACP_SESSION_IDLE_MS = 30 * 60_000;
export const MAX_WARM_ACP_SESSIONS = 8;
export const MAX_CLI_TOOL_BRIDGE_SIGNATURES = 220;

export const NO_TOOLS_ACP_DIRECTIVE =
  "[Bitter AI Direct Response Mode — NO TOOLS]\nNo tools are declared for this call. NEVER invoke any native CLI, shell, filesystem, or MCP tools (any native tool call will be rejected and cancel this turn). Answer directly and concisely from the prompt and any attached image(s) only.";

export const QUOTA_TEXT_RE =
  /\b(individual quota reached|quota(?:\s+has\s+been)?\s+(?:reached|exceeded|exhausted)|out of quota|no quota|model quota|usage limit|capacity exhausted|rate limit(?:ed)?|too many requests|resource_exhausted|credit balance|upgrade your subscription to increase your limits|limit reached for this model)\b/i;

export interface CliCompatOptions {
  kind: CliProviderKind;
  extraEnv?: Record<string, string>;
}

export interface AcpPendingRpc {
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

export interface TranslatedAcpToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface AcpSessionListener {
  onChunk: (text: string) => void;
  onThought?: (text: string) => void;
  onActivity?: () => void;
  onNativePermissionRejected?: (toolCall?: AcpRawToolCall) => void;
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

export interface AgyAcpDaemonState {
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

export interface AcpImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}

export type AcpPromptBlock = { type: "text"; text: string } | AcpImageBlock;

export interface AcpSessionContextMeta {
  conversationId?: string;
  turnId?: string;
  forceFreshSession?: boolean;
}

export interface AgyAcpAttemptOptions {
  forceFreshSession?: boolean;
  recoveryNotice?: string;
  conversationId?: string;
  turnId?: string;
}

export interface AgyAcpRunParams {
  model: string;
  messages: unknown[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined;
  reasoningEffort: string | undefined;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal | null;
  sessionMeta?: AcpSessionContextMeta;
}

export interface CliStreamEvent {
  delta?: string;
  error?: string;
  finalResponse?: string;
}
