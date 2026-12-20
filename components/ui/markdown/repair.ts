export type Fence = { indent: string; char: string; size: number };

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

export const toSource = (value: unknown): string =>
  value == null || value === false
    ? ""
    : normalize(Array.isArray(value) ? value.map(toSource).join("") : String(value));

const FENCE_LINE = /^(\s*)(`{3,}|~{3,})(.*)$/;

export function openingFence(line: string): Fence | null {
  const match = FENCE_LINE.exec(line);
  if (!match) return null;
  const [, indent, marker, info] = match;
  if (marker[0] === "`" && info.includes("`")) return null;
  return { indent, char: marker[0], size: marker.length };
}

export function closesFence(line: string, fence: Fence) {
  const trimmed = line.trim();
  let run = 0;
  while (trimmed[run] === fence.char) run++;
  return run >= fence.size && run === trimmed.length;
}

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isPunct = (char: string | undefined) => char !== undefined && /[\p{P}\p{S}]/u.test(char);
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

function isEscaped(text: string, index: number) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

function inCodeSpan(line: string, index: number) {
  let open = 0;
  for (let i = 0; i < index; ) {
    if (!open && line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] === "`") {
      let j = i;
      while (line[j] === "`") j++;
      if (!open) open = j - i;
      else if (j - i === open) open = 0;
      i = j;
      continue;
    }
    i++;
  }
  return open > 0;
}

const PARTIAL_LINE =
  /^\s*(?:(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]?\]?)?|[-*+=_]{1,2}|#{1,6}|>(?:\s*>)*|`{1,2}|~{1,2}|\|)\s*$/;

function dropPartialLine(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  return PARTIAL_LINE.test(text.slice(start)) ? text.slice(0, start) : text;
}

const TABLE_ROW = /^\s{0,3}\|/;
const SEPARATOR_START = /^\s{0,3}\|[\s|:-]*$/;
const SEPARATOR_CELL = /^\s*:?-+:?\s*$/;

export function tableCells(row: string) {
  let body = row.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      cell += "\\|";
      i++;
    } else if (body[i] === "|") {
      cells.push(cell);
      cell = "";
    } else cell += body[i];
  }
  cells.push(cell);
  return cells;
}

function holdTableHeader(text: string) {
  const lines = text.split("\n");
  let end = lines.length;
  if (end > 1 && !lines[end - 1].trim()) end--;
  const last = lines[end - 1];
  if (last === undefined || !TABLE_ROW.test(last)) return text;
  const previous = lines[end - 2];
  if (previous === undefined || !TABLE_ROW.test(previous)) return lines.slice(0, end - 1).join("\n");
  const before = lines[end - 3];
  if (before !== undefined && TABLE_ROW.test(before)) return text;
  if (!SEPARATOR_START.test(last)) return text;
  const cells = tableCells(last);
  const complete =
    cells.length >= tableCells(previous).length && cells.every((cell) => SEPARATOR_CELL.test(cell));
  return complete ? text : lines.slice(0, end - 2).join("\n");
}

function repairLink(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start);
  const partial = /(!?)\[([^[\]\n]*)\]\([^)\n]*$/.exec(line);
  if (partial && !inCodeSpan(line, partial.index)) {
    return text.slice(0, start + partial.index) + (partial[1] ? "" : partial[2]);
  }
  const open = /(!?)\[([^[\]\n]*)$/.exec(line);
  if (open && !inCodeSpan(line, open.index) && !isEscaped(line, open.index)) {
    return text.slice(0, start + open.index) + (open[1] ? "" : `\\[${open[2]}`);
  }
  return text;
}

const BLOCK_START = /^(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|\|)/;

function inlineScope(text: string) {
  let end = text.endsWith("\n") ? text.length - 1 : text.length;
  for (;;) {
    const start = text.lastIndexOf("\n", end - 1) + 1;
    const content = text.slice(start, end).replace(/^(?:\s*>)*\s*/, "");
    if (!content) return end;
    if (start === 0 || BLOCK_START.test(content)) return start;
    end = start - 1;
  }
}

type Opener = { marker: string; index: number };

function computeDelimiterFlags(char: string, before: string | undefined, after: string | undefined) {
  const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
  const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
  const canOpen =
    char === "_"
      ? left && (!right || isPunct(before))
      : left && !(right && isWord(before) && isWord(after));
  const canClose = char === "_" ? right && (!left || isPunct(after)) : right;
  return { canOpen, canClose };
}

