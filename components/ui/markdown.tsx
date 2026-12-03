"use client";

// Wingo UI Pro · https://wingo-ui.com/legal/license

import {
  Children,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type JSX,
  type MouseEvent,
  type ReactNode,
} from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
  type Options,
  type UrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUpRight, Check, ImageIcon } from "lucide-react";
import { CodeBlock } from "@/components/ui/code-block";
import { fadeMaskStyle, useScrollEdges } from "@/hooks/use-scroll-edges";
import { colorVars, toneClasses, type Tone } from "@/lib/tones";
import { useDefaults } from "@/lib/ui-config";
import { cn } from "@/lib/utils";

export type MarkdownSize = "sm" | "md" | "lg";
export type MarkdownVariant = "prose" | "compact";
export type MarkdownCaret = "dot" | "bar" | "block" | "none";
export type MarkdownLinkTarget = "auto" | "_blank" | "_self";
export type MarkdownSlot =
  | "heading"
  | "paragraph"
  | "link"
  | "list"
  | "listItem"
  | "blockquote"
  | "code"
  | "inlineCode"
  | "tableWrapper"
  | "table"
  | "hr"
  | "image"
  | "caret";
export type { Tone as MarkdownTone };

export type MarkdownLabels = {
  // read after the caret while streaming (sr-only)
  streaming: string;
  // alt text for images that have none, and the text of an image link when images are off
  image: string;
  taskDone: string;
  taskOpen: string;
  // names a fenced code block for screen readers
  code: (language: string) => string;
  // read after links that open in a new tab (sr-only)
  newTab: string;
  // the sr-only heading of the footnotes section
  footnotes: string;
  // the back link of a footnote, 1-based
  footnoteBack: (index: number) => string;
};

export const DEFAULT_MARKDOWN_LABELS: MarkdownLabels = {
  streaming: "Generating",
  image: "Image",
  taskDone: "Done",
  taskOpen: "Not done",
  code: (language) => `${language} code`,
  newTab: "(opens in a new tab)",
  footnotes: "Footnotes",
  footnoteBack: (index) => `Back to reference ${index}`,
};

type PluggableList = NonNullable<Options["remarkPlugins"]>;
type RemarkRehypeOptions = NonNullable<Options["remarkRehypeOptions"]>;
// the slice of a hast node the plugins and parts read (typed locally, so the file needs no hast import)
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

export type MarkdownProps = Omit<
  ComponentProps<"div">,
  "children" | "color"
> & {
  // the markdown source; null, undefined and "" render nothing
  children?: string | number | null;
  // sm 14 / 24px lines (side panels, reasoning), md 15 / 28px (chat, notes), lg 16 / 28px (documents)
  size?: MarkdownSize;
  // prose: document rhythm with large headings; compact: chat rhythm, headings never larger than an answer deserves
  variant?: MarkdownVariant;
  // repairs half-typed syntax, re-parses only the last block, fades new blocks in and shows the caret
  streaming?: boolean;
  caret?: MarkdownCaret;
  // links, checked task boxes and the blockquote rail
  tone?: Tone;
  // any css color; replaces the tone
  color?: string;
  // the code blocks' accent (a hex color); empty keeps code-block's own
  codeAccent?: string;
  codeLineNumbers?: boolean;
  // px; longer code scrolls inside its block. 0 lets it grow
  codeMaxHeight?: number;
  // ids on h1 to h4 from slugifyHeading, deduplicated with -2, -3 (for anchors and a table of contents)
  headingIds?: boolean;
  // auto: absolute http(s) links open in a new tab, relative links and #anchors stay
  linkTarget?: MarkdownLinkTarget;
  // false renders images as links with their alt text (untrusted output, no tracking pixels)
  allowImages?: boolean;
  // a single newline becomes a line break, as in chat apps and github comments (signatures, addresses, verse).
  // off: commonmark, where it is a space
  breaks?: boolean;
  // replace any element; wins over the built-in look. keep the object stable (module scope or useMemo)
  components?: Components;
  // appended after remark-gfm, which is always on. keep the arrays stable
  remarkPlugins?: PluggableList;
  rehypePlugins?: PluggableList;
  // runs on every url first; an empty result renders the link text without a link. default: react-markdown's
  // defaultUrlTransform, which drops javascript: and other unsafe protocols
  urlTransform?: UrlTransform;
  // intercepts link clicks (in-app navigation); call event.preventDefault() to stop the browser
  onLinkClick?: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
  labels?: Partial<MarkdownLabels>;
  classNames?: Partial<Record<MarkdownSlot, string>>;
};

// ---------------------------------------------------------------- source helpers

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

// arrays (JSX children such as {"Total: "}{sum}) join without the commas String() would put between them
const toSource = (value: unknown): string =>
  value == null || value === false
    ? ""
    : normalize(
        Array.isArray(value) ? value.map(toSource).join("") : String(value),
      );

type Fence = { indent: string; char: string; size: number };

// ``` or ~~~ at any indentation, so fences inside list items count too
const FENCE_LINE = /^(\s*)(`{3,}|~{3,})(.*)$/;

function openingFence(line: string): Fence | null {
  const match = FENCE_LINE.exec(line);
  if (!match) return null;
  const [, indent, marker, info] = match;
  // backticks in a backtick fence's info string make it inline code, not a fence
  if (marker[0] === "`" && info.includes("`")) return null;
  return { indent, char: marker[0], size: marker.length };
}

function closesFence(line: string, fence: Fence) {
  const trimmed = line.trim();
  let run = 0;
  while (trimmed[run] === fence.char) run++;
  return run >= fence.size && run === trimmed.length;
}

const isSpace = (char: string | undefined) =>
  char === undefined || /\s/.test(char);
const isPunct = (char: string | undefined) =>
  char !== undefined && /[\p{P}\p{S}]/u.test(char);
const isWord = (char: string | undefined) =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char);

// an odd number of backslashes right before index escapes the character there
function isEscaped(text: string, index: number) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

// whether index sits inside a code span opened earlier on the line
function inCodeSpan(line: string, index: number) {
  let open = 0;
  for (let i = 0; i < index;) {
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

// a line start still being typed: a list or task marker, a heading's #, a quote's >, the start of a fence, a rule or a
// setext underline, a table pipe. rendered now it would flash as an empty item, a heading or a rule
const PARTIAL_LINE =
  /^\s*(?:(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]?\]?)?|[-*+=_]{1,2}|#{1,6}|>(?:\s*>)*|`{1,2}|~{1,2}|\|)\s*$/;

function dropPartialLine(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  return PARTIAL_LINE.test(text.slice(start)) ? text.slice(0, start) : text;
}

