import "server-only";

import type OpenAI from "openai";
import {
  MAX_CLI_TOOL_BRIDGE_SIGNATURES,
  type AcpRawToolCall,
  type TranslatedAcpToolCall,
} from "./types";

function pickString(src: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    if (typeof src[key] === "string") return src[key] as string;
  }
  return "";
}

function pickNumber(src: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    if (typeof src[key] === "number") return src[key] as number;
  }
  return undefined;
}

function translateEditFile(src: Record<string, unknown>): Record<string, unknown> | null {
  const filePath = pickString(src, ["Path", "path"]);
  if (!filePath) return null;
  const rawEdits = Array.isArray(src.Edits)
    ? src.Edits
    : Array.isArray(src.edits)
      ? src.edits
      : null;

  if (rawEdits && rawEdits.length > 0) {
    const normalizedEdits = rawEdits
      .map((item) => {
        const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const target = pickString(rec, ["Target", "target"]);
        const replacement = pickString(rec, ["Replacement", "replacement"]);
        return target ? { target, replacement } : null;
      })
      .filter((x): x is { target: string; replacement: string } => x !== null);
    return normalizedEdits.length > 0 ? { path: filePath, edits: normalizedEdits } : null;
  }

  const target = pickString(src, ["Target", "target"]);
  if (!target) return null;
  const replacement = pickString(src, ["Replacement", "replacement"]);
  return { path: filePath, target, replacement };
}

function translateReadFile(src: Record<string, unknown>): Record<string, unknown> | null {
  const filePath = pickString(src, ["Path", "path"]);
  if (!filePath) return null;
  const startLine = pickNumber(src, ["StartLine", "start_line"]);
  const endLine = pickNumber(src, ["EndLine", "end_line"]);
  return {
    path: filePath,
    ...(startLine !== undefined ? { start_line: startLine } : {}),
    ...(endLine !== undefined ? { end_line: endLine } : {}),
  };
}

type NativeToolMapper = (
  src: Record<string, unknown>
) => { name: string; args: Record<string, unknown> } | null;

const NATIVE_TOOL_MAPPERS: Record<string, NativeToolMapper> = {
  write_file: (src) => {
    const filePath = pickString(src, ["Path", "path"]);
    if (!filePath) return null;
    return { name: "write_file", args: { path: filePath, content: pickString(src, ["Content", "content"]) } };
  },
  edit_file: (src) => {
    const args = translateEditFile(src);
    return args ? { name: "edit_file", args } : null;
  },
  read_file: (src) => {
    const args = translateReadFile(src);
    return args ? { name: "read_file", args } : null;
  },
  run_command: (src) => {
    const command = pickString(src, ["CommandLine", "command", "cmd", "script"]);
    return command.trim() ? { name: "run_command", args: { command } } : null;
  },
  search_web: (src) => {
    const query = pickString(src, ["query", "Query"]);
    return query.trim() ? { name: "web_search", args: { query } } : null;
  },
  web_search: (src) => {
    const query = pickString(src, ["query", "Query"]);
    return query.trim() ? { name: "web_search", args: { query } } : null;
  },
  ask_question: (src) =>
    Array.isArray(src.questions) && src.questions.length > 0
      ? { name: "ask_user", args: { questions: src.questions } }
      : null,
  ask_user: (src) =>
    Array.isArray(src.questions) && src.questions.length > 0
      ? { name: "ask_user", args: { questions: src.questions } }
      : null,
  update_steps: (src) =>
    Array.isArray(src.steps) && src.steps.length > 0
      ? { name: "update_plan", args: { steps: src.steps } }
      : null,
  update_plan: (src) =>
    Array.isArray(src.steps) && src.steps.length > 0
      ? { name: "update_plan", args: { steps: src.steps } }
      : null,
};

function mapKnownNativeTool(
  rawName: string,
  src: Record<string, unknown>,
  declaredToolNames?: Set<string>
): { name: string; args: Record<string, unknown> } | null {
  const mapper = Object.prototype.hasOwnProperty.call(NATIVE_TOOL_MAPPERS, rawName)
    ? NATIVE_TOOL_MAPPERS[rawName]
    : undefined;
  if (mapper) return mapper(src);
  return declaredToolNames?.has(rawName) ? { name: rawName, args: src } : null;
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
): TranslatedAcpToolCall | null {
  if (!raw || typeof raw !== "object") return null;
  const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!rawName) return null;

  const src =
    raw.args && typeof raw.args === "object"
      ? raw.args
      : raw.rawInput && typeof raw.rawInput === "object"
        ? raw.rawInput
        : {};

  const mapped = mapKnownNativeTool(rawName, src, declaredToolNames);
  if (!mapped) return null;
  if (declaredToolNames && declaredToolNames.size > 0 && !declaredToolNames.has(mapped.name)) {
    return null;
  }

  const id =
    typeof raw.toolCallId === "string" && raw.toolCallId.trim()
      ? `acp_${raw.toolCallId.trim().slice(-24)}`
      : `acp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  return {
    id,
    name: mapped.name,
    arguments: JSON.stringify(mapped.args),
  };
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

function formatCompactToolParamList(parameters: unknown): string {
  const props = (
    parameters as { properties?: Record<string, Record<string, unknown>> } | undefined
  )?.properties;
  if (!props || typeof props !== "object") return "";
  return Object.entries(props)
    .map(([name, schema]) => {
      if (
        schema?.type === "array" &&
        schema.items &&
        typeof schema.items === "object" &&
        (schema.items as Record<string, unknown>).type === "object"
      ) {
        const itemProps = (schema.items as { properties?: Record<string, unknown> }).properties;
        const itemKeys =
          itemProps && typeof itemProps === "object" ? Object.keys(itemProps).slice(0, 5) : [];
        if (itemKeys.length > 0) {
          return `${name}: [{${itemKeys.join(", ")}}]`;
        }
      }
      return name;
    })
    .join(", ");
}

function collectToolBridgeSignatures(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[]
): { coreSignatures: string[]; mcpSignatures: string[]; totalCount: number } {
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
    if (tool.function.name.startsWith("mcp__")) {
      const props = (
        tool.function.parameters as { properties?: Record<string, unknown> } | undefined
      )?.properties;
      const paramNames = props && typeof props === "object" ? Object.keys(props) : [];
      const sig = `${tool.function.name}(${paramNames.join(", ")})`;
      const desc = summarizeMcpToolDescription(tool.function.description, mcpDescMaxLen);
      mcpSignatures.push(desc ? `${sig} — ${desc}` : sig);
    } else {
      const paramList = formatCompactToolParamList(tool.function.parameters);
      coreSignatures.push(`${tool.function.name}(${paramList})`);
    }
    totalCount += 1;
    if (totalCount >= MAX_CLI_TOOL_BRIDGE_SIGNATURES) break;
  }

  return { coreSignatures, mcpSignatures, totalCount };
}

export function buildToolBridgeDirective(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined
): string {
  if (!Array.isArray(tools) || tools.length === 0) return "";
  const { coreSignatures, mcpSignatures, totalCount } = collectToolBridgeSignatures(tools);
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
