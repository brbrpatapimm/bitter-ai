import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getBitterDataDir } from "@/lib/mcp-store";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { redactSecrets } from "@/lib/secret-mask";

export const DEFAULT_TOOL_RESULT_MAX_BYTES = 16 * 1024;
const HEAD_CHARS = 5_000;
const TAIL_CHARS = 3_000;

export interface ToolResultBudgetOutcome {
  content: string;
  truncated: boolean;
  originalBytes: number;
  keptBytes: number;
  spillPath?: string;
}

/**
 * Caps oversized tool outputs (>16KB by default) into a compact head+tail preview
 * while persisting the full secret-redacted log to a scratch file with a pointer path.
 */
export function budgetToolResultOutput(
  toolName: string,
  content: string,
  options?: {
    maxBytes?: number;
    spillDir?: string;
  }
): ToolResultBudgetOutcome {
  const raw = content ?? "";
  const maxBytes = options?.maxBytes ?? DEFAULT_TOOL_RESULT_MAX_BYTES;
  const originalBytes = Buffer.byteLength(raw, "utf8");
  if (originalBytes <= maxBytes) {
    return {
      content: raw,
      truncated: false,
      originalBytes,
      keptBytes: originalBytes,
    };
  }

  let spillPath: string | undefined;
  try {
    const dir = options?.spillDir ?? path.join(getBitterDataDir(), "terminal-spill");
    fs.mkdirSync(dir, { recursive: true });
    const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "tool";
    const id = crypto.randomBytes(4).toString("hex");
    spillPath = path.join(dir, `${safeTool}-${Date.now()}-${id}.log`);
    fs.writeFileSync(spillPath, redactSecrets(raw), "utf8");
  } catch (err) {
    reportSwallowedError("tool-budgeter", "writeSpillLog", err);
    spillPath = undefined;
  }

  const head = raw.slice(0, HEAD_CHARS).trimEnd();
  const tail = raw.slice(-TAIL_CHARS).trimStart();
  const omittedChars = Math.max(0, raw.length - head.length - tail.length);
  const pointerNote = spillPath
    ? `Full output saved to: ${spillPath} (inspect specific ranges with read_file or search_code).`
    : "Full output truncated to protect token budget.";
  const budgeted = [
    head,
    `\n... [Tool Result Budgeter: omitted ${omittedChars} chars (${originalBytes} bytes > ${maxBytes} bytes limit). ${pointerNote}] ...\n`,
    tail,
  ].join("\n");

  return {
    content: budgeted,
    truncated: true,
    originalBytes,
    keptBytes: Buffer.byteLength(budgeted, "utf8"),
    ...(spillPath ? { spillPath } : {}),
  };
}