const TABLE_ROW = /^\s{0,3}\|/;
const SEPARATOR_START = /^\s{0,3}\|[\s|:-]*$/;
const SEPARATOR_CELL = /^\s*:?-+:?\s*$/;

function tableCells(row: string) {
  let body = row.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  // split on pipes that are not escaped (no lookbehind, for older safari)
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

// a table shows once its separator row has a cell per column; until then the header would flash as a paragraph
function holdTableHeader(text: string) {
  const lines = text.split("\n");
  let end = lines.length;
  if (end > 1 && !lines[end - 1].trim()) end--;
  const last = lines[end - 1];
  if (last === undefined || !TABLE_ROW.test(last)) return text;
  const previous = lines[end - 2];
  if (previous === undefined || !TABLE_ROW.test(previous))
    return lines.slice(0, end - 1).join("\n");
  const before = lines[end - 3];
  if (before !== undefined && TABLE_ROW.test(before)) return text;
  if (!SEPARATOR_START.test(last)) return text;
  const cells = tableCells(last);
  const complete =
    cells.length >= tableCells(previous).length &&
    cells.every((cell) => SEPARATOR_CELL.test(cell));
  return complete ? text : lines.slice(0, end - 2).join("\n");
}

// [text](htt shows "text"; a lone [text stays text; a half-typed image shows nothing
function repairLink(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start);
  const partial = /(!?)\[([^[\]\n]*)\]\([^)\n]*$/.exec(line);
  if (partial && !inCodeSpan(line, partial.index)) {
    return (
      text.slice(0, start + partial.index) + (partial[1] ? "" : partial[2])
    );
  }
  const open = /(!?)\[([^[\]\n]*)$/.exec(line);
  if (open && !inCodeSpan(line, open.index) && !isEscaped(line, open.index)) {
    return text.slice(0, start + open.index) + (open[1] ? "" : `\\[${open[2]}`);
  }
  return text;
}

const BLOCK_START = /^(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|\|)/;

// where the inline run the text ends in begins: the last paragraph, list item, heading or table row. emphasis never
// crosses those, so only this part is scanned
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

// commonmark's delimiter rules, reduced to what a repair needs: the emphasis runs still open at the end, and a code
// span still open. single tildes are text (remark-gfm runs with singleTilde off)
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
    const size = j - i;
    const before = text[i - 1];
    const after = text[j];
    const left =
      !isSpace(after) &&
      (!isPunct(after) || isSpace(before) || isPunct(before));
    const right =
      !isSpace(before) &&
      (!isPunct(before) || isSpace(after) || isPunct(after));
    // an underscore inside a word (snake_case) neither opens nor closes; an asterisk between two letters or digits
    // (2*3) is never guessed to open one
    const canOpen =
      char === "_"
        ? left && (!right || isPunct(before))
        : left && !(right && isWord(before) && isWord(after));
    const canClose = char === "_" ? right && (!left || isPunct(after)) : right;
    if (char === "~" && size !== 2) {
      i = j;
      continue;
    }
    let closed = false;
    if (canClose) {
      let at = openers.length - 1;
      while (at >= 0 && openers[at].marker[0] !== char) at--;
      if (at >= 0) {
        const opener = openers[at];
        // anything opened inside it and never closed stays literal
        openers.length = at;
        const left =
          opener.marker.length - Math.min(opener.marker.length, size);
        if (left > 0)
          openers.push({ marker: char.repeat(left), index: opener.index });
        closed = true;
      }
    }
    if (!closed && canOpen)
      openers.push({ marker: text.slice(i, j), index: i });
    i = j;
  }
  return { openers, code };
}

function closeInline(text: string) {
  let out = text;
  const start = inlineScope(out);
  // a marker at the very end has nothing to wrap yet ("Suma **" -> "Suma "), unless it is text inside a code span
  const trailing = /(\*+|_+|~+|`+)$/.exec(out);
  if (trailing && trailing.index >= start && !isEscaped(out, trailing.index)) {
    const { code } = scanInline(out.slice(start, trailing.index));
    const closesCode =
      trailing[1][0] === "`" && trailing[1].length === code?.size;
    if (!code || closesCode) out = out.slice(0, trailing.index);
  }
  const { openers, code } = scanInline(out.slice(start));
  // innermost first; an open code span is always the last thing opened
  let closers = code ? "`".repeat(code.size) : "";
  for (let i = openers.length - 1; i >= 0; i--) closers += openers[i].marker;
  // a closer has to touch the text it closes, or it would not count as one
  return closers ? out.replace(/\s+$/, "") + closers : out;
}

function repairTail(text: string) {
  let out = dropPartialLine(text);
  out = holdTableHeader(out);
  // a lone backslash would escape whatever arrives next
  if (out.endsWith("\\") && !isEscaped(out, out.length - 1))
    out = out.slice(0, -1);
  out = repairLink(out);
  return closeInline(out);
}

// the streaming repair: closes an open code fence, unmatched ** __ ~~ ` * _, drops a half-typed link target and holds a
// table back until its separator row arrives, so a streaming answer never flips between raw and formatted text.
// never touches anything inside code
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
    // the info string is still arriving: the block appears once its language is complete
    if (fenceLine === lines.length - 1)
      return completeMarkdown(lines.slice(0, fenceLine).join("\n"));
    return `${source}${source.endsWith("\n") ? "" : "\n"}${fence.indent}${fence.char.repeat(fence.size)}`;
  }
  if (tailStart >= lines.length) return source;
  const tail = repairTail(lines.slice(tailStart).join("\n"));
  return tailStart ? `${lines.slice(0, tailStart).join("\n")}\n${tail}` : tail;
}

const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

// a link reference or footnote definition ([id]: url, [^1]: note): it resolves across blocks only in a one-pass render
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

// a chunk after a blank line that still belongs to the block above: an indented continuation (a list item's next
// paragraph or code) or the next item of a loose list
function continues(previous: string, next: string) {
  if (/^\s/.test(next)) return true;
  return (
    LIST_ITEM.test(next) &&
    previous.split("\n").some((line) => LIST_ITEM.test(line))
  );
}

// top-level blocks: blank-line separated, code fences and loose lists kept whole
export function splitMarkdownBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: Fence | null = null;
  const flush = () => {
    if (!current.length) return;
    const block = current.join("\n");
    current = [];
    const previous = blocks[blocks.length - 1];
    if (previous !== undefined && continues(previous, block))
      blocks[blocks.length - 1] = `${previous}\n\n${block}`;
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

// private-use marker for code spans while the inline syntax around them is stripped
const HOLD = "";

function inlineText(text: string) {
  const codes: string[] = [];
  let out = text.replace(
    /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g,
    (_, _ticks: string, code: string) => {
      codes.push(code.trim());
      return `${HOLD}${codes.length - 1}${HOLD}`;
    },
  );
  out = out
    .replace(/\\$/, "")
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]^][^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/(^|[^\w*\\])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1$2")
    .replace(
      /(^|[^\p{L}\p{N}_\\])_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}_])/gu,
      "$1$2",
    )
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~<])/g, "$1");
  return out.replace(
    new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"),
    (_, index: string) => codes[Number(index)] ?? "",
  );
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const RULE = /^\s{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|=+)$/;

