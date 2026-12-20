"use client";

// Wingo UI Pro · https://wingo-ui.com/legal/license

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { colorVars, toneClasses } from "@/lib/tones";
import { useDefaults } from "@/lib/ui-config";
import { cn } from "@/lib/utils";
import {
  CARETS,
  DEFAULT_MARKDOWN_LABELS,
  KEYFRAMES,
  MarkdownContext,
  NO_CLASSES,
  RHYTHM,
  ROOT,
  SIZES,
  type MarkdownCaret,
  type MarkdownLabels,
  type MarkdownLinkProps,
  type MarkdownLinkTarget,
  type MarkdownProps,
  type MarkdownSettings,
  type MarkdownSize,
  type MarkdownSlot,
  type MarkdownTone,
  type MarkdownVariant,
  type PluggableList,
  type RemarkRehypeOptions,
} from "./markdown/types";
import { completeMarkdown, DEFINITION, splitMarkdownBlocks, toSource } from "./markdown/repair";
import { headingTexts, markdownToText, slugifyHeading, uniqueSlug } from "./markdown/text-utils";
import { remarkBreaks } from "./markdown/plugins";
import { MarkdownLink } from "./markdown/parts-text";
import { MarkdownBlock, MarkdownSpan, PARTS } from "./markdown/parts-blocks";

export {
  DEFAULT_MARKDOWN_LABELS,
  MarkdownLink,
  completeMarkdown,
  splitMarkdownBlocks,
  markdownToText,
  slugifyHeading,
};
export type {
  MarkdownSize,
  MarkdownVariant,
  MarkdownCaret,
  MarkdownLinkTarget,
  MarkdownSlot,
  MarkdownTone,
  MarkdownLabels,
  MarkdownProps,
  MarkdownLinkProps,
};

function shallowEqual(a: object | undefined, b: object | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a) as (keyof typeof a)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function useShallowStable<T extends object | undefined>(value: T): T {
  const [kept, setKept] = useState(value);
  const same = shallowEqual(kept, value);
  if (!same) setKept(value);
  return same ? kept : value;
}

function useMergedMarkdownLabels(labels: Partial<MarkdownLabels> | undefined): MarkdownLabels {
  const stableLabels = useShallowStable(labels);
  return useMemo<MarkdownLabels>(() => {
    const merged = { ...DEFAULT_MARKDOWN_LABELS };
    for (const [key, value] of Object.entries(stableLabels ?? {})) {
      if (value !== undefined) Object.assign(merged, { [key]: value });
    }
    return merged;
  }, [stableLabels]);
}

function useStreamingBlocks(params: {
  source: string;
  streaming: boolean;
  headingIds: boolean;
  hasPlugins: boolean;
}) {
  const { source, streaming, headingIds, hasPlugins } = params;
  const [streamed, setStreamed] = useState(streaming);
  if (streaming && !streamed) setStreamed(true);
  const blockwise = streaming || (streamed && !hasPlugins && !DEFINITION.test(source));

  const blocks = useMemo(() => {
    if (!blockwise) return null;
    const list = splitMarkdownBlocks(streaming ? completeMarkdown(source) : source);
    return list.length ? list : [""];
  }, [blockwise, streaming, source]);

  const taken = useMemo(() => {
    if (!blocks || !headingIds) return null;
    const used = new Set<string>();
    return blocks.map((block) => {
      const key = [...used].join("\n");
      for (const text of headingTexts(block)) uniqueSlug(slugifyHeading(text), used);
      return key;
    });
  }, [blocks, headingIds]);

  const count = blocks && blocks[0] ? blocks.length : 0;
  const [fade, setFade] = useState({ streaming, from: streaming ? count : Infinity });
  if (fade.streaming !== streaming) setFade({ streaming, from: streaming ? count : fade.from });
  else if (streaming && count < fade.from) setFade({ streaming, from: count });

  return { blocks, taken, fadeFrom: fade.from };
}

function useMarkdownPipeline(params: {
  components?: Components;
  breaks: boolean;
  remarkPlugins?: PluggableList;
  mergedLabels: MarkdownLabels;
}) {
  const { components, breaks, remarkPlugins, mergedLabels } = params;
  const parts = useMemo<Components>(
    () => (components ? { ...PARTS, ...components, span: MarkdownSpan } : PARTS),
    [components]
  );
  const remark = useMemo<PluggableList>(
    () => [[remarkGfm, { singleTilde: false }], ...(breaks ? [remarkBreaks] : []), ...(remarkPlugins ?? [])],
    [breaks, remarkPlugins]
  );
  const idPrefix = `md-${useId().replace(/[^\w-]/g, "")}-`;
  const { footnotes: footnoteLabel, footnoteBack } = mergedLabels;
  const remarkRehype = useMemo<RemarkRehypeOptions>(
    () => ({ clobberPrefix: idPrefix, footnoteLabel, footnoteBackLabel: (index: number) => footnoteBack(index + 1) }),
    [idPrefix, footnoteLabel, footnoteBack]
  );
  return { parts, remark, idPrefix, remarkRehype };
}

