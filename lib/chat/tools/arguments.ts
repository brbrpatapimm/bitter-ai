export function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return values.some((candidate) => candidate === value);
}

export function readTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

export function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function readAliasedValue<T extends object, K extends keyof T>(input: T, keys: readonly K[]): NonNullable<T[K]> | undefined {
  for (const key of keys) {
    const value = input[key];
    if (value !== undefined && value !== null) return value;
  }
}

const LEAKED_TOOL_XML_TAG_RE = /<\/?\s*(?:path|file_?path|target_?file|filename|file|start_line|end_line|content|target|replacement|parameter|function|invoke|tool_call)\b[^>]*>/i;

/**
 * Strips trailing malformed XML tool-call fragments leaked into file path arguments
 * (e.g. `Foo.java</path><start_line>290</start_line><end_line>340</end_line>`).
 */
export function sanitizeToolFilePath(raw: unknown): string {
  const str = String(raw ?? "").trim();
  if (!str) return "";
  const match = LEAKED_TOOL_XML_TAG_RE.exec(str);
  const cut = match ? str.slice(0, match.index) : str;
  return cut.replace(/^["'`]+|["'`]+$/g, "").trim();
}
