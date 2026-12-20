"use client";

import {
  Children,
  isValidElement,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import type { ExtraProps } from "react-markdown";
import { ArrowUpRight, Check, ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  BLOCKQUOTE,
  HEADING,
  HEADING_SIZES,
  INLINE_CODE,
  InLinkContext,
  LINK,
  LIST,
  LIST_ITEM_CLASS,
  MarkdownContext,
  TASK_DONE,
  type HastNode,
  type HeadingLevel,
  type MarkdownLinkProps,
  type PartProps,
} from "./types";
import { isBlank } from "./plugins";

export function withoutNode<P extends ExtraProps>(props: P): Omit<P, "node"> {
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
        className={cn(HEADING, (HEADING_SIZES[variant] ?? HEADING_SIZES.prose)[level], className, classNames.heading)}
        {...rest}
      />
    );
  }
  return MarkdownHeading;
}

export const H1 = heading(1);
export const H2 = heading(2);
export const H3 = heading(3);
export const H4 = heading(4);
export const H5 = heading(5);
export const H6 = heading(6);

function soleChild(node: HastNode | undefined) {
  const content = (node?.children ?? []).filter((child) => !isBlank(child));
  return content.length === 1 && content[0].type === "element" ? content[0] : undefined;
}

function isFigure(node: HastNode | undefined) {
  const only = soleChild(node);
  if (only?.tagName === "img") return true;
  return only?.tagName === "a" && soleChild(only)?.tagName === "img";
}

export function MarkdownParagraph(props: PartProps<"p">) {
  const { node, className, ...rest } = props;
  const { allowImages, classNames } = useContext(MarkdownContext);
  const figure = allowImages && isFigure(node);
  return (
    <p
      data-slot="markdown-paragraph"
      data-figure={figure || undefined}
      dir="auto"
      className={cn(figure ? "my-[1.2em] [&_img]:block" : "my-(--md-gap)", className, classNames.paragraph)}
      {...rest}
    />
  );
}

const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:)?\/\//i;
const WEB = /^(?:https?:)?\/\//i;

type LinkViewProps = Omit<ComponentProps<"a">, "href"> & {
  href: string;
  image?: boolean;
  picture?: boolean;
};

function LinkView({ href, image, picture, className, children, onClick, ...rest }: LinkViewProps) {
  const { linkTarget, labels, classNames, onLinkClick } = useContext(MarkdownContext);
  const newTab =
    linkTarget === "_blank" ? !href.startsWith("#") : linkTarget === "auto" && WEB.test(href);
  return (
    <InLinkContext.Provider value>
      <a
        data-slot="markdown-link"
        data-image={image || undefined}
        data-picture={picture || undefined}
        href={href}
        target={newTab ? "_blank" : undefined}
        rel={newTab || EXTERNAL.test(href) ? "noopener noreferrer nofollow" : undefined}
        onClick={(event) => {
          onClick?.(event);
          onLinkClick(href, event);
        }}
        className={cn(LINK, picture && "inline-block rounded-2xl align-top no-underline", className, classNames.link)}
        {...rest}
      >
        {children}
        {newTab && !picture && (
          <ArrowUpRight aria-hidden className="ms-0.5 inline-block size-3 shrink-0 align-[-0.05em]" />
        )}
        {newTab && <span className="sr-only"> {labels.newTab}</span>}
      </a>
    </InLinkContext.Provider>
  );
}

export function MarkdownLink(props: MarkdownLinkProps) {
  const { node } = props;
  const { href, children, ...rest } = withoutNode(props);
  const { allowImages } = useContext(MarkdownContext);
  if (!href) return <>{children}</>;
  const picture = allowImages && soleChild(node)?.tagName === "img";
  return (
    <LinkView href={href} picture={picture} {...rest}>
      {children}
    </LinkView>
  );
}

export function MarkdownImage(props: PartProps<"img">) {
  const { src, alt, className, onError, ...rest } = withoutNode(props);
  const { allowImages, labels, classNames } = useContext(MarkdownContext);
  const inLink = useContext(InLinkContext);
  const [broken, setBroken] = useState<string | null>(null);
  const text = alt || labels.image;
  if (typeof src !== "string" || !src) return alt ? <span data-slot="markdown-image-alt">{alt}</span> : null;
  if (allowImages && broken === src) {
    return (
      <span data-slot="markdown-image-alt" data-broken className="text-muted-foreground">
        <ImageIcon aria-hidden className="me-1 inline-block size-3.5 shrink-0 align-[-0.15em]" />
        {text}
      </span>
    );
  }
  if (!allowImages) {
    const content = (
      <>
        <ImageIcon aria-hidden className="me-1 inline-block size-3.5 shrink-0 align-[-0.15em]" />
        {text}
      </>
    );
    return inLink ? <span data-slot="markdown-image-alt">{content}</span> : <LinkView href={src} image>{content}</LinkView>;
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
      className={cn("inline-block h-auto max-h-[480px] w-auto max-w-full rounded-2xl align-middle", className, classNames.image)}
      {...rest}
    />
  );
}

export function MarkdownUl(props: PartProps<"ul">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <ul
      data-slot="markdown-list"
      className={cn(LIST, "list-disc [li_&]:list-[circle] [li_li_&]:list-[square]", className, classNames.list)}
      {...rest}
    />
  );
}

export function MarkdownOl(props: PartProps<"ol">) {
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

function taskState(node: HastNode | undefined): boolean | null {
  const className = node?.properties?.className;
  if (!Array.isArray(className) || !className.includes("task-list-item")) return null;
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
        done && "border-transparent bg-(--tone) text-(--tone-foreground)"
      )}
    >
      {done && <Check aria-hidden strokeWidth={3} className="size-3" />}
    </span>
  );
}

export function MarkdownListItem(props: PartProps<"li">) {
  const { node, className, children, ...rest } = props;
  const { classNames } = useContext(MarkdownContext);
  const done = taskState(node);
  if (done === null) {
    return (
      <li data-slot="markdown-list-item" className={cn(LIST_ITEM_CLASS, className, classNames.listItem)} {...rest}>
        {children}
      </li>
    );
  }
  const all = Children.toArray(children);
  const own = all.filter((child) => !isNestedList(child));
  const nested = all.filter(isNestedList);
  return (
    <li
      data-slot="markdown-list-item"
      data-task
      data-checked={done || undefined}
      className={cn(LIST_ITEM_CLASS, "-ms-[1.4em] flex list-none gap-2", className, classNames.listItem)}
      {...rest}
    >
      <span className="flex h-lh shrink-0 items-center">
        <TaskBox done={done} />
      </span>
      <div className="min-w-0 flex-1">
        <div className={cn("[&>:first-child]:mt-0 [&>:last-child]:mb-0", done && TASK_DONE)}>{own}</div>
        {nested}
      </div>
    </li>
  );
}

export function MarkdownInput() {
  return null;
}

export function MarkdownBlockquote(props: PartProps<"blockquote">) {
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

export function MarkdownInlineCode(props: PartProps<"code">) {
  const { className, ...rest } = withoutNode(props);
  const { classNames } = useContext(MarkdownContext);
  return (
    <code data-slot="markdown-inline-code" className={cn(INLINE_CODE, className, classNames.inlineCode)} {...rest} />
  );
}