// plain text for copying and screen reader announcements: syntax stripped, list items on their own lines, table cells
// joined with tabs, code kept as it is
export function markdownToText(text: string): string {
  const out: string[] = [];
  let fence: Fence | null = null;
  for (const line of toSource(text).split("\n")) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      else
        out.push(
          line.startsWith(fence.indent)
            ? line.slice(fence.indent.length)
            : line.trimStart(),
        );
      continue;
    }
    fence = openingFence(line);
    if (fence) continue;
    // link definitions carry no text; footnote definitions keep theirs
    if (/^\s{0,3}\[[^\]^][^\]]*\]:/.test(line)) continue;
    const body = line.replace(/^\s*(?:>\s?)+/, "");
    if (/-/.test(body) && body.includes("|") && TABLE_SEPARATOR.test(body))
      continue;
    if (RULE.test(body)) {
      out.push("");
      continue;
    }
    if (/^\s*\|/.test(body)) {
      out.push(
        tableCells(body)
          .map((cell) => inlineText(cell.trim().replace(/\\\|/g, "|")))
          .join("\t"),
      );
      continue;
    }
    out.push(
      inlineText(
        body
          .replace(/^(\s*)#{1,6}\s+/, "$1")
          .replace(/\s+#+\s*$/, "")
          .replace(/^(\s*)[-*+]\s+\[[ xX]\]\s+/, "$1• ")
          .replace(/^(\s*)(\d{1,9}[.)])\s+\[[ xX]\]\s+/, "$1$2 ")
          .replace(/^(\s*)[-*+]\s+/, "$1• ")
          .replace(/^\s{0,3}\[\^([^\]]+)\]:\s*/, "[$1] "),
      ),
    );
  }
  return out
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// letters that do not decompose under NFD but read the same without the mark
const FOLD: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

// "What's new in 4.2" -> "whats-new-in-4-2", "Café" -> "cafe"; letters of every script are kept, marks and punctuation are not
export function slugifyHeading(text: string): string {
  let folded = "";
  for (const char of String(text ?? "").toLowerCase())
    folded += FOLD[char] ?? char;
  return (
    folded
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

function uniqueSlug(base: string, used: Set<string>) {
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

const ATX_HEADING = /^ {0,3}#{1,4}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

// the h1 to h4 texts of a block, outside code; mirrors the ids rehypeHeadingIds gives them
function headingTexts(block: string) {
  const texts: string[] = [];
  let fence: Fence | null = null;
  for (const line of block.split("\n")) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    fence = openingFence(line);
    const match = fence ? null : ATX_HEADING.exec(line);
    if (match) texts.push(inlineText(match[1]));
  }
  return texts;
}

// ---------------------------------------------------------------- remark plugin

// the slice of an mdast node the breaks plugin reads
type MdastNode = { type: string; value?: string; children?: MdastNode[] };

// soft line breaks become <br> (what remark-breaks does, without the package). code keeps its newlines: it is not text
function remarkBreaks() {
  return (tree: MdastNode) => {
    const visit = (node: MdastNode) => {
      const children = node.children;
      if (!children) return;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type !== "text") {
          visit(child);
          continue;
        }
        if (!child.value?.includes("\n")) continue;
        const parts: MdastNode[] = [];
        child.value.split("\n").forEach((line, index) => {
          if (index) parts.push({ type: "break" });
          if (line) parts.push({ type: "text", value: line });
        });
        children.splice(i, 1, ...parts);
        i += parts.length - 1;
      }
    };
    visit(tree);
  };
}

// ---------------------------------------------------------------- hast plugins

const isBlank = (node: HastNode) =>
  (node.type === "text" && !(node.value ?? "").trim()) ||
  node.type === "comment";

function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

// ids on h1 to h4, deduplicated against the ids of the blocks above (taken, one per line). ids already set stay
function rehypeHeadingIds(options?: { taken?: string }) {
  return (tree: HastNode) => {
    const used = new Set((options?.taken ?? "").split("\n").filter(Boolean));
    const visit = (node: HastNode) => {
      for (const child of node.children ?? []) {
        if (child.type !== "element") continue;
        if (/^h[1-4]$/.test(child.tagName ?? "")) {
          const properties = (child.properties ??= {});
          if (typeof properties.id === "string" && properties.id)
            used.add(properties.id);
          else
            properties.id = uniqueSlug(slugifyHeading(hastText(child)), used);
        } else visit(child);
      }
    };
    visit(tree);
  };
}