function tryCloseOpener(openers: Opener[], char: string, size: number): boolean {
  let at = openers.length - 1;
  while (at >= 0 && openers[at].marker[0] !== char) at--;
  if (at < 0) return false;
  const opener = openers[at];
  openers.length = at;
  const rem = opener.marker.length - Math.min(opener.marker.length, size);
  if (rem > 0) openers.push({ marker: char.repeat(rem), index: opener.index });
  return true;
}

function evaluateDelimiterRun(text: string, i: number, j: number, openers: Opener[]): void {
  const char = text[i];
  const size = j - i;
  if (char === "~" && size !== 2) return;
  const { canOpen, canClose } = computeDelimiterFlags(char, text[i - 1], text[j]);
  const closed = canClose && tryCloseOpener(openers, char, size);
  if (!closed && canOpen) openers.push({ marker: text.slice(i, j), index: i });
}

function scanInline(text: string) {
  const openers: Opener[] = [];
  let code: { size: number } | null = null;
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "`") {
      let j = i;
      while (text[j] === "`") j++;
      if (!code) code = { size: j - i };
      else if (code.size === j - i) code = null;
      i = j;
      continue;
    }
    if (code) {
      i++;
      continue;
    }
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char !== "*" && char !== "_" && char !== "~") {
      i++;
      continue;
    }
    let j = i;
    while (text[j] === char) j++;
    evaluateDelimiterRun(text, i, j, openers);
    i = j;
  }
  return { openers, code };
}

function closeInline(text: string) {
  let out = text;
  const start = inlineScope(out);
  const trailing = /(\*+|_+|~+|`+)$/.exec(out);
  if (trailing && trailing.index >= start && !isEscaped(out, trailing.index)) {
    const { code } = scanInline(out.slice(start, trailing.index));
    const closesCode = trailing[1][0] === "`" && trailing[1].length === code?.size;
    if (!code || closesCode) out = out.slice(0, trailing.index);
  }
  const { openers, code } = scanInline(out.slice(start));
  let closers = code ? "`".repeat(code.size) : "";
  for (let i = openers.length - 1; i >= 0; i--) closers += openers[i].marker;
  return closers ? out.replace(/\s+$/, "") + closers : out;
}

function repairTail(text: string) {
  let out = dropPartialLine(text);
  out = holdTableHeader(out);
  if (out.endsWith("\\") && !isEscaped(out, out.length - 1)) out = out.slice(0, -1);
  out = repairLink(out);
  return closeInline(out);
}

export function completeMarkdown(text: string): string {
  const source = toSource(text);
  const lines = source.split("\n");
  let fence: Fence | null = null;
  let fenceLine = -1;
  let tailStart = 0;
  for (let i = 0; i < lines.length; i++) {
    if (fence) {
      if (closesFence(lines[i], fence)) {
        fence = null;
        tailStart = i + 1;
      }
      continue;
    }
    fence = openingFence(lines[i]);
    if (fence) fenceLine = i;
  }
  if (fence) {
    if (fenceLine === lines.length - 1) return completeMarkdown(lines.slice(0, fenceLine).join("\n"));
    return `${source}${source.endsWith("\n") ? "" : "\n"}${fence.indent}${fence.char.repeat(fence.size)}`;
  }
  if (tailStart >= lines.length) return source;
  const tail = repairTail(lines.slice(tailStart).join("\n"));
  return tailStart ? `${lines.slice(0, tailStart).join("\n")}\n${tail}` : tail;
}

const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
export const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

function continues(previous: string, next: string) {
  if (/^\s/.test(next)) return true;
  return LIST_ITEM.test(next) && previous.split("\n").some((line) => LIST_ITEM.test(line));
}

export function splitMarkdownBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: Fence | null = null;
  const flush = () => {
    if (!current.length) return;
    const block = current.join("\n");
    current = [];
    const previous = blocks[blocks.length - 1];
    if (previous !== undefined && continues(previous, block)) blocks[blocks.length - 1] = `${previous}\n\n${block}`;
    else blocks.push(block);
  };
  for (const line of toSource(text).split("\n")) {
    if (fence) {
      current.push(line);
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    fence = openingFence(line);
    current.push(line);
  }
  flush();
  return blocks;
}
