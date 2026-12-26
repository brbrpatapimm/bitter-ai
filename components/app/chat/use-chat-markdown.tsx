"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { isExternalHttpUrl } from "@/lib/url-citation";
import { CodeBlock } from "./chat-code-block";
import { getFileExtensionBadge } from "./file-extension-badge";
import { groupInlineCitations, InlineUrlPill } from "./markdown-citations";

export function useChatMarkdown(attachQuotedSnippet: (text: string) => void, onOpenFileLink?: (href: string) => void) {
  const markdownComponents = React.useMemo(
    () => ({
      code: ({
        className,
        children,
      }: {
        className?: string;
        children?: React.ReactNode;
      }) => (
        <CodeBlock className={className} onAskAboutNode={attachQuotedSnippet}>
          {children}
        </CodeBlock>
      ),
      a: ({
        href,
        children,
      }: {
        href?: string;
        children?: React.ReactNode;
      }) => {
        const hrefStr = typeof href === "string" ? href : "";
        const labelStr = typeof children === "string" ? children : "";
        const isFileProtocol = hrefStr.startsWith("file://");
        const isRelativeFileLink =
          Boolean(hrefStr) &&
          !/^[a-z][a-z0-9+.-]*:/i.test(hrefStr) &&
          !hrefStr.startsWith("#") &&
          !hrefStr.startsWith("//");
        const badge = getFileExtensionBadge(labelStr || hrefStr);
        const isFileLink = isFileProtocol || (isRelativeFileLink && Boolean(badge));

        if (isFileLink || badge) {
          return (
            <a
              href={hrefStr || undefined}
              target={isFileLink ? undefined : "_blank"}
              rel={isFileLink ? undefined : "noopener noreferrer"}
              onClick={
                isFileLink && onOpenFileLink
                  ? (e) => {
                      e.preventDefault();
                      onOpenFileLink(hrefStr);
                    }
                  : undefined
              }
              className="bitter-file-link inline-flex items-baseline gap-1 font-medium text-[#4366A8] dark:text-[#96B4E3]"
            >
              {badge && (
                <span
                  className={cn(
                    "font-mono text-[9.5px] font-bold tracking-tight select-none",
                    badge.colorClass
                  )}
                >
                  {badge.label}
                </span>
              )}
              <span>{children}</span>
            </a>
          );
        }

        if (isExternalHttpUrl(hrefStr)) {
          return <InlineUrlPill href={hrefStr} text={labelStr} />;
        }

        return (
          <a
            href={hrefStr || undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#4366A8] underline decoration-[#4366A8]/30 underline-offset-3 hover:decoration-[#4366A8] dark:text-[#96B4E3] dark:decoration-[#96B4E3]/35 dark:hover:decoration-[#96B4E3]"
          >
            {children}
          </a>
        );
      },
      img: ({
        src,
        alt,
      }: {
        src?: string | Blob;
        alt?: string;
      }) => {
        const srcStr = typeof src === "string" ? src.trim() : "";
        // Block automatic external HTTP(S) image loads in Markdown to prevent zero-click data exfiltration
        if (!srcStr || isExternalHttpUrl(srcStr) || /^\/\//.test(srcStr)) {
          return srcStr && isExternalHttpUrl(srcStr) ? (
            <InlineUrlPill href={srcStr} text={alt || "External image"} />
          ) : (
            <span className="text-xs text-muted-foreground">[{alt || "Image"}]</span>
          );
        }
        return (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={srcStr}
            alt={alt || ""}
            className="my-2 max-h-80 max-w-full rounded-lg border border-border object-contain"
          />
        );
      },
      table: ({ children }: { children?: React.ReactNode }) => (
        <div className="bitter-table-wrap my-3">
          <table>{children}</table>
        </div>
      ),
      p: ({ children }: { children?: React.ReactNode }) => (
        <p>{groupInlineCitations(children)}</p>
      ),
      li: ({ children }: { children?: React.ReactNode }) => (
        <li>{groupInlineCitations(children)}</li>
      ),
    }),
    [attachQuotedSnippet, onOpenFileLink]
  );
  return markdownComponents;
}