// remark-rehype names the footnotes heading "footnote-label" in every document; the instance prefix keeps two answers
// with footnotes on one page from sharing the id their references point at
function rehypeFootnoteLabel(options?: { prefix?: string }) {
  return (tree: HastNode) => {
    const id = `${options?.prefix ?? ""}footnote-label`;
    const visit = (node: HastNode) => {
      for (const child of node.children ?? []) {
        if (child.type !== "element") continue;
        const properties = child.properties;
        if (properties?.id === "footnote-label") properties.id = id;
        const described = properties?.ariaDescribedBy;
        if (properties && Array.isArray(described)) {
          properties.ariaDescribedBy = described.map((value) =>
            value === "footnote-label" ? id : value,
          );
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

const INLINE_HOSTS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
]);
const INLINE_TAGS = new Set([
  "a",
  "strong",
  "em",
  "del",
  "code",
  "span",
  "img",
  "sup",
  "sub",
  "br",
  "input",
]);

// the element the caret ends: the last paragraph, heading, list item or table cell. after a code block, a rule or
// anything else without inline text it gets a paragraph of its own
function caretHost(container: HastNode): HastNode {
  const last = [...(container.children ?? [])]
    .reverse()
    .find((child) => !isBlank(child));
  const own = () => {
    const paragraph: HastNode = {
      type: "element",
      tagName: "p",
      properties: {},
      children: [],
    };
    (container.children ??= []).push(paragraph);
    return paragraph;
  };
  if (!last) return container.type === "root" ? own() : container;
  if (last.type === "text") return container;
  const tag = last.tagName ?? "";
  if (INLINE_HOSTS.has(tag)) return last;
  if (INLINE_TAGS.has(tag))
    return container.type === "root" ? own() : container;
  if (tag === "ul" || tag === "ol" || tag === "li" || tag === "blockquote")
    return caretHost(last);
  // gfm pads a half-typed row with empty cells: the caret follows the last cell that has text, not the row's far end
  if (tag === "tr") {
    const cells = (last.children ?? []).filter(
      (child) => child.type === "element",
    );
    return (
      [...cells].reverse().find((cell) => hastText(cell).trim()) ??
      cells[0] ??
      own()
    );
  }
  if (tag === "table" || tag === "thead" || tag === "tbody")
    return caretHost(last);
  return own();
}

function rehypeCaret() {
  return (tree: HastNode) => {
    const host = caretHost(tree);
    (host.children ??= []).push({
      type: "element",
      tagName: "span",
      properties: { dataMarkdownCaret: true },
      children: [],
    });
  };
}

// ---------------------------------------------------------------- classes

const SIZES: Record<MarkdownSize, string> = {
  sm: "text-sm leading-6",
  md: "text-[15px] leading-7",
  lg: "text-base leading-7",
};

// blocks sit --md-gap apart; margins collapse, so the larger of two neighbors wins (a heading's, a code block's)
const RHYTHM: Record<MarkdownVariant, string> = {
  prose: "[--md-gap:1em]",
  compact: "[--md-gap:0.75em]",
};

// the root's children are block wrappers (display: contents), so the first and last blocks are found through them
const ROOT =
  "min-w-0 text-foreground [overflow-wrap:anywhere] [&>[data-slot=markdown-block]:first-child>:first-child]:mt-0 [&>[data-slot=markdown-block]:last-child>:last-child]:mb-0";

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

const HEADING =
  "mt-[1.4em] mb-0 scroll-mt-[calc(var(--topbar-offset,0px)+16px)] font-semibold tracking-tight text-foreground";

const HEADING_SIZES: Record<MarkdownVariant, Record<HeadingLevel, string>> = {
  prose: {
    1: "text-[1.6em] leading-tight",
    2: "text-[1.3em] leading-snug",
    3: "text-[1.1em] leading-snug",
    4: "text-[1em]",
    5: "text-[1em]",
    6: "text-[1em]",
  },
  compact: {
    1: "text-[1.2em] leading-snug",
    2: "text-[1.1em] leading-snug",
    3: "text-[1em]",
    4: "text-[1em]",
    5: "text-[1em]",
    6: "text-[1em]",
  },
};

// always underlined: color alone does not mark a link in running text, and touch has no hover to reveal it. inside a
// heading or bold text it keeps their weight
const LINK =
  "rounded-sm font-medium [:is(h1,h2,h3,h4,h5,h6,strong,th)_&]:[font-weight:inherit] text-(--tone-soft-foreground) underline decoration-(--tone-border) decoration-1 underline-offset-[3px] outline-hidden touch-manipulation [-webkit-tap-highlight-color:transparent] transition-[color,text-decoration-color,opacity] duration-fast ease-smooth hover:decoration-current active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

// nested lists sit tight under their item; nested bullets turn to circles, then squares
const LIST =
  "my-(--md-gap) ps-[1.4em] marker:text-muted-foreground [li_&]:mt-[0.35em] [li_&]:mb-0";

// a loose list (items holding paragraphs) keeps the paragraph rhythm between its items
const LIST_ITEM_CLASS =
  "mt-[0.35em] first:mt-0 has-[>p]:mt-(--md-gap) has-[>p]:first:mt-0 [&>:first-child]:mt-0 [&>:last-child]:mb-0";

const TASK_DONE = "text-muted-foreground line-through decoration-foreground/30";

const BLOCKQUOTE =
  "my-(--md-gap) border-s-2 border-(--tone-border) ps-4 text-muted-foreground [&>:first-child]:mt-0 [&>:last-child]:mb-0";

const INLINE_CODE =
  "rounded-md bg-foreground/7 px-1.5 py-0.5 font-mono text-[0.86em] box-decoration-clone";

// the frame carries the border and the focus ring; the scroller inside it carries the edge fade, so the fade never
// eats the border or the ring
const TABLE_FRAME =
  "my-(--md-gap) overflow-hidden rounded-2xl border border-foreground/10 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-2 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-offset-2 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-solid has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-ring";

const TH =
  "h-10 bg-foreground/5 px-3 text-start text-xs font-medium whitespace-nowrap text-muted-foreground";
const TD = "border-t border-foreground/10 px-3 py-2.5 align-top";

type Align = "left" | "right" | "center";
const TH_ALIGN: Partial<Record<Align, string>> = {
  right: "text-end",
  center: "text-center",
};
const TD_ALIGN: Partial<Record<Align, string>> = {
  right: "text-end tabular-nums whitespace-nowrap",
  center: "text-center",
};

const CARETS: Record<Exclude<MarkdownCaret, "none">, string> = {
  dot: "ms-1 inline-block size-2.5 translate-y-[-1px] rounded-full bg-foreground align-middle",
  bar: "ms-0.5 inline-block h-[1.1em] w-0.5 translate-y-[0.15em] rounded-full bg-foreground",
  block:
    "ms-0.5 inline-block h-[1.1em] w-[0.55em] translate-y-[0.15em] rounded-sm bg-foreground/80",
};

// forced colors (windows high contrast) replace backgrounds, which would erase the caret: paint it with the text color
const CARET_FORCED =
  "forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none";

// keyframes ship with the component (consumers only get the tokens). opacity only; reduced motion keeps things still
const KEYFRAMES = `@keyframes ui-markdown-in{from{opacity:0}to{opacity:1}}
@keyframes ui-markdown-caret{0%,100%{opacity:1}50%{opacity:.25}}
@media (prefers-reduced-motion:no-preference){.ui-markdown-enter>*{animation:ui-markdown-in .18s cubic-bezier(.22,1,.36,1) both}.ui-markdown-caret{animation:ui-markdown-caret 1s ease-in-out infinite}}`;

// ---------------------------------------------------------------- settings

type MarkdownSettings = {
  variant: MarkdownVariant;
  caret: MarkdownCaret;
  linkTarget: MarkdownLinkTarget;
  allowImages: boolean;
  codeAccent: string | undefined;
  codeLineNumbers: boolean;
  labels: MarkdownLabels;
  classNames: Partial<Record<MarkdownSlot, string>>;
  // the caller's span, for spans that are not the caret
  span: Components["span"];
  // the caller replaced code: fenced blocks go to it too, as in react-markdown
  customCode: boolean;
  onLinkClick: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
};

const NO_CLASSES: Partial<Record<MarkdownSlot, string>> = {};

const MarkdownContext = createContext<MarkdownSettings>({
  variant: "prose",
  caret: "dot",
  linkTarget: "auto",
  allowImages: true,
  codeAccent: undefined,
  codeLineNumbers: false,
  labels: DEFAULT_MARKDOWN_LABELS,
  classNames: NO_CLASSES,
  span: undefined,
  customCode: false,
  onLinkClick: () => {},
});

// true inside a link, where an image link would nest one <a> in another
const InLinkContext = createContext(false);

function shallowEqual(a: object | undefined, b: object | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a) as (keyof typeof a)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

// keeps the previous object while an inline one has the same entries, so a render per streamed chunk never hands the
// parts a new context
function useShallowStable<T extends object | undefined>(value: T): T {
  const [kept, setKept] = useState(value);
  const same = shallowEqual(kept, value);
  if (!same) setKept(value);
  return same ? kept : value;
}

// ---------------------------------------------------------------- parts

type PartProps<T extends keyof JSX.IntrinsicElements> = ComponentProps<T> &
  ExtraProps;

// the hast node react-markdown passes along must not reach the dom
function withoutNode<P extends ExtraProps>(props: P): Omit<P, "node"> {
  const rest = { ...props };
  delete rest.node;
  return rest;
}

function heading(level: HeadingLevel) {
  const Tag = `h${level}` as const;
  function MarkdownHeading(props: PartProps<"h1">) {
    const { className, ...rest } = withoutNode(props);
    const { variant, classNames } = useContext(MarkdownContext);
    return (
      <Tag
        data-slot="markdown-heading"
        data-level={level}
        dir="auto"
        className={cn(
          HEADING,
          (HEADING_SIZES[variant] ?? HEADING_SIZES.prose)[level],
          className,
          classNames.heading,
        )}
        {...rest}
      />
    );
  }
  return MarkdownHeading;
}

const H1 = heading(1);
const H2 = heading(2);
const H3 = heading(3);
const H4 = heading(4);
const H5 = heading(5);
const H6 = heading(6);

// a paragraph holding nothing but an image (or a linked image) is a figure: block image, figure spacing
function soleChild(node: HastNode | undefined) {
  const content = (node?.children ?? []).filter((child) => !isBlank(child));
  return content.length === 1 && content[0].type === "element"
    ? content[0]
    : undefined;
}

function isFigure(node: HastNode | undefined) {
  const only = soleChild(node);
  if (only?.tagName === "img") return true;
  return only?.tagName === "a" && soleChild(only)?.tagName === "img";
}

function MarkdownParagraph(props: PartProps<"p">) {
  const { node, className, ...rest } = props;
  const { allowImages, classNames } = useContext(MarkdownContext);
  const figure = allowImages && isFigure(node);
  return (
    <p
      data-slot="markdown-paragraph"
      data-figure={figure || undefined}
      dir="auto"
      className={cn(
        figure ? "my-[1.2em] [&_img]:block" : "my-(--md-gap)",
        className,
        classNames.paragraph,
      )}
      {...rest}
    />
  );
}

const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:)?\/\//i;
const WEB = /^(?:https?:)?\/\//i;

type LinkViewProps = Omit<ComponentProps<"a">, "href"> & {
  href: string;
  // an image shown as a link (images off)
  image?: boolean;
  // a link around nothing but a picture: no underline or arrow under it, the ring follows the picture
  picture?: boolean;
};

function LinkView({
  href,
  image,
  picture,
  className,
  children,
  onClick,
  ...rest
}: LinkViewProps) {
  const { linkTarget, labels, classNames, onLinkClick } =
    useContext(MarkdownContext);
  // auto: absolute web links leave the app; _blank: everything but in-page anchors
  const newTab =
    linkTarget === "_blank"
      ? !href.startsWith("#")
      : linkTarget === "auto" && WEB.test(href);
  return (
    <InLinkContext.Provider value>
      <a
        data-slot="markdown-link"
        data-image={image || undefined}
        data-picture={picture || undefined}
        href={href}
        target={newTab ? "_blank" : undefined}
        rel={
          newTab || EXTERNAL.test(href)
            ? "noopener noreferrer nofollow"
            : undefined
        }
        onClick={(event) => {
          onClick?.(event);
          onLinkClick(href, event);
        }}
        className={cn(
          LINK,
          picture && "inline-block rounded-2xl align-top no-underline",
          className,
          classNames.link,
        )}
        {...rest}
      >
        {children}
        {newTab && !picture && (
          <ArrowUpRight
            aria-hidden
            className="ms-0.5 inline-block size-3 shrink-0 align-[-0.05em]"
          />
        )}
        {newTab && <span className="sr-only"> {labels.newTab}</span>}
      </a>
    </InLinkContext.Provider>
  );
}

export type MarkdownLinkProps = PartProps<"a">;

// the built-in link (target, rel, the new-tab arrow and its sr-only text, onLinkClick). exported so a components.a
// override can hand the links it does not handle back: href.startsWith("crm://") ? <Chip /> : <MarkdownLink {...props} />
export function MarkdownLink(props: MarkdownLinkProps) {
  const { node } = props;
  const { href, children, ...rest } = withoutNode(props);
  const { allowImages } = useContext(MarkdownContext);
  // an unsafe url (javascript:, data:) comes back empty from urlTransform: the text stays, the link goes
  if (!href) return <>{children}</>;
  const picture = allowImages && soleChild(node)?.tagName === "img";
  return (
    <LinkView href={href} picture={picture} {...rest}>
      {children}
    </LinkView>
  );
}

function MarkdownImage(props: PartProps<"img">) {
  const { src, alt, className, onError, ...rest } = withoutNode(props);
  const { allowImages, labels, classNames } = useContext(MarkdownContext);
  const inLink = useContext(InLinkContext);
  // the src that failed to load: a dead link in model output shows its alt text, not the browser's broken icon
  const [broken, setBroken] = useState<string | null>(null);
  const text = alt || labels.image;
  if (typeof src !== "string" || !src)
    return alt ? <span data-slot="markdown-image-alt">{alt}</span> : null;
  if (allowImages && broken === src) {
    return (
      <span
        data-slot="markdown-image-alt"
        data-broken
        className="text-muted-foreground"
      >
        <ImageIcon
          aria-hidden
          className="me-1 inline-block size-3.5 shrink-0 align-[-0.15em]"
        />
        {text}
      </span>
    );
  }
  if (!allowImages) {
    const content = (
      <>
        <ImageIcon
          aria-hidden
          className="me-1 inline-block size-3.5 shrink-0 align-[-0.15em]"
        />
        {text}
      </>
    );
    // off: the image becomes a link to it (inside a link, just its text), so nothing loads by itself
    return inLink ? (
      <span data-slot="markdown-image-alt">{content}</span>
    ) : (
      <LinkView href={src} image>
        {content}
      </LinkView>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- library files cannot use next/image
    <img
      data-slot="markdown-image"
      src={src}
      alt={text}
      loading="lazy"
      decoding="async"
      onError={(event) => {
        onError?.(event);
        setBroken(src);
      }}
      className={cn(
        "inline-block h-auto max-h-[480px] w-auto max-w-full rounded-2xl align-middle",
        className,
        classNames.image,
      )}
      {...rest}
    />
  );
}

function MarkdownUl(props: PartProps<"ul">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <ul
      data-slot="markdown-list"
      className={cn(
        LIST,
        "list-disc [li_&]:list-[circle] [li_li_&]:list-[square]",
        className,
        classNames.list,
      )}
      {...rest}
    />
  );
}

function MarkdownOl(props: PartProps<"ol">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <ol
      data-slot="markdown-list"
      data-ordered
      className={cn(LIST, "list-decimal", className, classNames.list)}
      {...rest}
    />
  );
}

// null for a plain item; for a task item (remark-gfm puts the checkbox first, or first in its paragraph) whether it is done
function taskState(node: HastNode | undefined): boolean | null {
  const className = node?.properties?.className;
  if (!Array.isArray(className) || !className.includes("task-list-item"))
    return null;
  const children = node?.children ?? [];
  const first = children.find((child) => !isBlank(child));
  const pool = first?.tagName === "p" ? (first.children ?? []) : children;
  const box = pool.find((child) => child.tagName === "input");
  return Boolean(box?.properties?.checked);
}

function isNestedList(child: ReactNode) {
  if (!isValidElement<{ node?: HastNode }>(child)) return false;
  const tag = child.props.node?.tagName;
  return tag === "ul" || tag === "ol";
}

function TaskBox({ done }: { done: boolean }) {
  const { labels } = useContext(MarkdownContext);
  return (
    <span
      data-slot="markdown-task-box"
      data-state={done ? "checked" : "unchecked"}
      role="img"
      aria-label={done ? labels.taskDone : labels.taskOpen}
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border-[1.5px] border-foreground/30",
        done && "border-transparent bg-(--tone) text-(--tone-foreground)",
      )}
    >
      {done && <Check aria-hidden strokeWidth={3} className="size-3" />}
    </span>
  );
}

