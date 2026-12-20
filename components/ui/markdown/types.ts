"use client";

import {
  createContext,
  type ComponentProps,
  type JSX,
  type MouseEvent,
} from "react";
import type { Components, ExtraProps, Options, UrlTransform } from "react-markdown";
import type { Tone } from "@/lib/tones";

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
  streaming: string;
  image: string;
  taskDone: string;
  taskOpen: string;
  code: (language: string) => string;
  newTab: string;
  footnotes: string;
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

export type PluggableList = NonNullable<Options["remarkPlugins"]>;
export type RemarkRehypeOptions = NonNullable<Options["remarkRehypeOptions"]>;
export type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};
export type MdastNode = { type: string; value?: string; children?: MdastNode[] };
export type PartProps<T extends keyof JSX.IntrinsicElements> = ComponentProps<T> & ExtraProps;
export type MarkdownLinkProps = PartProps<"a">;
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
export type Align = "left" | "right" | "center";

export type MarkdownProps = Omit<ComponentProps<"div">, "children" | "color"> & {
  children?: string | number | null;
  size?: MarkdownSize;
  variant?: MarkdownVariant;
  streaming?: boolean;
  caret?: MarkdownCaret;
  tone?: Tone;
  color?: string;
  codeAccent?: string;
  codeLineNumbers?: boolean;
  codeMaxHeight?: number;
  headingIds?: boolean;
  linkTarget?: MarkdownLinkTarget;
  allowImages?: boolean;
  breaks?: boolean;
  components?: Components;
  remarkPlugins?: PluggableList;
  rehypePlugins?: PluggableList;
  urlTransform?: UrlTransform;
  onLinkClick?: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
  labels?: Partial<MarkdownLabels>;
  classNames?: Partial<Record<MarkdownSlot, string>>;
};

export type MarkdownSettings = {
  variant: MarkdownVariant;
  caret: MarkdownCaret;
  linkTarget: MarkdownLinkTarget;
  allowImages: boolean;
  codeAccent: string | undefined;
  codeLineNumbers: boolean;
  labels: MarkdownLabels;
  classNames: Partial<Record<MarkdownSlot, string>>;
  span: Components["span"];
  customCode: boolean;
  onLinkClick: (href: string, event: MouseEvent<HTMLAnchorElement>) => void;
};

export const NO_CLASSES: Partial<Record<MarkdownSlot, string>> = {};

export const MarkdownContext = createContext<MarkdownSettings>({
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

export const InLinkContext = createContext(false);

export const SIZES: Record<MarkdownSize, string> = {
  sm: "text-sm leading-6",
  md: "text-[15px] leading-7",
  lg: "text-base leading-7",
};

export const RHYTHM: Record<MarkdownVariant, string> = {
  prose: "[--md-gap:1em]",
  compact: "[--md-gap:0.75em]",
};

export const ROOT =
  "min-w-0 text-foreground [overflow-wrap:anywhere] [&>[data-slot=markdown-block]:first-child>:first-child]:mt-0 [&>[data-slot=markdown-block]:last-child>:last-child]:mb-0";

export const HEADING =
  "mt-[1.4em] mb-0 scroll-mt-[calc(var(--topbar-offset,0px)+16px)] font-semibold tracking-tight text-foreground";

export const HEADING_SIZES: Record<MarkdownVariant, Record<HeadingLevel, string>> = {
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

export const LINK =
  "rounded-sm font-medium [:is(h1,h2,h3,h4,h5,h6,strong,th)_&]:[font-weight:inherit] text-(--tone-soft-foreground) underline decoration-(--tone-border) decoration-1 underline-offset-[3px] outline-hidden touch-manipulation [-webkit-tap-highlight-color:transparent] transition-[color,text-decoration-color,opacity] duration-fast ease-smooth hover:decoration-current active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

export const LIST =
  "my-(--md-gap) ps-[1.4em] marker:text-muted-foreground [li_&]:mt-[0.35em] [li_&]:mb-0";

export const LIST_ITEM_CLASS =
  "mt-[0.35em] first:mt-0 has-[>p]:mt-(--md-gap) has-[>p]:first:mt-0 [&>:first-child]:mt-0 [&>:last-child]:mb-0";

export const TASK_DONE = "text-muted-foreground line-through decoration-foreground/30";

export const BLOCKQUOTE =
  "my-(--md-gap) border-s-2 border-(--tone-border) ps-4 text-muted-foreground [&>:first-child]:mt-0 [&>:last-child]:mb-0";

export const INLINE_CODE =
  "rounded-md bg-foreground/7 px-1.5 py-0.5 font-mono text-[0.86em] box-decoration-clone";

export const TABLE_FRAME =
  "my-(--md-gap) overflow-hidden rounded-2xl border border-foreground/10 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-2 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-offset-2 has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-solid has-[[data-slot=markdown-table-scroller]:focus-visible]:outline-ring";

export const TH =
  "h-10 bg-foreground/5 px-3 text-start text-xs font-medium whitespace-nowrap text-muted-foreground";
export const TD = "border-t border-foreground/10 px-3 py-2.5 align-top";
export const TH_ALIGN: Partial<Record<Align, string>> = { right: "text-end", center: "text-center" };
export const TD_ALIGN: Partial<Record<Align, string>> = {
  right: "text-end tabular-nums whitespace-nowrap",
  center: "text-center",
};

export const CARETS: Record<Exclude<MarkdownCaret, "none">, string> = {
  dot: "ms-1 inline-block size-2.5 translate-y-[-1px] rounded-full bg-foreground align-middle",
  bar: "ms-0.5 inline-block h-[1.1em] w-0.5 translate-y-[0.15em] rounded-full bg-foreground",
  block: "ms-0.5 inline-block h-[1.1em] w-[0.55em] translate-y-[0.15em] rounded-sm bg-foreground/80",
};

export const CARET_FORCED = "forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none";

export const KEYFRAMES = `@keyframes ui-markdown-in{from{opacity:0}to{opacity:1}}
@keyframes ui-markdown-caret{0%,100%{opacity:1}50%{opacity:.25}}
@media (prefers-reduced-motion:no-preference){.ui-markdown-enter>*{animation:ui-markdown-in .18s cubic-bezier(.22,1,.36,1) both}.ui-markdown-caret{animation:ui-markdown-caret 1s ease-in-out infinite}}`;

export const LANGUAGES: Record<string, string> = {
  javascript: "js", mjs: "js", cjs: "js", typescript: "ts", mts: "ts", cts: "ts",
  jsonc: "json", json5: "json", gql: "graphql", golang: "go", rs: "rust",
  "c++": "cpp", cc: "cpp", hpp: "cpp", h: "c", scss: "css", sass: "css", less: "css",
  postgres: "sql", postgresql: "sql", mysql: "sql", sqlite: "sql", plsql: "sql",
  htm: "html", vue: "markup", svelte: "markup", yml: "yaml", py: "python",
};
