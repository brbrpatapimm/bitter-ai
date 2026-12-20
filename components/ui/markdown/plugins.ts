import type { HastNode, MdastNode } from "./types";
import { slugifyHeading, uniqueSlug } from "./text-utils";

export function remarkBreaks() {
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

export const isBlank = (node: HastNode) =>
  (node.type === "text" && !(node.value ?? "").trim()) || node.type === "comment";

export function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

export function rehypeHeadingIds(options?: { taken?: string }) {
  return (tree: HastNode) => {
    const used = new Set((options?.taken ?? "").split("\n").filter(Boolean));
    const visit = (node: HastNode) => {
      for (const child of node.children ?? []) {
        if (child.type !== "element") continue;
        if (/^h[1-4]$/.test(child.tagName ?? "")) {
          const properties = (child.properties ??= {});
          if (typeof properties.id === "string" && properties.id) used.add(properties.id);
          else properties.id = uniqueSlug(slugifyHeading(hastText(child)), used);
        } else visit(child);
      }
    };
    visit(tree);
  };
}

export function rehypeFootnoteLabel(options?: { prefix?: string }) {
  return (tree: HastNode) => {
    const id = `${options?.prefix ?? ""}footnote-label`;
    const visit = (node: HastNode) => {
      for (const child of node.children ?? []) {
        if (child.type !== "element") continue;
        const properties = child.properties;
        if (properties?.id === "footnote-label") properties.id = id;
        const described = properties?.ariaDescribedBy;
        if (properties && Array.isArray(described)) {
          properties.ariaDescribedBy = described.map((value) => (value === "footnote-label" ? id : value));
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

const INLINE_HOSTS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th"]);
const INLINE_TAGS = new Set(["a", "strong", "em", "del", "code", "span", "img", "sup", "sub", "br", "input"]);
const RECURSIVE_CONTAINERS = new Set(["ul", "ol", "li", "blockquote", "table", "thead", "tbody"]);

function caretHost(container: HastNode): HastNode {
  const last = [...(container.children ?? [])].reverse().find((child) => !isBlank(child));
  const own = () => {
    const paragraph: HastNode = { type: "element", tagName: "p", properties: {}, children: [] };
    (container.children ??= []).push(paragraph);
    return paragraph;
  };
  if (!last) return container.type === "root" ? own() : container;
  if (last.type === "text") return container;
  const tag = last.tagName ?? "";
  if (INLINE_HOSTS.has(tag)) return last;
  if (INLINE_TAGS.has(tag)) return container.type === "root" ? own() : container;
  if (RECURSIVE_CONTAINERS.has(tag)) return caretHost(last);
  if (tag === "tr") {
    const cells = (last.children ?? []).filter((child) => child.type === "element");
    return [...cells].reverse().find((cell) => hastText(cell).trim()) ?? cells[0] ?? own();
  }
  return own();
}

export function rehypeCaret() {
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
