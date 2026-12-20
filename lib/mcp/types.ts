import "server-only";
import fs from "fs";
import path from "path";
import type { ChildProcess } from "child_process";
import { getBitterDataDir, type McpServerConfig } from "@/lib/mcp-store";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpInspectionResult {
  serverId: string;
  ok: boolean;
  tools: McpToolDefinition[];
  serverName?: string;
  protocolVersion?: string;
  instructions?: string;
  latencyMs: number;
  error?: string;
}

export interface McpInitMetadata {
  serverName?: string;
  protocolVersion?: string;
  instructions?: string;
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface PendingRpcEntry {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface PersistentStdioSession {
  serverId: string;
  fingerprint: string;
  child: ChildProcess;
  nextId: number;
  closed: boolean;
  stdoutBuf: Buffer;
  stderrText: string;
  pending: Map<number, PendingRpcEntry>;
  initMeta: McpInitMetadata;
  readyPromise: Promise<void>;
  idleTimer: NodeJS.Timeout | null;
  request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
  close: () => void;
}

export interface CachedToolsEntry {
  result: McpInspectionResult;
  fetchedAt: number;
}

export interface ActiveMcpToolBinding {
  functionName: string;
  server: McpServerConfig;
  tool: McpToolDefinition;
  serverInstructions?: string;
}

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MAX_SERVER_INSTRUCTIONS_CHARS = 4_000;
export const STDIO_SESSION_IDLE_MS = 30 * 60_000;
export const TOOLS_CACHE_TTL_MS = 15 * 60_000;
export const FAILED_CACHE_TTL_MS = 5 * 60_000;
export const LOCAL_FAILED_CACHE_TTL_MS = 20_000;
export const MCP_TOOL_OUTPUT_MAX_CHARS = 10_000;
export const MAX_ACTIVE_MCP_SERVERS = 12;
export const MAX_MCP_TOOLS_PER_SERVER = 120;
export const MAX_TOTAL_MCP_TOOLS = 240;

const MCP_LOG_MAX_BYTES = 512 * 1024;
const MCP_ARG_ALIAS_GROUPS: string[][] = [
  ["path", "filepath", "file", "filename", "targetpath"],
  ["content", "code", "source", "script", "text"],
  ["query", "pattern", "search", "q"],
];

export function appendMcpLog(level: "INFO" | "WARN" | "ERROR", serverId: string, message: string): void {
  try {
    const logDir = path.join(getBitterDataDir(), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "mcp.log");
    try {
      if (fs.statSync(logFile).size > MCP_LOG_MAX_BYTES) {
        const tail = fs.readFileSync(logFile, "utf8").slice(-Math.floor(MCP_LOG_MAX_BYTES / 2));
        fs.writeFileSync(logFile, tail, "utf8");
      }
    } catch {
      // File may not exist yet
    }
    const cleanMsg = message.replace(/\r?\n/g, " ").trim().slice(0, 600);
    fs.appendFileSync(logFile, `${new Date().toISOString()} [${level}] [${serverId}] ${cleanMsg}\n`, "utf8");
  } catch {
    // Non-fatal logging failure
  }
}

export function getMcpCacheTtlMs(server: McpServerConfig, ok: boolean | undefined): number {
  if (ok) return TOOLS_CACHE_TTL_MS;
  const rawUrl = (server.url || "").trim().toLowerCase();
  const isLoopback =
    rawUrl.startsWith("http://127.0.0.1") ||
    rawUrl.startsWith("http://localhost") ||
    rawUrl.startsWith("http://[::1]");
  return server.transport === "http" && isLoopback ? LOCAL_FAILED_CACHE_TTL_MS : FAILED_CACHE_TTL_MS;
}

export function extractInitMetadata(rawInit: unknown): McpInitMetadata {
  if (!rawInit || typeof rawInit !== "object") return {};
  const rec = rawInit as { protocolVersion?: unknown; instructions?: unknown; serverInfo?: { name?: unknown } };
  const serverName = typeof rec.serverInfo?.name === "string" && rec.serverInfo.name.trim() ? rec.serverInfo.name.trim() : undefined;
  const protocolVersion = typeof rec.protocolVersion === "string" && rec.protocolVersion.trim() ? rec.protocolVersion.trim() : undefined;
  const rawInstructions = typeof rec.instructions === "string" ? rec.instructions.trim() : "";
  const instructions = rawInstructions
    ? rawInstructions.length > MAX_SERVER_INSTRUCTIONS_CHARS
      ? `${rawInstructions.slice(0, MAX_SERVER_INSTRUCTIONS_CHARS)}\n...`
      : rawInstructions
    : undefined;
  return { serverName, protocolVersion, instructions };
}

export function buildMcpFunctionName(serverId: string, toolName: string): string {
  const s = serverId.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 22);
  const t = toolName.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34);
  return `mcp__${s || "srv"}__${t || "tool"}`.slice(0, 64);
}

function findAliasSchemaKey(
  compact: string,
  compactToProp: Map<string, string>,
  args: Record<string, unknown>,
  normalized: Record<string, unknown>
): string | null {
  for (const group of MCP_ARG_ALIAS_GROUPS) {
    if (!group.includes(compact)) continue;
    for (const candidate of group) {
      const schemaKey = compactToProp.get(candidate);
      if (schemaKey && !(schemaKey in args) && !(schemaKey in normalized)) return schemaKey;
    }
  }
  return null;
}

export function normalizeMcpToolArgs(
  args: Record<string, unknown>,
  inputSchema?: Record<string, unknown>
): Record<string, unknown> {
  if (!args || typeof args !== "object" || !inputSchema || typeof inputSchema !== "object") return args;
  const props = (inputSchema as { properties?: Record<string, unknown> }).properties;
  if (!props || typeof props !== "object") return args;
  const propKeys = Object.keys(props);
  if (propKeys.length === 0) return args;

  const propSet = new Set(propKeys);
  const compactToProp = new Map<string, string>();
  for (const pk of propKeys) compactToProp.set(pk.toLowerCase().replace(/[^a-z0-9]/g, ""), pk);

  const normalized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (propSet.has(k)) {
      normalized[k] = v;
      continue;
    }
    const compact = k.toLowerCase().replace(/[^a-z0-9]/g, "");
    const directMatch = compactToProp.get(compact);
    if (directMatch && !(directMatch in args) && !(directMatch in normalized)) {
      normalized[directMatch] = v;
      continue;
    }
    const aliasKey = findAliasSchemaKey(compact, compactToProp, args, normalized);
    normalized[aliasKey ?? k] = v;
  }
  return normalized;
}

export function compactMcpToolOutput(raw: string, maxChars = MCP_TOOL_OUTPUT_MAX_CHARS): string {
  if (!raw) return raw;
  const cleaned = raw.length > 4_000 ? raw.replace(/\n{3,}/g, "\n\n") : raw;
  if (cleaned.length <= maxChars) return cleaned;
  const headLen = Math.floor(maxChars * 0.76);
  const tailLen = Math.floor(maxChars * 0.2);
  const omitted = Math.max(0, cleaned.length - headLen - tailLen);
  return `${cleaned.slice(0, headLen)}\n... [omitted ${omitted} chars to save tokens — use targeted grep/search or line slice instead of dumping full scripts] ...\n${cleaned.slice(cleaned.length - tailLen)}`;
}