function MarkdownListItem(props: PartProps<"li">) {
  const { node, className, children, ...rest } = props;
  const { classNames } = useContext(MarkdownContext);
  const done = taskState(node);
  if (done === null) {
    return (
      <li
        data-slot="markdown-list-item"
        className={cn(LIST_ITEM_CLASS, className, classNames.listItem)}
        {...rest}
      >
        {children}
      </li>
    );
  }
  // the box sits in a one-line-high cell so it centers on the first line at every size; a done task strikes its own
  // text through, never its sub-items
  const all = Children.toArray(children);
  const own = all.filter((child) => !isNestedList(child));
  const nested = all.filter(isNestedList);
  return (
    <li
      data-slot="markdown-list-item"
      data-task
      data-checked={done || undefined}
      className={cn(
        LIST_ITEM_CLASS,
        "-ms-[1.4em] flex list-none gap-2",
        className,
        classNames.listItem,
      )}
      {...rest}
    >
      <span className="flex h-lh shrink-0 items-center">
        <TaskBox done={done} />
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "[&>:first-child]:mt-0 [&>:last-child]:mb-0",
            done && TASK_DONE,
          )}
        >
          {own}
        </div>
        {nested}
      </div>
    </li>
  );
}

// the checkbox is drawn by the task item itself
function MarkdownInput() {
  return null;
}