function splitMarkdownProps(merged: MarkdownProps) {
  const {
    children, size = "md", variant = "prose", streaming = false, caret = "dot",
    tone = "neutral", color, codeAccent, codeLineNumbers = false, codeMaxHeight = 480,
    headingIds = false, linkTarget = "auto", allowImages = true, breaks = false,
    components, remarkPlugins, rehypePlugins, urlTransform, onLinkClick,
    labels, classNames, className, style, ...domProps
  } = merged;
  return {
    opts: {
      size, variant, streaming, caret, tone, codeLineNumbers, codeMaxHeight,
      headingIds, linkTarget, allowImages, breaks,
    },
    children, color, codeAccent, components, remarkPlugins, rehypePlugins,
    urlTransform, onLinkClick, labels, classNames, className, style, domProps,
  };
}

export function Markdown(markdownProps: MarkdownProps) {
  const {
    opts, children, color, codeAccent, components, remarkPlugins, rehypePlugins,
    urlTransform, onLinkClick, labels, classNames, className, style, domProps: props,
  } = splitMarkdownProps(useDefaults("markdown", markdownProps));
  const source = toSource(children);
  const look = RHYTHM[opts.variant] ? opts.variant : "prose";
  const showCaret = opts.streaming && opts.caret !== "none" && Boolean(CARETS[opts.caret]);
  const hasPlugins = Boolean(remarkPlugins?.length || rehypePlugins?.length);
  const { blocks, taken, fadeFrom } = useStreamingBlocks({
    source, streaming: opts.streaming, headingIds: opts.headingIds, hasPlugins,
  });

  const stableClassNames = useShallowStable(classNames);
  const mergedLabels = useMergedMarkdownLabels(labels);

  const linkClick = useRef(onLinkClick);
  useEffect(() => { linkClick.current = onLinkClick; });
  const handleLinkClick = useCallback((href: string, event: MouseEvent<HTMLAnchorElement>) => {
    linkClick.current?.(href, event);
  }, []);

  const settings = useMemo<MarkdownSettings>(
    () => ({
      variant: look, caret: opts.caret, linkTarget: opts.linkTarget, allowImages: opts.allowImages,
      codeAccent: codeAccent || undefined, codeLineNumbers: opts.codeLineNumbers,
      labels: mergedLabels, classNames: stableClassNames ?? NO_CLASSES,
      span: components?.span, customCode: Boolean(components?.code), onLinkClick: handleLinkClick,
    }),
    [look, opts.caret, opts.linkTarget, opts.allowImages, codeAccent, opts.codeLineNumbers, mergedLabels, stableClassNames, components, handleLinkClick]
  );

  const { parts, remark, idPrefix, remarkRehype } = useMarkdownPipeline({
    components, breaks: opts.breaks, remarkPlugins, mergedLabels,
  });

  if (!source.trim() && !showCaret) return null;

  const shared = { idPrefix, components: parts, remarkPlugins: remark, rehypePlugins, remarkRehypeOptions: remarkRehype, urlTransform, headingIds: opts.headingIds };
  const maxHeight = Number.isFinite(opts.codeMaxHeight) && opts.codeMaxHeight > 0 ? `${opts.codeMaxHeight}px` : "none";

  return (
    <div
      data-slot="markdown"
      dir="auto"
      data-size={opts.size}
      data-variant={look}
      data-tone={color ? "custom" : opts.tone}
      data-streaming={opts.streaming || undefined}
      aria-busy={opts.streaming || undefined}
      className={cn(ROOT, SIZES[opts.size] ?? SIZES.md, RHYTHM[look], toneClasses[opts.tone] ?? toneClasses.neutral, className)}
      style={{ ...colorVars(color), "--markdown-code-max": maxHeight, ...style } as CSSProperties}
      {...props}
    >
      <style href="ui-markdown" precedence="ui-lab">{KEYFRAMES}</style>
      <MarkdownContext.Provider value={settings}>
        {blocks ? (
          blocks.map((block, index) => (
            <MarkdownBlock
              key={index}
              {...shared}
              source={block}
              taken={taken?.[index] ?? ""}
              caret={showCaret && index === blocks.length - 1}
              enter={index >= fadeFrom}
            />
          ))
        ) : (
          <MarkdownBlock key={0} {...shared} source={source} taken="" caret={false} enter={false} />
        )}
      </MarkdownContext.Provider>
    </div>
  );
}
