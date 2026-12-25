import type { ParsedToolCall } from "./types";
import { parseLenientJson } from "./xml-parser";

function pickFirstString(rec: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) return String(rec[k]);
  }
  return "";
}

function toPositiveInt(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
  if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) {
    const n = Number(v.trim());
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  return undefined;
}

const TARGET_KEYS = [
  "target", "Target", "oldString", "old_string", "old_str", "old_text", "search", "find", "TargetContent",
];
const REPL_KEYS = [
  "replacement", "Replacement", "newString", "new_string", "new_str", "new_text", "replace", "ReplacementContent",
];
const PATH_KEYS = ["path", "Path", "filePath", "file_path", "filename", "TargetFile"];

function normalizeMultiEdit(call: ParsedToolCall, parsedArgs: Record<string, unknown>): ParsedToolCall[] | null {
  const filePath = pickFirstString(parsedArgs, ["path", "filePath", "file_path", "TargetFile"]);
  const chunks =
    (Array.isArray(parsedArgs.replacements) && parsedArgs.replacements) ||
    (Array.isArray(parsedArgs.edits) && parsedArgs.edits) ||
    (Array.isArray(parsedArgs.ReplacementChunks) && parsedArgs.ReplacementChunks) ||
    [];
  if (chunks.length === 0) return null;

  const out: ParsedToolCall[] = [];
  chunks.forEach((chunk, i) => {
    const rec = (chunk && typeof chunk === "object" ? chunk : {}) as Record<string, unknown>;
    const p = pickFirstString(rec, ["path", "filePath", "file_path"]) || filePath;
    const target = pickFirstString(rec, ["target", "oldString", "old_string", "old_str", "TargetContent"]);
    const replacement = pickFirstString(rec, ["replacement", "newString", "new_string", "new_str", "ReplacementContent"]);
    if (p && target) {
      out.push({
        id: `${call.id}_${i}`,
        name: "edit_file",
        arguments: JSON.stringify({ path: p, target, replacement }),
      });
    }
  });
  return out;
}

function extractRawEditsArray(parsedArgs: Record<string, unknown>): unknown[] {
  if (Array.isArray(parsedArgs.edits)) return parsedArgs.edits;
  if (Array.isArray(parsedArgs.Edits)) return parsedArgs.Edits;
  if (Array.isArray(parsedArgs.replacements)) return parsedArgs.replacements;
  const rawEditsStr =
    typeof parsedArgs.edits === "string"
      ? parsedArgs.edits
      : typeof parsedArgs.Edits === "string"
        ? parsedArgs.Edits
        : null;
  if (rawEditsStr) {
    const res = parseLenientJson(rawEditsStr);
    if (res.ok && Array.isArray(res.value)) return res.value;
  }
  return [];
}

function normalizeEditChunk(chunk: unknown): Record<string, unknown> | null {
  const rec = (chunk && typeof chunk === "object" ? chunk : {}) as Record<string, unknown>;
  const edTarget = pickFirstString(rec, TARGET_KEYS);
  const edRepl = pickFirstString(rec, REPL_KEYS);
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
    ? { target: edTarget, replacement: edRepl, ...(edReplaceAll ? { replace_all: true } : {}) }
    : null;
}

function normalizeSingleEdit(call: ParsedToolCall, parsedArgs: Record<string, unknown>): ParsedToolCall {
  const normalizedEdits = extractRawEditsArray(parsedArgs)
    .map(normalizeEditChunk)
    .filter((x): x is Record<string, unknown> => Boolean(x));

  const topStartAnchor = String(parsedArgs.start_anchor ?? parsedArgs.startAnchor ?? "").trim();
  const topEndAnchor = String(parsedArgs.end_anchor ?? parsedArgs.endAnchor ?? "").trim();
  const topInsertAfter = String(parsedArgs.insert_after ?? parsedArgs.insertAfter ?? "").trim();
  const topRepl = pickFirstString(parsedArgs, REPL_KEYS);

  const normArgs: Record<string, unknown> = {
    path: pickFirstString(parsedArgs, PATH_KEYS),
    ...(normalizedEdits.length > 0
      ? { edits: normalizedEdits }
      : topStartAnchor || topInsertAfter
        ? {
            ...(topStartAnchor ? { start_anchor: topStartAnchor } : {}),
            ...(topEndAnchor ? { end_anchor: topEndAnchor } : {}),
            ...(topInsertAfter ? { insert_after: topInsertAfter } : {}),
            replacement: topRepl,
          }
        : {
            target: pickFirstString(parsedArgs, TARGET_KEYS),
            replacement: topRepl,
            replace_all: Boolean(parsedArgs.replace_all ?? parsedArgs.replaceAll),
          }),
  };
  return { id: call.id, name: "edit_file", arguments: JSON.stringify(normArgs) };
}

