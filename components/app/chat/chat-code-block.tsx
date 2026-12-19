"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import { VisualFlowCanvas } from "@/components/app/visual-flow-canvas";
import { parseVisualFlowBlock } from "@/lib/visual-flow-parser";
import { getFileExtensionBadge } from "./file-extension-badge";

export function CodeBlock({
  className,
  children,
  onAskAboutNode,
}: {
  className?: string;
  children?: React.ReactNode;
  onAskAboutNode?: (snippet: string) => void;
}) {
  const code = String(children ?? "").replace(/\n$/, "");
  const isInline = !className && !code.includes("\n");
  const lang = className?.replace("language-", "") || "";
  const visualGraph = React.useMemo(
    () => (isInline ? null : parseVisualFlowBlock(code, lang)),
    [isInline, code, lang]
  );

  if (isInline) {
    const trimmedCode = code.trim();
    const isSingleFileToken =
      trimmedCode.length > 0 &&
      trimmedCode.length <= 160 &&
      !/\s/.test(trimmedCode) &&
      !trimmedCode.startsWith("/") &&
      !trimmedCode.startsWith("http");
    const fileBadge = isSingleFileToken ? getFileExtensionBadge(trimmedCode) : null;

    if (fileBadge) {
      return (
        <code className="inline-flex max-w-full items-baseline gap-1 rounded-[5px] border border-border bg-secondary/70 px-1.5 py-[1px] font-mono text-[12px] font-medium text-foreground break-words [overflow-wrap:anywhere] whitespace-pre-wrap">
          <span className={cn("text-[9.5px] font-bold tracking-tight select-none", fileBadge.colorClass)}>
            {fileBadge.label}
          </span>
          <span>{children}</span>
        </code>
      );
    }

    if (/^\+\d+$/.test(trimmedCode)) {
      return (
        <code className="max-w-full rounded-[5px] border border-emerald-500/25 bg-emerald-500/[0.1] px-1.5 py-[1px] font-mono text-[12px] font-medium text-emerald-700 dark:text-emerald-400">
          {children}
        </code>
      );
    }

    if (/^-\d+$/.test(trimmedCode)) {
      return (
        <code className="max-w-full rounded-[5px] border border-rose-500/25 bg-rose-500/[0.1] px-1.5 py-[1px] font-mono text-[12px] font-medium text-rose-700 dark:text-rose-400">
          {children}
        </code>
      );
    }

    return (
      <code className="max-w-full rounded-[5px] border border-[#856E38]/20 bg-[#856E38]/[0.08] px-1.5 py-[1px] font-mono text-[12.5px] text-[#856E38] break-words whitespace-pre-wrap dark:border-[#D6C79C]/[0.16] dark:bg-[#D6C79C]/[0.075] dark:text-[#D6C79C]">
        {children}
      </code>
    );
  }

  if (visualGraph) {
    return (
      <VisualFlowCanvas
        graph={visualGraph}
        rawCode={code}
        lang={lang || "diagram"}
        onAskAboutNode={onAskAboutNode}
      />
    );
  }

  const displayLang = lang || "code";

  return (
    <div className="my-3 max-w-full overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex h-8 items-center justify-between border-b border-border bg-secondary/40 px-3 text-xs text-muted-foreground">
        <span className="truncate font-mono">{displayLang}</span>
        <CopyButton
          value={code}
          variant="ghost"
          size="sm"
          copyLabel="Copy code"
          copiedLabel="Copied"
          successTone="neutral"
          className="h-6 px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          Copy
        </CopyButton>
      </div>
      <pre className="max-w-full overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}
