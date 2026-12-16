/**
 * Bitter AI Stream Guard & Tool-Call Recovery Engine
 *
 * Fixes two major failure modes of open-weights / reasoning models:
 * 1. Leaked XML / Hermes / Qwen tool calls (`<tool_call><function=write_file>...`)
 *    or `<think>...</think>` blocks emitted into `delta.content` instead of native JSON `tool_calls`.
 * 2. Runaway internal chain-of-thought monologue loops ("Let us do it. I'll call the tool.
 *    Since I'm in final mode... replace_string_in_file...") that ramble without emitting tools.
 */

import { redactSecrets } from "@/lib/secret-mask";

export interface ParsedToolCall {
  id: string;
  name: string;
  arguments: string;
}

// Matches DeepSeek DSML delimiters with fullwidth `｜` or ASCII `|`, 1-2 bars, optional spacing
const DSML_PREFIX = "<\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}";
const DSML_CLOSE_PREFIX = "<\\/\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}";

export const ACP_NATIVE_TOOL_REJECTED_MARKER =
  "<bitter_acp_native_tool_rejected></bitter_acp_native_tool_rejected>";

const HIDDEN_BLOCK_PAIRS: Array<{ open: RegExp; close: RegExp }> = [
  { open: /<bitter_acp_native_tool_rejected\b[^>]*>/i, close: /<\/bitter_acp_native_tool_rejected>/i },
  { open: /<context_summary\b[^>]*>/i, close: /<\/context_summary>/i },
  { open: /<think\b[^>]*>/i, close: /<\/think>/i },
  { open: /<thought\b[^>]*>/i, close: /<\/thought>/i },
  { open: /<reasoning\b[^>]*>/i, close: /<\/reasoning>/i },
  { open: /<tool_call\b[^>]*>/i, close: /<\/tool_call>/i },
  { open: /<function_call\b[^>]*>/i, close: /<\/function_call>/i },
  { open: /<function\s*=\s*[^>]+>/i, close: /<\/function>/i },
  { open: /<invoke\b[^>]*>/i, close: /<\/invoke>/i },
  {
    open: new RegExp(`${DSML_PREFIX}(?:function_calls|calls)\\b[^>]*>`, "i"),
    close: new RegExp(`${DSML_CLOSE_PREFIX}(?:function_calls|calls)\\s*>`, "i"),
  },
  {
    open: new RegExp(`${DSML_PREFIX}invoke\\b[^>]*>`, "i"),
    close: new RegExp(`${DSML_CLOSE_PREFIX}invoke\\s*>`, "i"),
  },
  {
    open: new RegExp(`${DSML_PREFIX}parameter\\b[^>]*>`, "i"),
    close: new RegExp(`${DSML_CLOSE_PREFIX}parameter\\s*>`, "i"),
  },
];

const STRAY_CONTROL_TAG_RE = new RegExp(
  `<\\/?\\s*(?:(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}(?:function_calls|calls|invoke|parameter)|(?:bitter_acp_native_tool_rejected|context_summary|think|thought|reasoning|tool_call|function_call|function|parameter|invoke))\\b[^>]*>`,
  "gi"
);

const PARTIAL_OPEN_PREFIXES = [
  "<bitter_acp",
  "</bitter_acp",
  "<context_summary",
  "</context_summary",
  "<think",
  "<thought",
  "<reasoning",
  "<tool_call",
  "<function_call",
  "<function=",
  "<function ",
  "<invoke",
  "<｜dsml",
  "<||dsml",
  "<|dsml",
  "</think",
  "</thought",
  "</reasoning",
  "</tool_call",
  "</function_call",
  "</function",
  "</parameter",
  "</invoke",
  "</｜dsml",
  "</||dsml",
  "</|dsml",
];

/**
 * Checks whether the tail of `buf` could be the incomplete beginning of a control tag
 * (e.g. `<`, `<t`, `<to`, `<tool_call`, `<function=`, `< | | DSML`).
 */
function findPotentialTagHoldbackIndex(buf: string): number {
  const lastLt = buf.lastIndexOf("<");
  if (lastLt === -1) return buf.length;
  const tail = buf.slice(lastLt);
  // If tag already closed with `>`, it's not an incomplete prefix
  if (tail.includes(">")) return buf.length;
  if (tail.length > 48) return buf.length;

  if (/^<\/?\s*[｜|]/.test(tail)) {
    return lastLt;
  }

  const lowerTail = tail.toLowerCase();
  for (const prefix of PARTIAL_OPEN_PREFIXES) {
    if (prefix.startsWith(lowerTail) || lowerTail.startsWith(prefix)) {
      return lastLt;
    }
  }
  return buf.length;
}

/**
 * Stateful real-time token sanitizer.
 * Intercepts `<think>`, `<thought>`, `<reasoning>`, `<tool_call>`, `<function=...>`,
 * `<function_call>`, and `<invoke>` blocks BEFORE they ever stream to the UI,
 * while keeping the complete `rawText` available for fallback tool-call extraction.
 */
export class StreamSanitizer {
  private pending = "";
  private activeCloseRe: RegExp | null = null;
  private inCodeFence = false;
  public rawText = "";
  public visibleText = "";
  public interceptedControlBlock = false;

  push(chunk: string): string {
    if (!chunk) return "";
    this.rawText += chunk;
    this.pending += chunk;
    return this.drain(false);
  }

  flush(): string {
    return this.drain(true);
  }