function normalizeReadFile(call: ParsedToolCall, parsedArgs: Record<string, unknown>): ParsedToolCall {
  const startLine = toPositiveInt(
    parsedArgs.start_line ?? parsedArgs.startLine ?? parsedArgs.StartLine ?? parsedArgs.from_line ?? parsedArgs.start
  );
  const endLine = toPositiveInt(
    parsedArgs.end_line ?? parsedArgs.endLine ?? parsedArgs.EndLine ?? parsedArgs.to_line ?? parsedArgs.end
  );
  return {
    id: call.id,
    name: "read_file",
    arguments: JSON.stringify({
      path: pickFirstString(parsedArgs, ["path", "Path", "filePath", "file_path", "AbsolutePath"]),
      ...(startLine !== undefined ? { start_line: startLine } : {}),
      ...(endLine !== undefined ? { end_line: endLine } : {}),
    }),
  };
}

function normalizeRunCommand(call: ParsedToolCall, parsedArgs: Record<string, unknown>): ParsedToolCall {
  const timeoutMsRaw = parsedArgs.timeout_ms ?? parsedArgs.timeoutMs;
  const timeoutMs =
    typeof timeoutMsRaw === "number" && Number.isFinite(timeoutMsRaw)
      ? timeoutMsRaw
      : typeof timeoutMsRaw === "string" && /^\s*\d+\s*$/.test(timeoutMsRaw)
        ? Number(timeoutMsRaw.trim())
        : undefined;
  return {
    id: call.id,
    name: "run_command",
    arguments: JSON.stringify({
      command: pickFirstString(parsedArgs, ["command", "CommandLine", "cmd", "script"]),
      ...(parsedArgs.cwd ? { cwd: String(parsedArgs.cwd) } : {}),
      ...(parsedArgs.sandbox ? { sandbox: String(parsedArgs.sandbox) } : {}),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    }),
  };
}

const CONTENT_KEYS = ["content", "Content", "contents", "code", "text", "file_content", "fileContent", "CodeContent", "body"];

function pickFirstOptionalString(rec: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) return String(rec[k]);
  }
  return undefined;
}

const MULTI_EDIT_NAMES = new Set(["multi_replace", "multi_replace_file_content", "multi_edit"]);
const EDIT_NAMES = new Set([
  "replace_string_in_file", "replace_in_file", "replace_file_content", "str_replace",
  "str_replace_editor", "patch_file", "update_file", "modify_file", "edit_file",
]);
const WRITE_NAMES = new Set(["write_file", "write_to_file", "create_file", "save_file"]);
const READ_NAMES = new Set(["read_file", "view_file", "open_file", "get_file"]);
const SEARCH_NAMES = new Set(["grep_search", "ripgrep", "find_in_files", "grep"]);
const CMD_NAMES = new Set(["run_command", "run_in_terminal", "execute_command", "bash", "shell", "powershell"]);

/**
 * Normalizes hallucinated tool names and argument aliases from open-weights models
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

    if (MULTI_EDIT_NAMES.has(lowerName)) {
      const multi = normalizeMultiEdit(call, parsedArgs);
      if (multi) {
        expanded.push(...multi);
        continue;
      }
    }
    if (EDIT_NAMES.has(lowerName)) {
      expanded.push(normalizeSingleEdit(call, parsedArgs));
      continue;
    }
    if (WRITE_NAMES.has(lowerName)) {
      const resolvedPath = pickFirstString(parsedArgs, PATH_KEYS);
      const resolvedContent = pickFirstOptionalString(parsedArgs, CONTENT_KEYS);
      const normalizedWrite: Record<string, unknown> = { path: resolvedPath };
      // Never fabricate content: "" when content was omitted/dropped — let write_file reject it safely.
      if (resolvedContent !== undefined) normalizedWrite.content = resolvedContent;
      expanded.push({
        id: call.id,
        name: "write_file",
        arguments: JSON.stringify(normalizedWrite),
      });
      continue;
    }
    if (READ_NAMES.has(lowerName)) {
      expanded.push(normalizeReadFile(call, parsedArgs));
      continue;
    }
    if (SEARCH_NAMES.has(lowerName)) {
      expanded.push({
        id: call.id,
        name: "search_code",
        arguments: JSON.stringify({
          query: pickFirstString(parsedArgs, ["query", "pattern", "Query"]),
          ...(parsedArgs.path || parsedArgs.SearchPath
            ? { path: String(parsedArgs.path ?? parsedArgs.SearchPath) }
            : {}),
          ...(parsedArgs.extension ? { extension: String(parsedArgs.extension) } : {}),
          ...(parsedArgs.regex !== undefined ? { regex: Boolean(parsedArgs.regex) } : {}),
        }),
      });
      continue;
    }
    if (CMD_NAMES.has(lowerName)) {
      expanded.push(normalizeRunCommand(call, parsedArgs));
      continue;
    }

    expanded.push(call);
  }

  return expanded;
}
