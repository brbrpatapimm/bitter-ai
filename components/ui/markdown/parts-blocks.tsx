"use client";

import { memo, useContext, useMemo } from "react";
import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";
import { CodeBlock } from "@/components/ui/code-block";
import { fadeMaskStyle, useScrollEdges } from "@/hooks/use-scroll-edges";
import { cn } from "@/lib/utils";
import {
  CARETS,
  CARET_FORCED,
  LANGUAGES,
  MarkdownContext,
  TABLE_FRAME,
  TD,
  TD_ALIGN,
  TH,
  TH_ALIGN,
  type Align,
  type HastNode,
  type PartProps,
  type PluggableList,
  type RemarkRehypeOptions,
} from "./types";
import { hastText, rehypeCaret, rehypeFootnoteLabel, rehypeHeadingIds } from "./plugins";
import {
  H1,
  H2,
  H3,
  H4,
  H5,
  H6,
  MarkdownBlockquote,
  MarkdownImage,
  MarkdownInlineCode,
  MarkdownInput,
  MarkdownLink,
  MarkdownListItem,
  MarkdownOl,
  MarkdownParagraph,
  MarkdownUl,
  withoutNode,
} from "./parts-text";

function MarkdownCode(props: PartProps<"pre">) {
  const { node } = props;
  const { labels, classNames, codeAccent, codeLineNumbers, customCode } = useContext(MarkdownContext);
  if (customCode) {
    const { className, ...rest } = withoutNode(props);
    return <pre data-slot="markdown-code" className={cn("my-[1.2em]", className, classNames.code)} {...rest} />;
  }
  const code = (node?.children ?? []).find(
    (child) => child.type === "element" && child.tagName === "code"
  ) as HastNode | undefined;
  const classes = code?.properties?.className;
  const tag = Array.isArray(classes)
    ? classes.find((name) => typeof name === "string" && name.startsWith("language-"))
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

function firstHeaderCell(node: HastNode | undefined): HastNode | undefined {
  for (const child of node?.children ?? []) {
    if (child.type !== "element") continue;
    if (child.tagName === "th") return child;
    const found = firstHeaderCell(child);
    if (found) return found;
  }
  return undefined;
}

function MarkdownTable(props: PartProps<"table">) {
  const { node, className, ...rest } = props;
  const { classNames } = useContext(MarkdownContext);
  const { ref, overflow } = useScrollEdges<HTMLDivElement>();
  const label = overflow.x ? hastText(firstHeaderCell(node)).trim() || undefined : undefined;
  return (
    <div data-slot="markdown-table-wrapper" className={cn(TABLE_FRAME, classNames.tableWrapper)}>
      <div
        ref={ref}
        data-slot="markdown-table-scroller"
        role={overflow.x ? "region" : undefined}
        tabIndex={overflow.x ? 0 : undefined}
        aria-label={label}
        className="relative overflow-x-auto overscroll-x-contain outline-hidden [scrollbar-width:thin]"
        style={fadeMaskStyle("x")}
      >
        <table
          data-slot="markdown-table"
          className={cn("w-full border-collapse text-[0.93em] [overflow-wrap:normal]", className, classNames.table)}
          {...rest}
        />
      </div>
    </div>
  );
}

function alignOf(node: HastNode | undefined): Align | undefined {
  const align = node?.properties?.align;
  return align === "right" || align === "center" || align === "left" ? align : undefined;
}

function MarkdownTh(props: PartProps<"th">) {
  const { node, className, style, ...rest } = props;
  const align = alignOf(node);
  const own = style && "textAlign" in style ? { ...style, textAlign: undefined } : style;
  return (
    <th data-slot="markdown-table-head" className={cn(TH, align && TH_ALIGN[align], className)} style={own} {...rest} />
  );
}

function MarkdownTd(props: PartProps<"td">) {
  const { node, className, style, ...rest } = props;
  const align = alignOf(node);
  const own = style && "textAlign" in style ? { ...style, textAlign: undefined } : style;
  const short = hastText(node).length <= 24;
  return (
    <td
      data-slot="markdown-table-cell"
      className={cn(TD, short ? "whitespace-nowrap" : "min-w-48 [overflow-wrap:break-word]", align && TD_ALIGN[align], className)}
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
      className={cn("my-[1.6em] border-0 border-t border-foreground/10", className, classNames.hr)}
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
  return <del className={cn("line-through decoration-foreground/40", className)} {...rest} />;
}

function MarkdownSection(props: PartProps<"section">) {
  const { className, ...rest } = withoutNode(props);
  const footnotes = "data-footnotes" in rest;
  return (
    <section
      data-slot={footnotes ? "markdown-footnotes" : undefined}
      className={cn(
        footnotes && "mt-[1.6em] mb-0 border-t border-foreground/10 pt-[1em] text-[0.87em] leading-[1.6] text-muted-foreground",
        className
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
        className={cn("ui-markdown-caret", CARETS[caret], CARET_FORCED, classNames.caret)}
      />
      <span className="sr-only">{labels.streaming}</span>
    </>
  );
}

export function MarkdownSpan(props: PartProps<"span">) {
  const { span: Custom } = useContext(MarkdownContext);
  if (props.node?.properties?.dataMarkdownCaret) return <Caret />;
  if (Custom && typeof Custom !== "string") return <Custom {...props} />;
  return <span {...withoutNode(props)} />;
}

export const PARTS: Components = {
  h1: H1, h2: H2, h3: H3, h4: H4, h5: H5, h6: H6,
  p: MarkdownParagraph, a: MarkdownLink, img: MarkdownImage,
  ul: MarkdownUl, ol: MarkdownOl, li: MarkdownListItem, input: MarkdownInput,
  blockquote: MarkdownBlockquote, code: MarkdownInlineCode, pre: MarkdownCode,
  table: MarkdownTable, th: MarkdownTh, td: MarkdownTd,
  hr: MarkdownHr, strong: MarkdownStrong, del: MarkdownDel,
  section: MarkdownSection, span: MarkdownSpan,
};

type BlockProps = {
  source: string;
  components: Components;
  remarkPlugins: PluggableList;
  rehypePlugins: PluggableList | undefined;
  remarkRehypeOptions: RemarkRehypeOptions;
  urlTransform: UrlTransform | undefined;
  headingIds: boolean;
  idPrefix: string;
  taken: string;
  caret: boolean;
  enter: boolean;
};

export const MarkdownBlock = memo(function MarkdownBlock({
  source, components, remarkPlugins, rehypePlugins, remarkRehypeOptions,
  urlTransform, headingIds, idPrefix, taken, caret, enter,
}: BlockProps) {
  const plugins = useMemo(() => {
    const list: PluggableList = [[rehypeFootnoteLabel, { prefix: idPrefix }], ...(rehypePlugins ?? [])];
    if (headingIds) list.push([rehypeHeadingIds, { taken }]);
    if (caret) list.push(rehypeCaret);
    return list;
  }, [rehypePlugins, headingIds, idPrefix, taken, caret]);
  return (
    <div data-slot="markdown-block" className={cn("contents", enter && "ui-markdown-enter")}>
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