  private updateFenceState(emitted: string) {
    const matches = emitted.match(/```/g);
    if (matches && matches.length % 2 === 1) {
      this.inCodeFence = !this.inCodeFence;
    }
  }

  private drain(isFinal: boolean): string {
    let out = "";

    while (this.pending.length > 0) {
      if (this.activeCloseRe) {
        const closeMatch = this.activeCloseRe.exec(this.pending);
        if (closeMatch) {
          this.pending = this.pending.slice(closeMatch.index + closeMatch[0].length);
          this.activeCloseRe = null;
          continue;
        }
        // Keep only the last 64 chars in case long closing tags like DSML span chunks
        if (!isFinal && this.pending.length > 64) {
          this.pending = this.pending.slice(-64);
        } else if (isFinal) {
          this.pending = "";
        }
        break;
      }

      // Check if any hidden control block starts in `this.pending`
      // Note: `<tool_call>` / `<think>` / `<function=` are NEVER valid user HTML,
      // so we intercept them even if a model mistakenly wrapped them in a code fence.
      let earliestIdx = -1;
      let earliestLen = 0;
      let earliestClose: RegExp | null = null;

      for (const pair of HIDDEN_BLOCK_PAIRS) {
        const m = pair.open.exec(this.pending);
        if (m && (earliestIdx === -1 || m.index < earliestIdx)) {
          earliestIdx = m.index;
          earliestLen = m[0].length;
          earliestClose = pair.close;
        }
      }

      if (earliestIdx !== -1 && earliestClose) {
        const before = this.pending.slice(0, earliestIdx);
        if (before) {
          const cleaned = this.inCodeFence ? before : before.replace(STRAY_CONTROL_TAG_RE, "");
          out += cleaned;
          this.updateFenceState(cleaned);
        }
        this.pending = this.pending.slice(earliestIdx + earliestLen);
        this.activeCloseRe = earliestClose;
        this.interceptedControlBlock = true;
        continue;
      }

      // Strip stray closing control tags like `</think>` or `</tool_call>`
      if (!this.inCodeFence) {
        const strayMatch = STRAY_CONTROL_TAG_RE.exec(this.pending);
        STRAY_CONTROL_TAG_RE.lastIndex = 0;
        if (strayMatch) {
          const before = this.pending.slice(0, strayMatch.index);
          out += before;
          this.updateFenceState(before);
          this.pending = this.pending.slice(strayMatch.index + strayMatch[0].length);
          this.interceptedControlBlock = true;
          continue;
        }
      }

      if (isFinal) {
        const finalPiece = this.inCodeFence
          ? this.pending
          : this.pending.replace(STRAY_CONTROL_TAG_RE, "");
        out += finalPiece;
        this.updateFenceState(finalPiece);
        this.pending = "";
        break;
      }

      const safeEnd = findPotentialTagHoldbackIndex(this.pending);
      if (safeEnd > 0) {
        const safe = this.pending.slice(0, safeEnd);
        out += safe;
        this.updateFenceState(safe);
        this.pending = this.pending.slice(safeEnd);
      }
      break;
    }

    this.visibleText += out;
    return out;
  }
}

/**
 * Trims only a single leading/trailing line break around XML parameter bodies
 * so file indentation inside `<parameter=content>` is preserved accurately.
 */
function cleanXmlParamValue(raw: string): string {
  let s = raw;
  if (s.startsWith("\r\n")) s = s.slice(2);
  else if (s.startsWith("\n")) s = s.slice(1);
  if (s.endsWith("\r\n")) s = s.slice(0, -2);
  else if (s.endsWith("\n")) s = s.slice(0, -1);
  // If parameter value is single-line with spaces around path (e.g. ` C:\foo\bar.html `), trim it
  if (!s.includes("\n")) {
    return s.trim();
  }
  return s;
}

/**
 * Parses JSON strictly first; if an LLM accidentally left a raw newline/tab inside a long
 * JSON string literal (common in large 15KB batch `edit_file` `edits=[...]` arrays),
 * escapes control characters strictly inside double-quoted strings and retries `JSON.parse`.
 */
export function parseLenientJson(raw: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    // Fall through to control-char sanitization inside JSON strings
  }
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  try {
    return { ok: true, value: JSON.parse(out) };
  } catch {
    return { ok: false, value: undefined };
  }
}

function tryCoerceJsonValue(val: string): unknown {
  const trimmed = val.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    const parsed = parseLenientJson(trimmed);
    if (parsed.ok) return parsed.value;
    return val;
  }
  return val;
}

/**
 * Decodes standard XML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`) emitted
 * inside XML `<parameter=...>` tags for shell/path/query arguments (e.g. `2>&amp;1` -> `2>&1`),
 * while leaving source-code `content` untouched so HTML entities inside web files are preserved.
 */
function decodeXmlParamEntities(key: string, val: string): string {
  const lowerKey = key.toLowerCase();
  if (
    lowerKey === "content" ||
    lowerKey === "target" ||
    lowerKey === "replacement" ||
    lowerKey === "options" ||
    lowerKey === "edits" ||
    lowerKey === "questions" ||
    lowerKey === "html"
  ) {
    return val;
  }
  const trimmed = val.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return val;
  }
  if (!/&(?:amp|lt|gt|quot|apos|#39|#x27);/i.test(val)) {
    return val;
  }
  return val
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'");
}

function parseXmlParameters(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const tagHead =
    "<(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?parameter";
  const tagClose =
    "<\\/(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?parameter\\s*>";

  // Matches standard `<parameter=name>`, `<parameter name="name">`, AND `<｜DSML｜parameter name="name" string="true">`
  const closedRe = new RegExp(
    `${tagHead}(?:\\s*=\\s*["']?([a-zA-Z0-9_.-]+)["']?|\\s+name\\s*=\\s*["']([^"']+)["'])([^>]*)>([\\s\\S]*?)${tagClose}`,
    "gi"
  );
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = closedRe.exec(body)) !== null) {
    const key = (m[1] || m[2] || "").trim();
    const attrs = m[3] || "";
    const forceString = /string\s*=\s*["']?true["']?/i.test(attrs);
    if (key) {
      const cleaned = decodeXmlParamEntities(key, cleanXmlParamValue(m[4]));
      args[key] =
        forceString || key === "content" || key === "target" || key === "replacement"
          ? cleaned
          : tryCoerceJsonValue(cleaned);
    }
    lastIndex = closedRe.lastIndex;
  }

  // Handle one or more trailing/unclosed `<parameter=...>` segments (e.g. when a model
  // accidentally drops `</parameter>` between consecutive parameters or before `</tool_call>`).
  const remainder = body.slice(lastIndex);
  if (remainder.trim()) {
    const openRe = new RegExp(
      `${tagHead}(?:\\s*=\\s*["']?([a-zA-Z0-9_.-]+)["']?|\\s+name\\s*=\\s*["']([^"']+)["'])([^>]*)>`,
      "gi"
    );
    const opens: Array<{ key: string; forceString: boolean; valueStart: number; tagStart: number }> = [];
    let om: RegExpExecArray | null;
    while ((om = openRe.exec(remainder)) !== null) {
      const key = (om[1] || om[2] || "").trim();
      const attrs = om[3] || "";
      if (key) {
        opens.push({
          key,
          forceString: /string\s*=\s*["']?true["']?/i.test(attrs),
          valueStart: openRe.lastIndex,
          tagStart: om.index,
        });
      }
    }
    const trailingCloseRe = new RegExp(
      `(?:${tagClose}|<\\/(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?(?:function|tool_call|invoke|function_calls|calls)\\s*>)\\s*$`,
      "gi"
    );
    for (let i = 0; i < opens.length; i++) {
      const cur = opens[i];
      const valueEnd = i + 1 < opens.length ? opens[i + 1].tagStart : remainder.length;
      let rawVal = remainder.slice(cur.valueStart, valueEnd).replace(trailingCloseRe, "");
      // If a model wrote `</style>><parameter=target>` (stray `>` where `</parameter>` was dropped), trim only that doubled stray `>`
      if (i + 1 < opens.length && />>\s*$/.test(rawVal)) {
        rawVal = rawVal.replace(/>\s*$/, "");
      } else if (i + 1 === opens.length && />>\s*$/.test(rawVal)) {
        rawVal = rawVal.replace(/>\s*$/, "");
      }
      const cleaned = decodeXmlParamEntities(cur.key, cleanXmlParamValue(rawVal));
      if (cleaned) {
        args[cur.key] =
          cur.forceString ||
          cur.key === "content" ||
          cur.key === "target" ||
          cur.key === "replacement"
            ? cleaned
            : tryCoerceJsonValue(cleaned);
      }
    }
  }

  // Recover native-DSL tail drift on huge `write_file` blocks where a model omits `</parameter>`
  // and appends `,Overwrite:true,Path:C:\...\file.mjs}` at the end of `<parameter=content>`.
  if (
    typeof args.content === "string" &&
    !args.path &&
    !args.Path &&
    !args.filePath &&
    !args.file_path
  ) {
    const dslTailRe =
      /\r?\n?,\s*(?:Overwrite\s*:\s*(?:true|false)\s*,\s*)?Path\s*:\s*"?([^"\r\n}]+?)"?\s*\}?\s*$/;
    const tailMatch = dslTailRe.exec(args.content);
    if (tailMatch && tailMatch[1].trim()) {
      args.path = tailMatch[1].trim();
      args.content = args.content.slice(0, tailMatch.index);
    }
  }

  return args;
}

