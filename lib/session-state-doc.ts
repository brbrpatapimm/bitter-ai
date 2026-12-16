import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

export const MAX_SESSION_DOC_CHARS = 1_200;

export interface SessionStateSnapshot {
  conversationId: string;
  updatedAt: string;
  activeGoal: string;
  verified: string[];
  recentFiles: string[];
  pending: string[];
}

function sanitizeConvId(conversationId: string): string {
  return (conversationId || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
}

export function getSessionDocPath(conversationId: string, baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "sessions");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, `${sanitizeConvId(conversationId)}.session.md`);
}

export function readSessionStateDoc(conversationId: string, baseDataDir?: string): string {
  if (!conversationId) return "";
  const filePath = getSessionDocPath(conversationId, baseDataDir);
  if (!fs.existsSync(filePath)) return "";
  try {
    return fs.readFileSync(filePath, "utf8").trim().slice(0, MAX_SESSION_DOC_CHARS);
  } catch {
    return "";
  }
}

function extractPendingHints(assistantReply: string): string[] {
  const hints: string[] = [];
  const lines = (assistantReply || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^[-*•\s]+/, "").trim();
    if (!line || line.length > 180) continue;
    if (
      /\b(?:belum\s+(?:dilakukan|di-?replace|di-?commit|di-?push|di-?rilis|selesai|terverifikasi)|not\s+yet\s+(?:committed|pushed|replaced|deployed|verified)|pending\s*:|remaining\s*:|masih\s+pending)\b/i.test(
        line
      )
    ) {
      hints.push(line.replace(/[*`]/g, "").slice(0, 140));
      if (hints.length >= 2) break;
    }
  }
  return hints;
}

function extractVerifiedHints(trace: TurnTraceRecord, assistantReply: string): string[] {
  const verified: string[] = [];
  for (const tool of trace.tools) {
    if (!tool.ok) continue;
    if (tool.name === "run_verification") {
      verified.push(`${tool.target || "verification"}: PASS`);
    } else if (
      tool.name === "run_command" &&
      tool.target &&
      /\b(gradlew|mvn|pytest|npm\s+test|vitest|jest|tsc|eslint|cargo\s+(?:check|test)|verify-core)\b/i.test(
        tool.target
      )
    ) {
      verified.push(`${tool.target.replace(/\s+/g, " ").slice(0, 72)}: PASS`);
    }
  }
  if (verified.length === 0 && /\b(?:BUILD SUCCESSFUL|ALL \d+ .*PASSED|\d+\s+passed|0 error)\b/i.test(assistantReply)) {
    const m = assistantReply.match(/(?:BUILD SUCCESSFUL|ALL \d+ [^\n.]{0,40}PASSED|\d+\s+passed)/i);
    if (m) verified.push(m[0]);
  }
  return Array.from(new Set(verified)).slice(-3);
}

function extractTouchedFiles(trace: TurnTraceRecord): string[] {
  const files: string[] = [];
  for (const tool of trace.tools) {
    if (!tool.target) continue;
    if (tool.name === "edit_file" || tool.name === "write_file") {
      const base = path.basename(tool.target);
      if (base && !files.includes(base)) files.push(base);
    }
  }
  return files.slice(-6);
}

/**
 * Updates the rolling SESSION.md scratchpad asynchronously after each completed turn.
 * Strictly capped <= 1,200 chars so injecting it right before the user prompt never bloats
 * tokens and never invalidates the static system-prompt KV-cache prefix.
 */
export function updateSessionStateDoc(
  trace: TurnTraceRecord,
  options: {
    userMessage: string;
    assistantReply: string;
    cwd?: string;
    baseDataDir?: string;
  }
): string {
  const convId = trace.conversationId;
  if (!convId) return "";

  const prevDoc = readSessionStateDoc(convId, options.baseDataDir);
  const prevGoalMatch = prevDoc.match(/^- Goal:\s*(.+)$/m);
  const prevFilesMatch = prevDoc.match(/^- Recent files:\s*(.+)$/m);

  const cleanUser = (options.userMessage || "").replace(/\s+/g, " ").trim();
  const isShortFollowUp =
    cleanUser.length <= 28 &&
    /^(?:ya|iya|ok|oke|lanjut(?:kan)?|gas|continue|yes|resume|udah|belum)\b/i.test(cleanUser);
  const activeGoal =
    !isShortFollowUp && cleanUser.length >= 10
      ? cleanUser.slice(0, 150)
      : prevGoalMatch?.[1]?.trim() || cleanUser.slice(0, 150) || "Active workspace session";

  const verified = extractVerifiedHints(trace, options.assistantReply);
  const newFiles = extractTouchedFiles(trace);
  const prevFiles = prevFilesMatch
    ? prevFilesMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const mergedFiles = Array.from(new Set([...newFiles, ...prevFiles])).slice(0, 6);
  const pending = extractPendingHints(options.assistantReply);

  const lines: string[] = [
    "# SESSION.md",
    `- Goal: ${activeGoal}`,
    `- Last turn: ${trace.outcome} (${trace.tools.length} tools, ${trace.unrecoveredErrors} unrecovered errors)`,
  ];
  if (mergedFiles.length > 0) {
    lines.push(`- Recent files: ${mergedFiles.join(", ")}`);
  }
  if (verified.length > 0) {
    lines.push(`- Verified: ${verified.join(" | ")}`);
  }
  if (pending.length > 0) {
    lines.push(`- Pending: ${pending.join(" ; ")}`);
  }

  let body = lines.join("\n").trim();
  if (body.length > MAX_SESSION_DOC_CHARS) {
    body = `${body.slice(0, MAX_SESSION_DOC_CHARS - 4).trimEnd()}...`;
  }

  try {
    const sessionPath = getSessionDocPath(convId, options.baseDataDir);
    fs.writeFileSync(sessionPath, `${body}\n`, "utf8");
  } catch {
    // Non-fatal session doc write
  }

  return body;
}

/**
 * Formats the dynamic per-session state block to place right before the current user turn
 * (NOT in the static system prompt prefix, preserving prompt KV-cache hits).
 */
export function buildDynamicSessionStateBlock(
  conversationId?: string,
  baseDataDir?: string
): string {
  if (!conversationId) return "";
  const doc = readSessionStateDoc(conversationId, baseDataDir);
  if (!doc) return "";
  return `<session_state>\n${doc}\n</session_state>`;
}