function MarkdownBlockquote(props: PartProps<"blockquote">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <blockquote
      data-slot="markdown-blockquote"
      className={cn(BLOCKQUOTE, className, classNames.blockquote)}
      {...rest}
    />
  );
}

function MarkdownInlineCode(props: PartProps<"code">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <code
      data-slot="markdown-inline-code"
      className={cn(INLINE_CODE, className, classNames.inlineCode)}
      {...rest}
    />
  );
}

// prism ids for the names people write after a fence; the header keeps what was written
const LANGUAGES: Record<string, string> = {
  javascript: "js",
  mjs: "js",
  cjs: "js",
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  jsonc: "json",
  json5: "json",
  gql: "graphql",
  golang: "go",
  rs: "rust",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  h: "c",
  scss: "css",
  sass: "css",
  less: "css",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  sqlite: "sql",
  plsql: "sql",
  htm: "html",
  vue: "markup",
  svelte: "markup",
  yml: "yaml",
  py: "python",
};

// a fenced block: the fence info's first word is the language; unknown ones render as plain text
function MarkdownCode(props: PartProps<"pre">) {
  const { node } = props;
  const { labels, classNames, codeAccent, codeLineNumbers, customCode } =
    useContext(MarkdownContext);
  // a code override (a highlighter, mermaid) gets the fence, like in react-markdown; pre keeps only the spacing
  if (customCode) {
    const { className, ...rest } = withoutNode(props);
    return (
      <pre
        data-slot="markdown-code"
        className={cn("my-[1.2em]", className, classNames.code)}
        {...rest}
      />
    );
  }
  const code = (node?.children ?? []).find(
    (child) => child.type === "element" && child.tagName === "code",
  ) as HastNode | undefined;
  const classes = code?.properties?.className;
  const tag = Array.isArray(classes)
    ? classes.find(
        (name) => typeof name === "string" && name.startsWith("language-"),
      )
    : undefined;
  const language = typeof tag === "string" ? tag.slice("language-".length) : "";
  const text = code ? hastText(code) : hastText(node as HastNode | undefined);
  return (
    <div
      data-slot="markdown-code"
      data-language={language || undefined}
      dir="ltr"
      role="group"
      aria-label={labels.code(language || "text")}
      className={cn("my-[1.2em]", classNames.code)}
    >
      <CodeBlock
        code={text}
        language={LANGUAGES[language.toLowerCase()] ?? (language || "text")}
        filename={language || undefined}
        accent={codeAccent}
        showLineNumbers={codeLineNumbers}
        className="[&_[data-slot=code-block-viewport]]:max-h-(--markdown-code-max)"
      />
    </div>
  );
}