/**
 * Extracts leaked XML, DSML, or JSON text-based tool calls from raw model output
 * so Bitter AI executes them seamlessly instead of printing raw markup in chat.
 */
export function extractFallbackToolCalls(
  rawText: string,
  idFactory: (index: number) => string = (i) => `xml_tc_${Date.now()}_${i}`
): ParsedToolCall[] {
  if (!rawText) return [];
  const results: ParsedToolCall[] = [];
  let idx = 0;

  // 1. `<function=name> ... </function>` (inside or outside `<tool_call>`)
  const fnBlockRe =
    /<function\s*=\s*["']?([a-zA-Z0-9_:-]+)["']?\s*>([\s\S]*?)(?:<\/function>|<\/tool_call>|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = fnBlockRe.exec(rawText)) !== null) {
    const fnName = m[1].trim();
    const body = m[2];
    const params = parseXmlParameters(body);
    if (fnName) {
      results.push({
        id: idFactory(idx++),
        name: fnName,
        arguments: JSON.stringify(params),
      });
    }
  }

  if (results.length > 0) return results;

  // 2. DeepSeek DSML `<｜DSML｜invoke name="tool_name"> ... </｜DSML｜invoke>` (both ｜ and |)
  const dsmlInvokeRe = new RegExp(
    `${DSML_PREFIX}invoke\\s+name\\s*=\\s*["']([^"']+)["'][^>]*>([\\s\\S]*?)(?:${DSML_CLOSE_PREFIX}invoke\\s*>|$)`,
    "gi"
  );
  while ((m = dsmlInvokeRe.exec(rawText)) !== null) {
    const fnName = m[1].trim();
    const params = parseXmlParameters(m[2]);
    if (fnName) {
      results.push({
        id: idFactory(idx++),
        name: fnName,
        arguments: JSON.stringify(params),
      });
    }
  }

  if (results.length > 0) return results;

  // 3. `<invoke name="tool_name"><parameter name="k">v</parameter></invoke>`
  const invokeRe =
    /<invoke\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)(?:<\/invoke>|$)/gi;
  while ((m = invokeRe.exec(rawText)) !== null) {
    const fnName = m[1].trim();
    const params = parseXmlParameters(m[2]);
    if (fnName) {
      results.push({
        id: idFactory(idx++),
        name: fnName,
        arguments: JSON.stringify(params),
      });
    }
  }

  if (results.length > 0) return results;

  // 4. JSON inside `<tool_call>{"name": "...", "arguments": {...}}</tool_call>`
  const jsonTagRe =
    /<(?:tool_call|function_call)\b[^>]*>\s*(\{[\s\S]*?\})\s*<\/(?:tool_call|function_call)>/gi;
  while ((m = jsonTagRe.exec(rawText)) !== null) {
    try {
      const parsed = JSON.parse(m[1]) as {
        name?: string;
        function?: { name?: string; arguments?: unknown };
        arguments?: unknown;
        parameters?: unknown;
      };
      const fnName = (parsed.name || parsed.function?.name || "").trim();
      const rawArgs = parsed.arguments ?? parsed.function?.arguments ?? parsed.parameters ?? {};
      const argStr = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs);
      if (fnName) {
        results.push({
          id: idFactory(idx++),
          name: fnName,
          arguments: argStr,
        });
      }
    } catch {
      // Ignore malformed JSON block
    }
  }

  return results;
}

/**
 * Normalizes hallucinated tool names and argument aliases from open-weights models
 * (e.g. `replace_string_in_file`, `str_replace`, `multi_replace`, `view_file`)
 * onto Bitter AI's canonical tool names.
 */
