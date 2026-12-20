import { closesFence, openingFence, tableCells, toSource, type Fence } from "./repair";

const HOLD = "\uE000";

export function inlineText(text: string) {
  const codes: string[] = [];
  let out = text.replace(
    /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g,
    (_, _ticks: string, code: string) => {
      codes.push(code.trim());
      return `${HOLD}${codes.length - 1}${HOLD}`;
    }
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
    .replace(/(^|[^\p{L}\p{N}_\\])_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}_])/gu, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~<])/g, "$1");
  return out.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"), (_, index: string) => codes[Number(index)] ?? "");
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const RULE = /^\s{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|=+)$/;

export function markdownToText(text: string): string {
  const out: string[] = [];
  let fence: Fence | null = null;
  for (const line of toSource(text).split("\n")) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      else out.push(line.startsWith(fence.indent) ? line.slice(fence.indent.length) : line.trimStart());
      continue;
    }
    fence = openingFence(line);
    if (fence || /^\s{0,3}\[[^\]^][^\]]*\]:/.test(line)) continue;
    const body = line.replace(/^\s*(?:>\s?)+/, "");
    if (/-/.test(body) && body.includes("|") && TABLE_SEPARATOR.test(body)) continue;
    if (RULE.test(body)) {
      out.push("");
      continue;
    }
    if (/^\s*\|/.test(body)) {
      out.push(
        tableCells(body)
          .map((cell) => inlineText(cell.trim().replace(/\\\|/g, "|")))
          .join("\t")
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
          .replace(/^\s{0,3}\[\^([^\]]+)\]:\s*/, "[$1] ")
      )
    );
  }
  return out.join("\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

const FOLD: Record<string, string> = {
  ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i",
};

export function slugifyHeading(text: string): string {
  let folded = "";
  for (const char of String(text ?? "").toLowerCase()) folded += FOLD[char] ?? char;
  return (
    folded
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

export function uniqueSlug(base: string, used: Set<string>) {
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

const ATX_HEADING = /^ {0,3}#{1,4}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

export function headingTexts(block: string) {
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
