"use client";

import * as React from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { extractCleanHostname, extractShortDomainLabel, isExternalHttpUrl, splitTextWithBareDomains } from "@/lib/url-citation";
import { getFileExtensionBadge } from "./file-extension-badge";

interface InlineCitationItem {
  href: string;
  label: string;
  hostname: string;
  text?: string;
}

export function InlineUrlPill({ href, text }: { href: string; text?: string }) {
  const shortLabel = extractShortDomainLabel(href);
  const hostname = extractCleanHostname(href);
  const tooltip =
    text && text.trim() && text.trim() !== href && !/^\[?\d+\]?$/.test(text.trim())
      ? `${text.trim()} (${hostname})`
      : `${hostname} — ${href}`;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={tooltip}
      className="bitter-url-pill ml-1 inline-flex items-center rounded-full px-2 py-[3.5px] align-[1px] text-[11px] leading-none font-normal transition-colors duration-150"
    >
      {shortLabel}
    </a>
  );
}

function InlineUrlStack({ items }: { items: InlineCitationItem[] }) {
  const [pinnedOpen, setPinnedOpen] = React.useState(false);
  const primary = items[0];
  const extraCount = items.length - 1;

  return (
    <span
      className="group/stack relative ml-1 inline-flex align-[1px]"
      onMouseLeave={() => setPinnedOpen(false)}
    >
      <a
        href={primary.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (items.length > 1 && !pinnedOpen) {
            e.preventDefault();
            setPinnedOpen(true);
          }
        }}
        title={`${primary.hostname} +${extraCount} more source(s)`}
        className="bitter-url-pill inline-flex items-center gap-1 rounded-full px-2 py-[3.5px] text-[11px] leading-none font-normal transition-colors duration-150"
      >
        <span>{primary.label}</span>
        <span className="font-mono text-[9.5px] opacity-85">+{extraCount}</span>
      </a>

      <span
        className={cn(
          "absolute bottom-[calc(100%+6px)] left-0 z-30 w-[248px] overflow-hidden rounded-[10px] border border-control-border-hover/80 bg-popover text-left shadow-[var(--elevation-floating)] transition-[opacity,transform] duration-150",
          pinnedOpen
            ? "pointer-events-auto translate-y-0 opacity-100"
            : "pointer-events-none translate-y-1 opacity-0 group-hover/stack:pointer-events-auto group-hover/stack:translate-y-0 group-hover/stack:opacity-100"
        )}
      >
        {items.map((item) => (
          <a
            key={item.href}
            href={item.href}
            target="_blank"
            rel="noopener noreferrer"
            title={item.href}
            className="bitter-url-stack-row flex items-center justify-between gap-2 border-b border-border px-2.5 py-[7px] text-[11px] leading-tight transition-colors last:border-b-0 hover:bg-secondary/75"
          >
            <span className="truncate">{item.hostname}</span>
            <ArrowUpRight className="size-3 shrink-0 opacity-70" />
          </a>
        ))}
      </span>
    </span>
  );
}

function extractInlineCitationFromNode(node: React.ReactNode): InlineCitationItem | null {
  if (!React.isValidElement(node)) return null;
  const props = node.props as { href?: unknown; children?: React.ReactNode; text?: unknown };
  if (typeof props.href !== "string" || !isExternalHttpUrl(props.href)) return null;
  const text =
    typeof props.text === "string"
      ? props.text
      : typeof props.children === "string"
        ? props.children
        : "";
  if (getFileExtensionBadge(text || props.href)) return null;
  return {
    href: props.href,
    label: extractShortDomainLabel(props.href),
    hostname: extractCleanHostname(props.href),
    text,
  };
}

function expandBareDomainNodes(nodes: React.ReactNode[]): React.ReactNode[] {
  const expanded: React.ReactNode[] = [];
  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx];
    if (typeof node !== "string") {
      expanded.push(node);
      continue;
    }
    const segments = splitTextWithBareDomains(node);
    if (segments.length === 1 && segments[0].type === "text") {
      expanded.push(node);
      continue;
    }
    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      if (seg.type === "text") {
        if (seg.value) expanded.push(seg.value);
      } else {
        expanded.push(
          <InlineUrlPill
            key={`bare-domain-${idx}-${s}-${seg.domain}`}
            href={seg.href}
            text={seg.domain}
          />
        );
      }
    }
  }
  return expanded;
}

function hasCitationAfterSeparator(nodes: React.ReactNode[], index: number): boolean {
  const node = nodes[index];
  return typeof node === "string" &&
    /^[\s,;|·•/\[\]()]*$/.test(node) &&
    index + 1 < nodes.length &&
    Boolean(extractInlineCitationFromNode(nodes[index + 1]));
}

export function groupInlineCitations(children: React.ReactNode): React.ReactNode {
  const arr = expandBareDomainNodes(React.Children.toArray(children));
  if (arr.length < 2) return arr.length === 1 ? arr[0] : children;

  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < arr.length) {
    // Strip stray opening "[" right before a `[[1]](url)` citation pill
    const curNode = arr[i];
    if (
      typeof curNode === "string" &&
      /\[\s*$/.test(curNode) &&
      i + 1 < arr.length &&
      extractInlineCitationFromNode(arr[i + 1])
    ) {
      const trimmedPrefix = curNode.replace(/\[\s*$/, "");
      if (trimmedPrefix) out.push(trimmedPrefix);
      i++;
      continue;
    }

    const first = extractInlineCitationFromNode(arr[i]);
    if (!first) {
      out.push(arr[i]);
      i++;
      continue;
    }

    const group: InlineCitationItem[] = [first];
    const seen = new Set<string>([first.href]);
    let j = i + 1;

    while (j < arr.length) {
      const cur = arr[j];
      const nextItem = extractInlineCitationFromNode(cur);
      if (nextItem) {
        if (!seen.has(nextItem.href)) {
          seen.add(nextItem.href);
          group.push(nextItem);
        }
        j++;
        continue;
      }
      // Allow whitespace, commas, middots, OR stray `] [` brackets between adjacent citations
      if (hasCitationAfterSeparator(arr, j)) {
        j++;
        continue;
      }
      // Consume a trailing stray `]` right after a `[[1]](url)` citation
      if (typeof cur === "string" && /^\s*\]/.test(cur)) {
        const rest = cur.replace(/^\s*\]/, "");
        j++;
        if (rest) {
          out.push(
            group.length >= 2 ? (
              <InlineUrlStack key={`stack-${i}-${first.href}`} items={group} />
            ) : (
              arr[i]
            )
          );
          out.push(rest);
          i = j;
          break;
        }
        continue;
      }
      break;
    }

    if (i === j) continue;

    if (group.length >= 2) {
      out.push(<InlineUrlStack key={`stack-${i}-${first.href}`} items={group} />);
    } else {
      out.push(arr[i]);
    }
    i = j;
  }

  return out;
}