export function normalizeToolCalls(calls: ParsedToolCall[]): ParsedToolCall[] {
  const expanded: ParsedToolCall[] = [];

  for (const call of calls) {
    let parsedArgs: Record<string, unknown> = {};
    if (call.arguments) {
      const lenient = parseLenientJson(call.arguments);
      if (lenient.ok && lenient.value && typeof lenient.value === "object" && !Array.isArray(lenient.value)) {
        parsedArgs = lenient.value as Record<string, unknown>;
      }
    }

    const lowerName = call.name.trim().toLowerCase();

    // Multi-edit aliases (`multi_replace`, `multi_replace_file_content`, `multi_edit`)
    if (
      lowerName === "multi_replace" ||
      lowerName === "multi_replace_file_content" ||
      lowerName === "multi_edit"
    ) {
      const filePath = String(
        parsedArgs.path ?? parsedArgs.filePath ?? parsedArgs.file_path ?? parsedArgs.TargetFile ?? ""
      );
      const chunks =
        (Array.isArray(parsedArgs.replacements) && parsedArgs.replacements) ||
        (Array.isArray(parsedArgs.edits) && parsedArgs.edits) ||
        (Array.isArray(parsedArgs.ReplacementChunks) && parsedArgs.ReplacementChunks) ||
        [];

      if (chunks.length > 0) {
        chunks.forEach((chunk, i) => {
          const rec = (chunk && typeof chunk === "object" ? chunk : {}) as Record<string, unknown>;
          const p = String(rec.path ?? rec.filePath ?? rec.file_path ?? filePath);
          const target = String(
            rec.target ?? rec.oldString ?? rec.old_string ?? rec.old_str ?? rec.TargetContent ?? ""
          );
          const replacement = String(
            rec.replacement ?? rec.newString ?? rec.new_string ?? rec.new_str ?? rec.ReplacementContent ?? ""
          );
          if (p && target) {
            expanded.push({
              id: `${call.id}_${i}`,
              name: "edit_file",
              arguments: JSON.stringify({ path: p, target, replacement }),
            });
          }
        });
        continue;
      }
    }

    // Surgical edit aliases (`replace_string_in_file`, `str_replace`, `patch_file`, etc.)
    if (
      lowerName === "replace_string_in_file" ||
      lowerName === "replace_in_file" ||
      lowerName === "replace_file_content" ||
      lowerName === "str_replace" ||
      lowerName === "str_replace_editor" ||
      lowerName === "patch_file" ||
      lowerName === "update_file" ||
      lowerName === "modify_file" ||
      lowerName === "edit_file"
    ) {
      let rawEdits: unknown[] | null = Array.isArray(parsedArgs.edits)
        ? parsedArgs.edits
        : Array.isArray(parsedArgs.Edits)
          ? parsedArgs.Edits
          : Array.isArray(parsedArgs.replacements)
            ? parsedArgs.replacements
            : null;
      const rawEditsStr =
        typeof parsedArgs.edits === "string"
          ? parsedArgs.edits
          : typeof parsedArgs.Edits === "string"
            ? parsedArgs.Edits
            : null;
      if (!rawEdits && rawEditsStr) {
        const parsedEditsRes = parseLenientJson(rawEditsStr);
        if (parsedEditsRes.ok && Array.isArray(parsedEditsRes.value)) {
          rawEdits = parsedEditsRes.value;
        }
      }

      const normalizedEdits = (rawEdits ?? [])
        .map((chunk) => {
          const rec = (chunk && typeof chunk === "object" ? chunk : {}) as Record<string, unknown>;
          const edTarget = String(
            rec.target ??
              rec.Target ??
              rec.oldString ??
              rec.old_string ??
              rec.old_str ??
              rec.old_text ??
              rec.search ??
              rec.find ??
              rec.TargetContent ??
              ""
          );
          const edRepl = String(
            rec.replacement ??
              rec.Replacement ??
              rec.newString ??
              rec.new_string ??
              rec.new_str ??
              rec.new_text ??
              rec.replace ??
              rec.ReplacementContent ??
              ""
          );
          const edStartAnchor = String(rec.start_anchor ?? rec.startAnchor ?? "").trim();
          const edEndAnchor = String(rec.end_anchor ?? rec.endAnchor ?? "").trim();
          const edInsertAfter = String(rec.insert_after ?? rec.insertAfter ?? "").trim();
          const edReplaceAll = Boolean(rec.replace_all ?? rec.replaceAll);
          if (edStartAnchor || edInsertAfter) {
            return {
              ...(edStartAnchor ? { start_anchor: edStartAnchor } : {}),
              ...(edEndAnchor ? { end_anchor: edEndAnchor } : {}),
              ...(edInsertAfter ? { insert_after: edInsertAfter } : {}),
              replacement: edRepl,
            };
          }
          return edTarget
            ? {
                target: edTarget,
                replacement: edRepl,
                ...(edReplaceAll ? { replace_all: true } : {}),
              }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const topStartAnchor = String(
        parsedArgs.start_anchor ?? parsedArgs.startAnchor ?? ""
      ).trim();
      const topEndAnchor = String(
        parsedArgs.end_anchor ?? parsedArgs.endAnchor ?? ""
      ).trim();
      const topInsertAfter = String(
        parsedArgs.insert_after ?? parsedArgs.insertAfter ?? ""
      ).trim();

      const normArgs: Record<string, unknown> = {
        path: String(
          parsedArgs.path ??
            parsedArgs.Path ??
            parsedArgs.filePath ??
            parsedArgs.file_path ??
            parsedArgs.filename ??
            parsedArgs.TargetFile ??
            ""
        ),
        ...(normalizedEdits.length > 0
          ? { edits: normalizedEdits }
          : topStartAnchor || topInsertAfter
            ? {
                ...(topStartAnchor ? { start_anchor: topStartAnchor } : {}),
                ...(topEndAnchor ? { end_anchor: topEndAnchor } : {}),
                ...(topInsertAfter ? { insert_after: topInsertAfter } : {}),
                replacement: String(
                  parsedArgs.replacement ??
                    parsedArgs.Replacement ??
                    parsedArgs.newString ??
                    parsedArgs.new_string ??
                    parsedArgs.new_str ??
                    parsedArgs.new_text ??
                    parsedArgs.replace ??
                    parsedArgs.ReplacementContent ??
                    ""
                ),
              }
            : {
                target: String(
                  parsedArgs.target ??
                    parsedArgs.Target ??
                    parsedArgs.oldString ??
                    parsedArgs.old_string ??
                    parsedArgs.old_str ??
                    parsedArgs.old_text ??
                    parsedArgs.search ??
                    parsedArgs.find ??
                    parsedArgs.TargetContent ??
                    ""
                ),
                replacement: String(
                  parsedArgs.replacement ??
                    parsedArgs.Replacement ??
                    parsedArgs.newString ??
                    parsedArgs.new_string ??
                    parsedArgs.new_str ??
                    parsedArgs.new_text ??
                    parsedArgs.replace ??
                    parsedArgs.ReplacementContent ??
                    ""
                ),
                replace_all: Boolean(parsedArgs.replace_all ?? parsedArgs.replaceAll),
              }),
      };
      expanded.push({
        id: call.id,
        name: "edit_file",
        arguments: JSON.stringify(normArgs),
      });
      continue;
    }

    // Write file aliases
    if (
      lowerName === "write_file" ||
      lowerName === "write_to_file" ||
      lowerName === "create_file" ||
      lowerName === "save_file"
    ) {
      const normArgs = {
        path: String(
          parsedArgs.path ??
            parsedArgs.Path ??
            parsedArgs.filePath ??
            parsedArgs.file_path ??
            parsedArgs.filename ??
            parsedArgs.TargetFile ??
            ""
        ),
        content: String(
          parsedArgs.content ??
            parsedArgs.Content ??
            parsedArgs.code ??
            parsedArgs.text ??
            parsedArgs.file_content ??
            parsedArgs.CodeContent ??
            ""
        ),
      };
      expanded.push({
        id: call.id,
        name: "write_file",
        arguments: JSON.stringify(normArgs),
      });
      continue;
    }

    // Read file aliases — MUST preserve start_line / end_line so paginated reads work cleanly
    // and distinct line slices never collide in ToolLoopBreaker's exact_repeat detector.
    if (
      lowerName === "read_file" ||
      lowerName === "view_file" ||
      lowerName === "open_file" ||
      lowerName === "get_file"
    ) {
      const toPositiveInt = (v: unknown): number | undefined => {
        if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
        if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) {
          const n = Number(v.trim());
          if (Number.isFinite(n) && n >= 1) return Math.floor(n);
        }
        return undefined;
      };
      const startLine = toPositiveInt(
        parsedArgs.start_line ??
          parsedArgs.startLine ??
          parsedArgs.StartLine ??
          parsedArgs.from_line ??
          parsedArgs.start
      );
      const endLine = toPositiveInt(
        parsedArgs.end_line ??
          parsedArgs.endLine ??
          parsedArgs.EndLine ??
          parsedArgs.to_line ??
          parsedArgs.end
      );
      expanded.push({
        id: call.id,
        name: "read_file",
        arguments: JSON.stringify({
          path: String(
            parsedArgs.path ??
              parsedArgs.Path ??
              parsedArgs.filePath ??
              parsedArgs.file_path ??
              parsedArgs.AbsolutePath ??
              ""
          ),
          ...(startLine !== undefined ? { start_line: startLine } : {}),
          ...(endLine !== undefined ? { end_line: endLine } : {}),
        }),
      });
      continue;
    }

    // Search aliases
    if (
      lowerName === "grep_search" ||
      lowerName === "ripgrep" ||
      lowerName === "find_in_files" ||
      lowerName === "grep"
    ) {
      expanded.push({
        id: call.id,
        name: "search_code",
        arguments: JSON.stringify({
          query: String(parsedArgs.query ?? parsedArgs.pattern ?? parsedArgs.Query ?? ""),
          ...(parsedArgs.path || parsedArgs.SearchPath
            ? { path: String(parsedArgs.path ?? parsedArgs.SearchPath) }
            : {}),
          ...(parsedArgs.extension ? { extension: String(parsedArgs.extension) } : {}),
          ...(parsedArgs.regex !== undefined ? { regex: Boolean(parsedArgs.regex) } : {}),
        }),
      });
      continue;
    }

    // Command execution aliases (also normalize parameter names like CommandLine / cmd / script on `run_command` itself!)
    if (
      lowerName === "run_command" ||
      lowerName === "run_in_terminal" ||
      lowerName === "execute_command" ||
      lowerName === "bash" ||
      lowerName === "shell" ||
      lowerName === "powershell"
    ) {
      const timeoutMsRaw = parsedArgs.timeout_ms ?? parsedArgs.timeoutMs;
      const timeoutMs =
        typeof timeoutMsRaw === "number" && Number.isFinite(timeoutMsRaw)
          ? timeoutMsRaw
          : typeof timeoutMsRaw === "string" && /^\s*\d+\s*$/.test(timeoutMsRaw)
            ? Number(timeoutMsRaw.trim())
            : undefined;
      const resolvedCmd = String(
        parsedArgs.command ??
          parsedArgs.CommandLine ??
          parsedArgs.cmd ??
          parsedArgs.script ??
          ""
      );
      expanded.push({
        id: call.id,
        name: "run_command",
        arguments: JSON.stringify({
          command: resolvedCmd,
          ...(parsedArgs.cwd ? { cwd: String(parsedArgs.cwd) } : {}),
          ...(parsedArgs.sandbox ? { sandbox: String(parsedArgs.sandbox) } : {}),
          ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
        }),
      });
      continue;
    }

    expanded.push(call);
  }

  return expanded;
}

const MONOLOGUE_LEAK_PHRASES: RegExp[] = [
  /\bi['’]ll call the tool\b/i,
  /\bneed to actually make the tool call\b/i,
  /\bi['’]ll respond with tool calls?\b/i,
  /\bsince i['’]m in final mode\b/i,
  /\bi already said\s+["']?i['’]ll\b/i,
  /\blet us (?:do it|execute|construct them|make the edits|do it properly)\b/i,
  /\breplace_string_in_file\b/i,
  /\bmulti_replace\b/i,
  /\bshould just do it\b/i,
  /\bi['’]ll apply them now\b/i,
  /\bi['’]ll verify the exact strings\b/i,
  /\blet['’]s call the tool\b/i,
];

/**
 * Detects runaway internal chain-of-thought self-talk loops emitted into user-facing text
 * (e.g. Nemotron / DeepSeek rambling "Let us do it. I'll call the tool. Since I'm in final mode...").
 */
export function detectMonologueLoop(text: string): {
  isLoop: boolean;
  reason?: string;
} {
  if (!text || text.length < 180) return { isLoop: false };

  // Strip fenced code blocks so code examples never trigger false positives
  const prose = text.replace(/```[\s\S]*?```/g, " ").trim();
  if (prose.length < 140) return { isLoop: false };

  // 1. High-precision leaked tool-narration detector
  let phraseHits = 0;
  for (const re of MONOLOGUE_LEAK_PHRASES) {
    if (re.test(prose)) phraseHits++;
  }
  if (phraseHits >= 2) {
    return {
      isLoop: true,
      reason: `leaked_tool_monologue (${phraseHits} signals)`,
    };
  }

  // 2. Degenerate n-gram repetition loop detector (for long rambling loops > 420 chars)
  if (prose.length >= 420) {
    const words = prose
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 0);
    if (words.length >= 65) {
      const seen = new Set<string>();
      let repeats = 0;
      const totalShingles = words.length - 3;
      for (let i = 0; i < totalShingles; i++) {
        const shingle = `${words[i]} ${words[i + 1]} ${words[i + 2]} ${words[i + 3]}`;
        if (seen.has(shingle)) repeats++;
        else seen.add(shingle);
      }
      const repeatRatio = repeats / Math.max(1, totalShingles);
      if (repeatRatio >= 0.42) {
        return {
          isLoop: true,
          reason: `repetitive_degeneration (${Math.round(repeatRatio * 100)}%)`,
        };
      }
    }
  }

  return { isLoop: false };
}

/**
 * Strips any legacy leaked `<think>`, `<tool_call>`, or `<function=...>` blocks
 * from stored assistant messages before feeding conversation history back to an LLM
 * so models do not imitate broken formatting from prior turns.
 */
export function sanitizeHistoryAssistantText(text: string): string {
  if (!text) return "";
  const dsmlBlockRe = new RegExp(
    `${DSML_PREFIX}(?:function_calls|calls|invoke)\\b[^>]*>[\\s\\S]*?(?:${DSML_CLOSE_PREFIX}(?:function_calls|calls|invoke)\\s*>|$)`,
    "gi"
  );
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, "")
    .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi, "")
    .replace(/<function_call\b[^>]*>[\s\S]*?(?:<\/function_call>|$)/gi, "")
    .replace(/<function\s*=\s*[^>]+>[\s\S]*?(?:<\/function>|$)/gi, "")
    .replace(dsmlBlockRe, "")
    .replace(STRAY_CONTROL_TAG_RE, "")
    .trim();
}

/**
 * Returns true if the user prompt is a substantive task (coding, debugging, research,
 * editing, analysis) rather than a tiny greeting ("hi", "halo", "ok").
 */
export function isSubstantiveTaskPrompt(message: string, hasAttachments: boolean): boolean {
  if (hasAttachments) return true;
  const trimmed = message.trim();
  if (trimmed.length >= 18) return true;
  if (trimmed.startsWith("/")) return true;
  return /^(fix|buat|ubah|edit|cari|cek|check|build|run|test|git|list|read|baca|hapus|debug)/i.test(
    trimmed
  );
}

export interface NormalizedPlanStep {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

/**
 * Normalizes a committed step list from `update_plan`:
 * - Strips accidental step prefixes ("Step 1:", "1.", "0.1 ", "[P0] ")
 * - Validates statuses including "skipped"
 * - Deduplicates consecutive identical titles and caps at 12 steps
 */
export function normalizeCommittedPlanSteps(
  rawSteps: unknown[],
  forcePending = false
): NormalizedPlanStep[] {
  const out: NormalizedPlanStep[] = [];
  for (const item of rawSteps.slice(0, 12)) {
    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const rawTitle = String(rec.title ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(
        /^(?:(?:\[)?(?:step|fase|phase|tahap|task)\s*\d+[a-z]?(?:\])?\s*[:.\-–—]\s*|\d+(?:\.\d+)*\s*[.):\-–—]\s*|\[?P[0-3]\]?\s*[:.\-–—]?\s*)/i,
        ""
      )
      .trim();
    if (!rawTitle) continue;
    const title = rawTitle.length > 110 ? `${rawTitle.slice(0, 107).trimEnd()}...` : rawTitle;
    const st = String(rec.status ?? "pending").trim().toLowerCase();
    const status: NormalizedPlanStep["status"] = forcePending
      ? "pending"
      : st === "done" || st === "in_progress" || st === "skipped" || st === "failed"
        ? st
        : "pending";
    const prev = out[out.length - 1];
    if (prev && prev.title.toLowerCase() === title.toLowerCase()) {
      prev.status = status;
      continue;
    }
    out.push({ title, status });
  }
  return out;
}

/**
 * Produces a concise, human-readable Antigravity-style checklist label for any tool call.
 */
export function formatAutoStepForTool(
  toolName: string,
  args: Record<string, unknown>
): { groupKey: string; title: string } {
  const shortFile = (raw: unknown): string => {
    const s = String(raw ?? "").trim();
    if (!s) return "file";
    const base = s.split(/[\\/]/).filter(Boolean).pop() || s;
    return base.length > 32 ? `${base.slice(0, 29)}...` : base;
  };
  const clip = (raw: unknown, max = 34): string => {
    const s = redactSecrets(String(raw ?? "").trim().replace(/\s+/g, " "));
    return s.length > max ? `${s.slice(0, max - 3)}...` : s;
  };

  switch (toolName) {
    case "list_files":
      return {
        groupKey: "inspect_files",
        title: args.path ? `Inspect folder ${shortFile(args.path)}` : "Inspect workspace directory",
      };
    case "read_file":
      return {
        groupKey: "read_files",
        title: `Read ${shortFile(args.path)}`,
      };
    case "search_code":
      return {
        groupKey: "search_code",
        title: args.query ? `Search codebase for "${clip(args.query, 28)}"` : "Search codebase",
      };
    case "find_symbol":
      return {
        groupKey: "find_symbol",
        title: args.symbol ? `Locate symbol ${clip(args.symbol, 28)}` : "Find symbol references",
      };
    case "get_dependency_graph":
      return {
        groupKey: "dep_graph",
        title: args.focus_file
          ? `Analyze dependencies of ${shortFile(args.focus_file)}`
          : "Analyze codebase dependency graph",
      };
    case "edit_file":
      return {
        groupKey: `edit:${shortFile(args.path)}`,
        title: `Edit ${shortFile(args.path)}`,
      };
    case "write_file":
      return {
        groupKey: `write:${shortFile(args.path)}`,
        title: `Write ${shortFile(args.path)}`,
      };
    case "run_verification":
      return {
        groupKey: "verify",
        title: `Verify project (${String(args.kind || "auto")})`,
      };
    case "git_inspect":
      return {
        groupKey: "git_inspect",
        title: `Inspect Git ${String(args.mode || "status")}`,
      };
    case "repo_map":
      return {
        groupKey: "repo_map",
        title: args.focus_query
          ? `Map repo (${clip(args.focus_query, 24)})`
          : args.subpath
            ? `Map repo (${clip(args.subpath, 24)})`
            : "Map repository architecture",
      };
    case "find_callers":
      return {
        groupKey: `callers:${clip(args.symbol, 22)}`,
        title: args.symbol ? `Find callers of ${clip(args.symbol, 26)}` : "Find symbol callers",
      };
    case "read_symbol":
      return {
        groupKey: `sym:${clip(args.symbol, 22)}`,
        title: args.symbol ? `Read symbol ${clip(args.symbol, 26)}` : "Read symbol source",
      };
    case "lsp_query":
      return {
        groupKey: `lsp:${String(args.action || "query")}`,
        title: args.symbol
          ? `LSP ${String(args.action || "query")} (${clip(args.symbol, 22)})`
          : `LSP ${String(args.action || "query")}`,
      };
    case "semantic_code_search":
      return {
        groupKey: "semantic_search",
        title: args.query
          ? `Semantic search "${clip(args.query, 26)}"`
          : "Semantic codebase search",
      };
    case "git_action":
      return {
        groupKey: `git_${String(args.action || "action")}`,
        title: `Run Git ${String(args.action || "action")}`,
      };
    case "run_command":
      return {
        groupKey: `cmd:${clip(args.command, 20)}`,
        title: args.command ? `Run "${clip(args.command, 34)}"` : "Run terminal command",
      };
    case "web_search":
      return {
        groupKey: "web_search",
        title: args.query ? `Search web for "${clip(args.query, 28)}"` : "Search the web",
      };
    case "deep_research":
      return {
        groupKey: "deep_research",
        title: args.topic
          ? `Deep research: "${clip(args.topic, 28)}"`
          : "Run multi-source deep research",
      };
    case "schedule_automation":
      return {
        groupKey: "schedule_automation",
        title: args.name
          ? `Schedule routine "${clip(args.name, 26)}"`
          : "Schedule background automation",
      };
    case "scrape_url":
      return {
        groupKey: "scrape_url",
        title: args.url ? `Read webpage ${clip(args.url, 32)}` : "Read webpage",
      };
    case "reverse_image_search":
      return {
        groupKey: "reverse_image_search",
        title: args.image_url
          ? `Reverse image search ${clip(args.image_url, 26)}`
          : "Reverse image search (public web)",
      };
    case "convert_pdf_to_editable_pptx":
      return {
        groupKey: "convert_pdf_to_editable_pptx",
        title: args.output_pptx
          ? `Convert PDF to editable PPTX (${shortFile(args.output_pptx)})`
          : "Convert PDF to visual-preserving editable PPTX",
      };
    case "inspect_video":
      return {
        groupKey: "inspect_video",
        title: args.path ? `Watch video ${shortFile(args.path)}` : "Inspect video frames",
      };
    case "preview_web":
      return {
        groupKey: "preview_web",
        title: args.target ? `Preview ${shortFile(args.target)} (desktop + mobile)` : "Preview rendered webpage",
      };
    case "generate_image":
      return {
        groupKey: "generate_image",
        title: args.save_path ? `Generate visual ${shortFile(args.save_path)}` : "Generate visual asset",
      };
    case "manage_dev_server": {
      const act = String(args.action ?? "start");
      if (act === "stop") {
        return { groupKey: "dev_server", title: "Stop background dev server" };
      }
      if (act === "logs" || act === "status" || act === "list") {
        return { groupKey: "dev_server", title: "Inspect dev server status/logs" };
      }
      return {
        groupKey: "dev_server",
        title: args.command ? `Start dev server (${clip(args.command, 28)})` : "Start background dev server",
      };
    }
    case "capture_screenshot":
      return {
        groupKey: "screenshot",
        title: args.app ? `Capture ${clip(args.app, 24)} window` : "Capture desktop screen",
      };
    case "compare_screenshots":
      return {
        groupKey: "visual_diff",
        title: "Compare Before/After visual diff",
      };
    case "inspect_image":
      return {
        groupKey: "inspect_image",
        title: `Analyze image ${shortFile(args.path)}`,
      };
    case "get_screen_activity":
      return {
        groupKey: "screen_activity",
        title: "Inspect active desktop windows",
      };
    case "inspect_app_ui":
      return {
        groupKey: `app_ui:${clip(args.app, 18)}`,
        title: args.app ? `Inspect ${clip(args.app, 22)} UI` : "Inspect desktop app UI",
      };
    case "control_app": {
      const appLabel = args.app ? clip(args.app, 20) : "desktop app";
      const act = String(args.action || "control");
      if (act === "list_apps") {
        return {
          groupKey: "app_list",
          title: args.search
            ? `Find installed apps matching "${clip(args.search, 22)}"`
            : "List installed & running apps",
        };
      }
      if (act === "list_tabs") {
        return {
          groupKey: "browser_tabs",
          title: `List open ${appLabel} tabs`,
        };
      }
      if (act === "enable_browser_cdp") {
        return {
          groupKey: "browser_cdp_enable",
          title: `Enable Background Control for ${appLabel}`,
        };
      }
      if (act === "search_youtube") {
        return {
          groupKey: `yt_search:${clip(args.query || args.text, 18)}`,
          title: `Search YouTube for "${clip(args.query || args.text, 24)}"`,
        };
      }
      if (act === "navigate_url") {
        return {
          groupKey: `nav:${clip(args.url || args.target, 20)}`,
          title: `Navigate ${appLabel} to ${clip(args.url || args.target, 26)}`,
        };
      }
      if (act === "media") {
        return {
          groupKey: `app_media:${appLabel}`,
          title: `Media ${String(args.media_action || "play_pause")} on ${appLabel}`,
        };
      }
      if (act === "batch") {
        const count = Array.isArray(args.steps) ? args.steps.length : 0;
        return {
          groupKey: `app_batch:${appLabel}`,
          title: count > 0 ? `Run ${count} browser steps in ${appLabel}` : `Run browser batch in ${appLabel}`,
        };
      }
      if (act === "eval_js") {
        return {
          groupKey: `app_eval:${appLabel}`,
          title: `Run DOM automation in ${appLabel}`,
        };
      }
      if (act === "whatsapp_send") {
        return {
          groupKey: `wa_send:${clip(args.contact, 20)}`,
          title: args.contact
            ? `Send WhatsApp message to ${clip(args.contact, 22)}`
            : "Send WhatsApp Web message",
        };
      }
      if (act === "google_forms_build") {
        const count = Array.isArray(args.questions) ? args.questions.length : 0;
        return {
          groupKey: "gforms_build",
          title:
            count > 0
              ? `Build Google Form (${count} questions)`
              : "Update Google Form in browser",
        };
      }
      if (act === "check_page_health") {
        return {
          groupKey: "page_health",
          title: "Verify live web preview health",
        };
      }
      if (act === "click_element" && args.element_name) {
        return {
          groupKey: `app_click:${clip(args.element_name, 16)}`,
          title: `Click "${clip(args.element_name, 22)}" in ${appLabel}`,
        };
      }
      if (act === "launch" && args.target) {
        return {
          groupKey: `app_launch:${clip(args.target, 16)}`,
          title: `Launch ${clip(args.target, 26)}`,
        };
      }
      return {
        groupKey: `app_ctrl:${appLabel}:${act}`,
        title: `Control ${appLabel} (${act})`,
      };
    }
    case "spawn_subagents":
      return {
        groupKey: "subagents",
        title: "Run parallel sub-agents",
      };
    case "solve_with_tournament":
      return {
        groupKey: "tournament",
        title: "Run multi-model Git-worktree tournament",
      };
    case "read_skill":
      return {
        groupKey: "read_skill",
        title: args.name ? `Load skill ${clip(args.name, 26)}` : "Load skill instructions",
      };
    default:
      if (toolName.startsWith("mcp__")) {
        const clean = toolName.replace(/^mcp__/, "").replace(/__/g, " / ");
        return {
          groupKey: `mcp:${clean}`,
          title: `Call MCP ${clip(clean, 32)}`,
        };
      }
      return {
        groupKey: toolName,
        title: `Execute ${clip(toolName, 30)}`,
      };
  }
}

export interface DetectedUserQuestion {
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

/**
 * Fallback detector: when an LLM ends its response with a clear confirmation question
 * (e.g. "Konfirmasi mau tutup Discord?") or a numbered choice list without calling `ask_user`,
 * extracts a structured interactive question card so the user can still answer with 1 click.
 */
export function extractImplicitUserQuestion(
  assistantText: string
): DetectedUserQuestion[] | null {
  if (!assistantText || assistantText.trim().length < 8) return null;

  // Strip fenced code blocks so code never confuses detection
  const prose = assistantText.replace(/```[\s\S]*?```/g, "").trim();
  if (!prose || prose.length > 2000) return null;

  // Never attach a bogus action-confirmation popup (e.g. "Ya, tutup sekarang")
  // when the assistant is explaining that a feature like `/control-device` is locked/unavailable.
  const isLockedCapabilityRefusal =
    /\/control-device/i.test(prose) &&
    /\b(terkunci|locked|tidak bisa|tidak dapat|cannot|unable|aktifkan|enable|belum aktif|jalankan perintah|kirim ulang|ketik)\b/i.test(
      prose
    );
  if (isLockedCapabilityRefusal) return null;

  const lines = prose
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const isIndonesian =
    /\b(apakah|konfirmasi|mau|pilih|lanjutkan|lanjut|tutup|hapus|batal|kamu|anda|yang mana|silakan|ingin)\b/i.test(
      prose
    );

  // Pattern 1: Explicit numbered options (2-5 items) alongside a question or choice prompt
  const optionLines: string[] = [];
  for (const line of lines) {
    const m = /^(?:\d+[.)]\s+|[-*]\s+\*\*[^*]+\*\*[:\-–—]\s*)(.+)$/.exec(line);
    if (m && /^\d+[.)]\s+/.test(line)) {
      const cleaned = m[1]
        .replace(/\*\*/g, "")
        .replace(/`/g, "")
        .trim();
      if (cleaned.length >= 2 && cleaned.length <= 130) {
        optionLines.push(cleaned);
      }
    }
  }

  const questionLine = [...lines]
    .reverse()
    .find((l) => l.endsWith("?") && l.length >= 8 && l.length <= 240);

  if (
    optionLines.length >= 2 &&
    optionLines.length <= 5 &&
    (questionLine || /\b(pilih|choose|select|opsi|option|pilihan|yang mana|which one)\b/i.test(prose))
  ) {
    const qText = (questionLine || lines[0])
      .replace(/\*\*/g, "")
      .replace(/^#+\s*/, "")
      .trim();
    return [
      {
        question: qText,
        options: optionLines,
        isMultiSelect: /\b(boleh lebih dari satu|pilih beberapa|select all|multiple)\b/i.test(prose),
      },
    ];
  }

  // Pattern 2: Direct confirmation / yes-no question at the end of the response
  const tailLines = lines.slice(-3).join(" ");
  if (tailLines.includes("?")) {
    const sentences = tailLines
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.endsWith("?"));
    const lastQ = sentences[sentences.length - 1];
    if (lastQ && lastQ.length >= 8 && lastQ.length <= 220) {
      const isActionConfirm =
        /\b(konfirmasi|confirm|lanjut|lanjutkan|proceed|continue|tutup|close|hapus|delete|install|jalankan|run|eksekusi|execute|mau saya|ingin saya|apakah kamu|apakah anda|should i|would you like|do you want|want me to|ready to)\b/i.test(
          lastQ
        );
      if (isActionConfirm) {
        const cleanQ = lastQ.replace(/\*\*/g, "").trim();
        const isCloseQ = /\b(tutup|close)\b/i.test(cleanQ);
        const isDeleteQ = /\b(hapus|delete|remove)\b/i.test(cleanQ);
        const options = isIndonesian
          ? isCloseQ
            ? ["Ya, tutup sekarang (Recommended)", "Batal — biarkan tetap terbuka"]
            : isDeleteQ
              ? ["Ya, hapus sekarang", "Batal — jangan hapus (Recommended)"]
              : ["Ya, lanjutkan (Recommended)", "Tidak / Batal"]
          : isCloseQ
            ? ["Yes, close it now (Recommended)", "Cancel — keep it open"]
            : isDeleteQ
              ? ["Yes, delete it", "Cancel — keep it (Recommended)"]
              : ["Yes, proceed (Recommended)", "No / Cancel"];
        return [{ question: cleanQ, options, isMultiSelect: false }];
      }
    }
  }

  return null;
}

const RESUME_CONTINUATION_RE =
  /^(?:(?:oke|ok|ya|iya|gas|sip|tolong|coba|silakan|please)\s+)*(?:lanjut(?:kan|in)?|teruskan|continue|resume|proceed|go\s+on|keep\s+going|coba\s+lagi|try\s+again|ulang(?:i)?|selesaikan|finish(?:\s+it)?)(?:\s+(?:tadi|yang\s+tadi|dong|ya|aja|saja|sekarang|now))?[.!?]*$/i;

/**
 * Only injects `<resume_checkpoint>` after an interrupted assistant turn when the user
 * explicitly asks to continue/resume — NEVER when the user gives a brand-new task or changes topic.
 */
export function shouldInjectResumeCheckpoint(
  userMessage: string,
  lastAssistantContent: string
): boolean {
  if (!lastAssistantContent || !/_Partial progress saved\b/i.test(lastAssistantContent)) {
    return false;
  }
  const trimmed = (userMessage || "").trim();
  if (!trimmed || trimmed.length > 80) return false;
  return RESUME_CONTINUATION_RE.test(trimmed);
}

/**
 * Detects passive end-of-turn deferral where the assistant stopped short of completing
 * an explicit user request (e.g. offering "Jika Anda mau, saya bisa mencari artikel aslinya..."
 * or listing unopened domains under "Domain yang perlu dicek — tetapi saya belum membuka artikelnya"
 * when the user already asked for direct links, search, or execution).
 */
export function looksLikePassiveDeferral(assistantText: string, userMessage: string): boolean {
  if (!assistantText || assistantText.trim().length < 24) return false;
  const tail = assistantText.trim().slice(-950);
  const asksToContinueLater =
    /\b(jika anda mau,\s*saya bisa|kalau (?:kamu |anda )?mau,\s*saya bisa|saya bisa (?:membuka|mencari|mengecek)[\s\S]{0,120}\bjika anda mau|mau saya (?:cari(?:kan)?|buka|lanjut(?:kan)?|eksekusi)|apakah rencana ini sesuai\?|balas ['"`]?lanjut['"`]?|if you(?:'d| would) like,?\s*i can (?:look up|find|fetch|search|proceed|continue)|i can (?:check|open|search)[\s\S]{0,120}\bif you(?:'d| would) like|shall i proceed)\b/i.test(
      tail
    );
  const listsUnopenedSources =
    /\b(belum (?:saya |sempat (?:saya )?)?(?:membuka|buka|mengecek|cek|memeriksa|periksa|verifikasi|mengakses|akses)\s+(?:artikel(?:nya)?|halaman(?:nya)?|situs(?:nya)?|domain(?:nya)?|tautan(?:nya)?|link(?:nya)?|sumber(?:nya)?)|(?:domain|situs|sumber|artikel|tautan|link)\s+yang\s+(?:perlu|harus|belum)\s+(?:dicek|dibuka|diperiksa|ditelusuri)|(?:haven't|have not|didn't|did not|not yet)\s+(?:opened|checked|visited|fetched|scraped|read|verified)\s+(?:the\s+|these\s+|those\s+)?(?:articles?|pages?|sites?|domains?|links?|sources?)|(?:domains?|sites?|sources?|articles?|links?)\s+(?:to check|to verify|to open|worth checking|that need checking))\b/i.test(
      tail
    );
  if (!asksToContinueLater && !listsUnopenedSources) return false;

  // Trigger only when the user already explicitly asked for links, search, or direct action
  return /\b(link|url|sumber|source|sources|tautan|deep research|riset|research|cari|search|find|look up|cek|check|verify|telusuri|investigate|scraping|scrape|artikel|article|articles|berita|news|siapa|who is|install|instal|fix|perbaiki|benerin|tutup|close|buka|open|buat|create|jalankan|run|fetch|read)\b/i.test(
    userMessage
  );
}

/**
 * Detects when an LLM emits a narration-only announcement ("Saya akan langsung membuatnya...",
 * "I'll build it now...") and stops with 0 tool calls instead of actually calling
 * `write_file`/`edit_file`/`run_command` to fulfill an explicit build/edit/action request.
 */
export function looksLikeUnfulfilledActionAnnouncement(
  assistantText: string,
  userMessage: string
): boolean {
  const trimmed = (assistantText || "").trim();
  if (trimmed.length < 18 || trimmed.length > 1400) return false;
  // If the assistant already pasted actual code blocks, do not mistake it for an empty announcement
  if (trimmed.includes("```")) return false;

  const userAskedForAction =
    /\b(buat(?:kan)?|bikin(?:kan)?|create|build|make|write|tulis(?:kan)?|edit|ubah|fix|perbaiki|benerin|tambah(?:kan)?|implement(?:asi)?|install|instal|setup|refactor|redesign|poles|polish|konversi|convert|jalankan|run)\b/i.test(
      userMessage
    );
  if (!userAskedForAction) return false;

  return /\b(saya akan (?:langsung |segera )?(?:membuat|buat|membangun|bangun|menulis|tulis|mengedit|edit|memperbaiki|perbaiki|menjalankan|jalankan|memulai|mulai|mengerjakan|menyiapkan)|akan saya (?:langsung )?(?:buat|kerjakan|tulis|bangun|perbaiki)|mari kita (?:buat|bangun|mulai|tulis)|konsep yang saya pilih|i(?:'ll| will) (?:go ahead and |now |immediately |directly )?(?:create|build|make|write|edit|fix|update|implement|run|start|set up|generate)|let me (?:create|build|make|write|edit|fix|start|set up|generate)|i(?:'m| am) going to (?:create|build|make|write|implement))\b/i.test(
    trimmed
  );
}

const META_SELF_TALK_LINE_RE =
  /^(?:oops|aha\s*[—–-]\s*wait|wait\s*:|whoops|let'?s\s+send\s+cleanly|let\s+me\s+(?:fix|remove|strip)\s+that\s+(?:stray|extra)|remove\s+that\s+(?:stray|extra))\b[^\n]{0,180}$/i;

/**
 * Strips stray short meta self-correction scratchpad lines emitted by reasoning models
 * right before fixing a `<tool_call>` tag (e.g. "Oops, remove that extra ``! Let's send cleanly.")
 * so internal formatting hiccups never leak into the user's chat bubble or saved checkpoint.
 */
export function stripMetaSelfTalk(text: string): string {
  if (!text || !text.trim()) return "";
  const withoutInternalXml = text
    .replace(/<context_summary\b[^>]*>[\s\S]*?<\/context_summary>/gi, "")
    .replace(/<\/?context_summary\b[^>]*>/gi, "");
  const lines = withoutInternalXml.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const t = line.trim();
    if (!t) return true;
    return !META_SELF_TALK_LINE_RE.test(t);
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Extracts clean, user-facing interleaved live-update prose emitted right before
 * a tool call (e.g. confirming a user question or announcing a phase transition).
 * Filters out raw markup, JSON/code blocks, safety-classifier noise, and meta self-talk.
 */
export function extractCleanLiveUpdateText(raw: string): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = stripMetaSelfTalk(raw)
    .replace(/<tool_call[\s\S]*$/i, "")
    .replace(/<function\s*=[\s\S]*$/i, "")
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .trim();
  if (cleaned.length < 12) return null;
  if (/^\s*Safety:\s*(?:Safe|Unsafe)\b/i.test(cleaned)) return null;
  if (/^\s*[{[]\s*"/.test(cleaned)) return null;
  if (cleaned.includes("```")) return null;
  if (cleaned.length <= 650) return cleaned;
  const sliced = cleaned.slice(0, 650);
  const lastPeriod = Math.max(sliced.lastIndexOf(". "), sliced.lastIndexOf("!\n"), sliced.lastIndexOf("?\n"));
  if (lastPeriod >= 280) {
    return sliced.slice(0, lastPeriod + 1).trim();
  }
  return `${sliced.trimEnd()}…`;
}
