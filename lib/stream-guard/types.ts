export interface ParsedToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface NormalizedPlanStep {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface DetectedUserQuestion {
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

// Matches DeepSeek DSML delimiters with fullwidth `｜` or ASCII `|`, 1-2 bars, optional spacing
export const DSML_PREFIX = "<\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}";
export const DSML_CLOSE_PREFIX = "<\\/\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}";

export const ACP_NATIVE_TOOL_REJECTED_MARKER =
  "<bitter_acp_native_tool_rejected></bitter_acp_native_tool_rejected>";

export const HIDDEN_BLOCK_PAIRS: Array<{ open: RegExp; close: RegExp }> = [
  { open: /<bitter_acp_native_tool_rejected\b[^>]*>/i, close: /<\/bitter_acp_native_tool_rejected>/i },
  { open: /<context_summary\b[^>]*>/i, close: /<\/context_summary>/i },
  { open: /<additional_metadata\b[^>]*>/i, close: /<\/additional_metadata>/i },
  { open: /<system_message\b[^>]*>/i, close: /<\/system_message>/i },
  { open: /<ephemeral_message\b[^>]*>/i, close: /<\/ephemeral_message>/i },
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

export const STRAY_CONTROL_TAG_RE = new RegExp(
  `<\\/?\\s*(?:(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}(?:function_calls|calls|invoke|parameter)|(?:bitter_acp_native_tool_rejected|context_summary|additional_metadata|system_message|ephemeral_message|user_request|think|thought|reasoning|tool_call|function_call|function|parameter|invoke))\\b[^>]*>`,
  "gi"
);

export const PARTIAL_OPEN_PREFIXES = [
  "<bitter_acp",
  "</bitter_acp",
  "<context_summary",
  "</context_summary",
  "<additional_metadata",
  "</additional_metadata",
  "<system_message",
  "</system_message",
  "<ephemeral_message",
  "</ephemeral_message",
  "<user_request",
  "</user_request",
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