function MarkdownTable(props: PartProps<"table">) {
  const { node, className, ...rest } = props;
  const { classNames } = useContext(MarkdownContext);
  const { ref, overflow } = useScrollEdges<HTMLDivElement>();
  // a table that scrolls becomes a focusable region, named after its first column, so a keyboard can scroll it
  const label = overflow.x
    ? hastText(firstHeaderCell(node)).trim() || undefined
    : undefined;
  return (
    <div
      data-slot="markdown-table-wrapper"
      className={cn(TABLE_FRAME, classNames.tableWrapper)}
    >
      <div
        ref={ref}
        data-slot="markdown-table-scroller"
        role={overflow.x ? "region" : undefined}
        tabIndex={overflow.x ? 0 : undefined}
        aria-label={label}
        // relative: sr-only spans inside cells stay in the scroller instead of widening the page
        className="relative overflow-x-auto overscroll-x-contain outline-hidden [scrollbar-width:thin]"
        style={fadeMaskStyle("x")}
      >
        <table
          data-slot="markdown-table"
          className={cn(
            "w-full border-collapse text-[0.93em] [overflow-wrap:normal]",
            className,
            classNames.table,
          )}
          {...rest}
        />
      </div>
    </div>
  );
}

function firstHeaderCell(node: HastNode | undefined): HastNode | undefined {
  for (const child of node?.children ?? []) {
    if (child.type !== "element") continue;
    if (child.tagName === "th") return child;
    const found = firstHeaderCell(child);
    if (found) return found;
  }
  return undefined;
}

function alignOf(node: HastNode | undefined): Align | undefined {
  const align = node?.properties?.align;
  return align === "right" || align === "center" || align === "left"
    ? align
    : undefined;
}

// react-markdown turns align into an inline text-align; the classes below take its place
function MarkdownTh(props: PartProps<"th">) {
  const { node, className, style, ...rest } = props;
  const align = alignOf(node);
  const own =
    style && "textAlign" in style ? { ...style, textAlign: undefined } : style;
  return (
    <th
      data-slot="markdown-table-head"
      className={cn(TH, align && TH_ALIGN[align], className)}
      style={own}
      {...rest}
    />
  );
}

function MarkdownTd(props: PartProps<"td">) {
  const { node, className, style, ...rest } = props;
  const align = alignOf(node);
  const own =
    style && "textAlign" in style ? { ...style, textAlign: undefined } : style;
  // short cells (names, numbers, dates) stay on one line and the table scrolls; long ones wrap at a readable width
  const short = hastText(node).length <= 24;
  return (
    <td
      data-slot="markdown-table-cell"
      className={cn(
        TD,
        short ? "whitespace-nowrap" : "min-w-48 [overflow-wrap:break-word]",
        align && TD_ALIGN[align],
        className,
      )}
      style={own}
      {...rest}
    />
  );
}

function MarkdownHr(props: PartProps<"hr">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <hr
      data-slot="markdown-hr"
      className={cn(
        "my-[1.6em] border-0 border-t border-foreground/10",
        className,
        classNames.hr,
      )}
      {...rest}
    />
  );
}

function MarkdownStrong(props: PartProps<"strong">) {
  const { className, ...rest } = withoutNode(props);
  return <strong className={cn("font-semibold", className)} {...rest} />;
}

function MarkdownDel(props: PartProps<"del">) {
  const { className, ...rest } = withoutNode(props);
  return (
    <del
      className={cn("line-through decoration-foreground/40", className)}
      {...rest}
    />
  );
}

// gfm footnotes: small text under a hairline, with back links
function MarkdownSection(props: PartProps<"section">) {
  const { className, ...rest } = withoutNode(props);
  const footnotes = "data-footnotes" in rest;
  return (
    <section
      data-slot={footnotes ? "markdown-footnotes" : undefined}
      className={cn(
        footnotes &&
          "mt-[1.6em] mb-0 border-t border-foreground/10 pt-[1em] text-[0.87em] leading-[1.6] text-muted-foreground",
        className,
      )}
      {...rest}
    />
  );
}

function Caret() {
  const { caret, labels, classNames } = useContext(MarkdownContext);
  if (caret === "none" || !CARETS[caret]) return null;
  return (
    <>
      <span
        data-slot="markdown-caret"
        data-caret={caret}
        aria-hidden
        className={cn(
          "ui-markdown-caret",
          CARETS[caret],
          CARET_FORCED,
          classNames.caret,
        )}
      />
      <span className="sr-only">{labels.streaming}</span>
    </>
  );
}

function MarkdownSpan(props: PartProps<"span">) {
  const { span: Custom } = useContext(MarkdownContext);
  if (props.node?.properties?.dataMarkdownCaret) return <Caret />;
  if (Custom && typeof Custom !== "string") return <Custom {...props} />;
  return <span {...withoutNode(props)} />;
}

const PARTS: Components = {
  h1: H1,
  h2: H2,
  h3: H3,
  h4: H4,
  h5: H5,
  h6: H6,
  p: MarkdownParagraph,
  a: MarkdownLink,
  img: MarkdownImage,
  ul: MarkdownUl,
  ol: MarkdownOl,
  li: MarkdownListItem,
  input: MarkdownInput,
  blockquote: MarkdownBlockquote,
  code: MarkdownInlineCode,
  pre: MarkdownCode,
  table: MarkdownTable,
  th: MarkdownTh,
  td: MarkdownTd,
  hr: MarkdownHr,
  strong: MarkdownStrong,
  del: MarkdownDel,
  section: MarkdownSection,
  span: MarkdownSpan,
};

// ---------------------------------------------------------------- blocks

type BlockProps = {
  source: string;
  components: Components;
  remarkPlugins: PluggableList;
  rehypePlugins: PluggableList | undefined;
  remarkRehypeOptions: RemarkRehypeOptions;
  urlTransform: UrlTransform | undefined;
  headingIds: boolean;
  // the instance's id prefix (footnotes)
  idPrefix: string;
  // ids the blocks above already use, one per line
  taken: string;
  // this block ends in the caret
  caret: boolean;
  // mounted while streaming: its elements fade in
  enter: boolean;
};

