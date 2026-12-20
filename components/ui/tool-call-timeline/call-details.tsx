"use client";

import { memo, useMemo, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { CodeBlock } from "@/components/ui/code-block";
import { CopyButton } from "@/components/ui/copy-button";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import type { ToolCall, ToolCallStatus } from "@/lib/ai-chat";
import { cn } from "@/lib/utils";
import {
  EYEBROW,
  SIZE_STYLES,
  WRAP_CODE,
  type CodeView,
  type RowSettings,
  type ToolCallTimelineLabels,
  type ToolCallTimelineSize,
} from "./types";
import { toCode } from "./helpers";

function Section({
  slot,
  label,
  className,
  children,
}: {
  slot: "input" | "output" | "error" | "logs";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div data-slot={`tool-call-timeline-${slot}`} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className={EYEBROW}>{label}</span>
      {children}
    </div>
  );
}

function Code({ view, label, size, accent }: { view: CodeView; label: string; size: ToolCallTimelineSize; accent?: string }) {
  return (
    <CodeBlock
      code={view.code}
      language={view.language}
      filename={label}
      accent={accent}
      showHeader={false}
      showLineNumbers={false}
      className={cn(
        "rounded-xl [&_[data-slot=code-block-viewport]]:max-h-(--tool-call-code-max)",
        SIZE_STYLES[size].code,
        view.language === "text" && WRAP_CODE
      )}
    />
  );
}

function Logs({ lines, labels, className }: { lines: string[]; labels: ToolCallTimelineLabels; className?: string }) {
  const { scrollRef, contentRef } = useStickToBottom<HTMLDivElement>({ initial: "instant" });
  return (
    <div className="relative">
      <div
        ref={scrollRef}
        role="region"
        aria-label={labels.logs}
        tabIndex={0}
        className={cn(
          "max-h-40 overflow-y-auto overscroll-contain rounded-xl bg-foreground/5 p-3 pe-11 font-mono text-[12px] leading-5 text-muted-foreground outline-hidden [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-ring/50",
          className
        )}
      >
        <div ref={contentRef}>
          {lines.map((line, index) => (
            <div key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line}</div>
          ))}
        </div>
      </div>
      <CopyButton
        value={() => lines.join("\n")}
        size="sm"
        copyLabel={labels.copy}
        copiedLabel={labels.copied}
        className="absolute end-1.5 top-1.5"
      />
    </div>
  );
}

function PayloadSection({
  slot,
  label,
  className,
  show,
  view,
  custom,
  size,
  accent,
}: {
  slot: "input" | "output";
  label: string;
  className?: string;
  show: boolean;
  view: CodeView | null;
  custom: ReactNode | undefined;
  size: ToolCallTimelineSize;
  accent?: string;
}) {
  if (!show || !view || custom === null || custom === false) return null;
  return (
    <Section slot={slot} label={label} className={className}>
      {custom !== undefined ? custom : <Code view={view} label={label} size={size} accent={accent} />}
    </Section>
  );
}

export const CallDetails = memo(function ToolCallDetails({
  call,
  status,
  size,
  settings,
}: {
  call: ToolCall;
  status: ToolCallStatus;
  size: ToolCallTimelineSize;
  settings: RowSettings;
}) {
  const { labels, classNames } = settings;
  const inputView = useMemo(() => (call.input === undefined ? null : toCode(call.input)), [call.input]);
  const outputView = useMemo(() => (call.output === undefined ? null : toCode(call.output)), [call.output]);
  const customInput = settings.showInput && inputView && settings.renderInput ? settings.renderInput(call) : undefined;
  const customOutput = settings.showOutput && outputView && settings.renderOutput ? settings.renderOutput(call) : undefined;

  return (
    <div data-slot="tool-call-timeline-details" className={cn("flex min-w-0 flex-col gap-3 pt-0.5 pb-3 ps-1.5", classNames.details)}>
      {call.description ? (
        <p data-slot="tool-call-timeline-description" className={cn("text-[13px] leading-5 text-muted-foreground", classNames.description)}>
          {call.description}
        </p>
      ) : null}
      <PayloadSection
        slot="input" label={labels.input} className={classNames.input}
        show={settings.showInput} view={inputView} custom={customInput} size={size} accent={settings.codeAccent}
      />
      <PayloadSection
        slot="output" label={labels.output} className={classNames.output}
        show={settings.showOutput} view={outputView} custom={customOutput} size={size} accent={settings.codeAccent}
      />
      {status === "error" && call.error ? (
        <Section slot="error" label={labels.error} className={classNames.error}>
          <div className="flex items-start gap-2 rounded-xl bg-destructive-soft px-3 py-2 text-[13px] leading-5 text-destructive-soft-foreground [overflow-wrap:anywhere]">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">{call.error}</span>
          </div>
        </Section>
      ) : null}
      {call.logs?.length ? (
        <Section slot="logs" label={labels.logs}>
          <Logs lines={call.logs} labels={labels} className={classNames.logs} />
        </Section>
      ) : null}
    </div>
  );
});