// one top-level block. memo keeps finished blocks (and their dom) untouched while the last one grows
const MarkdownBlock = memo(function MarkdownBlock({
  source,
  components,
  remarkPlugins,
  rehypePlugins,
  remarkRehypeOptions,
  urlTransform,
  headingIds,
  idPrefix,
  taken,
  caret,
  enter,
}: BlockProps) {
  const plugins = useMemo(() => {
    const list: PluggableList = [
      [rehypeFootnoteLabel, { prefix: idPrefix }],
      ...(rehypePlugins ?? []),
    ];
    if (headingIds) list.push([rehypeHeadingIds, { taken }]);
    if (caret) list.push(rehypeCaret);
    return list;
  }, [rehypePlugins, headingIds, idPrefix, taken, caret]);
  return (
    <div
      data-slot="markdown-block"
      className={cn("contents", enter && "ui-markdown-enter")}
    >
      <ReactMarkdown
        components={components}
        remarkPlugins={remarkPlugins}
        rehypePlugins={plugins}
        remarkRehypeOptions={remarkRehypeOptions}
        urlTransform={urlTransform}
        skipHtml
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});

// ---------------------------------------------------------------- component

export function Markdown(markdownProps: MarkdownProps) {
  const {
    children,
    size = "md",
    variant = "prose",
    streaming = false,
    caret = "dot",
    tone = "neutral",
    color,
    codeAccent,
    codeLineNumbers = false,
    codeMaxHeight = 480,
    headingIds = false,
    linkTarget = "auto",
    allowImages = true,
    breaks = false,
    components,
    remarkPlugins,
    rehypePlugins,
    urlTransform,
    onLinkClick,
    labels,
    classNames,
    className,
    style,
    ...props
  } = useDefaults("markdown", markdownProps);
  const source = toSource(children);
  const look = RHYTHM[variant] ? variant : "prose";
  const showCaret = streaming && caret !== "none" && Boolean(CARETS[caret]);

  // deviation from the one-pass render the spec asks for once a stream ends: an instance that has streamed keeps
  // rendering block by block, so the finished blocks keep their dom (a table the reader scrolled sideways, a focused
  // link) instead of being rebuilt. only a document that needs the whole source at once (reference links, footnotes,
  // plugins of your own) gets the one-pass render then, which a static render always uses
  const [streamed, setStreamed] = useState(streaming);
  if (streaming && !streamed) setStreamed(true);
  const blockwise =
    streaming ||
    (streamed &&
      !remarkPlugins?.length &&
      !rehypePlugins?.length &&
      !DEFINITION.test(source));

  // the source in top-level blocks (repaired while streaming), only the last of which changes per chunk
  const blocks = useMemo(() => {
    if (!blockwise) return null;
    const list = splitMarkdownBlocks(
      streaming ? completeMarkdown(source) : source,
    );
    return list.length ? list : [""];
  }, [blockwise, streaming, source]);
  const taken = useMemo(() => {
    if (!blocks || !headingIds) return null;
    const used = new Set<string>();
    return blocks.map((block) => {
      const key = [...used].join("\n");
      for (const text of headingTexts(block))
        uniqueSlug(slugifyHeading(text), used);
      return key;
    });
  }, [blocks, headingIds]);

  // blocks present when streaming starts (or when the source shrinks, a restart) keep still; later ones fade in.
  // the empty placeholder that carries a lone caret is not content, so the first real block fades in too. the mark
  // stays when the stream ends, so ending it re-renders the last block only
  const count = blocks && blocks[0] ? blocks.length : 0;
  const [fade, setFade] = useState({
    streaming,
    from: streaming ? count : Infinity,
  });
  if (fade.streaming !== streaming)
    setFade({ streaming, from: streaming ? count : fade.from });
  else if (streaming && count < fade.from) setFade({ streaming, from: count });

  const stableLabels = useShallowStable(labels);
  const stableClassNames = useShallowStable(classNames);
  const mergedLabels = useMemo<MarkdownLabels>(() => {
    const merged = { ...DEFAULT_MARKDOWN_LABELS };
    for (const [key, value] of Object.entries(stableLabels ?? {})) {
      if (value !== undefined) Object.assign(merged, { [key]: value });
    }
    return merged;
  }, [stableLabels]);

  // the newest handler, read at click time, so an inline callback never re-renders the parts
  const linkClick = useRef(onLinkClick);
  useEffect(() => {
    linkClick.current = onLinkClick;
  });
  const handleLinkClick = useCallback(
    (href: string, event: MouseEvent<HTMLAnchorElement>) => {
      linkClick.current?.(href, event);
    },
    [],
  );

  const settings = useMemo<MarkdownSettings>(
    () => ({
      variant: look,
      caret,
      linkTarget,
      allowImages,
      codeAccent: codeAccent || undefined,
      codeLineNumbers,
      labels: mergedLabels,
      classNames: stableClassNames ?? NO_CLASSES,
      span: components?.span,
      customCode: Boolean(components?.code),
      onLinkClick: handleLinkClick,
    }),
    [
      look,
      caret,
      linkTarget,
      allowImages,
      codeAccent,
      codeLineNumbers,
      mergedLabels,
      stableClassNames,
      components,
      handleLinkClick,
    ],
  );

  const parts = useMemo<Components>(
    () =>
      components ? { ...PARTS, ...components, span: MarkdownSpan } : PARTS,
    [components],
  );
  const remark = useMemo<PluggableList>(
    () => [
      [remarkGfm, { singleTilde: false }],
      ...(breaks ? [remarkBreaks] : []),
      ...(remarkPlugins ?? []),
    ],
    [breaks, remarkPlugins],
  );
  // footnote ids get a prefix per instance, so two answers on one page never share one
  const idPrefix = `md-${useId().replace(/[^\w-]/g, "")}-`;
  // only the footnote labels feed the parse; other labels changing re-render the parts, never re-parse the blocks
  const { footnotes: footnoteLabel, footnoteBack } = mergedLabels;
  const remarkRehype = useMemo<RemarkRehypeOptions>(
    () => ({
      clobberPrefix: idPrefix,
      footnoteLabel,
      footnoteBackLabel: (index: number) => footnoteBack(index + 1),
    }),
    [idPrefix, footnoteLabel, footnoteBack],
  );

  if (!source.trim() && !showCaret) return null;

  const shared = {
    idPrefix,
    components: parts,
    remarkPlugins: remark,
    rehypePlugins,
    remarkRehypeOptions: remarkRehype,
    urlTransform,
    headingIds,
  };
  const maxHeight =
    Number.isFinite(codeMaxHeight) && codeMaxHeight > 0
      ? `${codeMaxHeight}px`
      : "none";

  return (
    <div
      data-slot="markdown"
      dir="auto"
      data-size={size}
      data-variant={look}
      data-tone={color ? "custom" : tone}
      data-streaming={streaming || undefined}
      aria-busy={streaming || undefined}
      className={cn(
        ROOT,
        SIZES[size] ?? SIZES.md,
        RHYTHM[look],
        toneClasses[tone] ?? toneClasses.neutral,
        className,
      )}
      style={
        {
          ...colorVars(color),
          "--markdown-code-max": maxHeight,
          ...style,
        } as CSSProperties
      }
      {...props}
    >
      <style href="ui-markdown" precedence="ui-lab">
        {KEYFRAMES}
      </style>
      <MarkdownContext.Provider value={settings}>
        {blocks ? (
          blocks.map((block, index) => (
            <MarkdownBlock
              key={index}
              {...shared}
              source={block}
              taken={taken?.[index] ?? ""}
              caret={showCaret && index === blocks.length - 1}
              enter={index >= fade.from}
            />
          ))
        ) : (
          <MarkdownBlock
            key={0}
            {...shared}
            source={source}
            taken=""
            caret={false}
            enter={false}
          />
        )}
      </MarkdownContext.Provider>
    </div>
  );
}
