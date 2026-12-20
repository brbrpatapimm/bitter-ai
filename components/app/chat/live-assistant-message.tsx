"use client";

import * as React from "react";
import { type Components } from "react-markdown";
import { motion } from "motion/react";
import { Loader2 } from "lucide-react";
import { ReasoningIndicator } from "@/components/ui/reasoning-indicator";
import { ToolCallTimeline, type ToolCall as WingoToolCall } from "@/components/ui/tool-call-timeline";
import { AgentPlanCard } from "@/components/app/agent-plan-card";
import { PlanApprovalCard } from "@/components/app/plan-approval-card";
import { ResearchSourcesCard, VaneSearchingLiveCard } from "@/components/app/research-sources-card";
import { SubagentGroupCard } from "@/components/app/subagent-group-card";
import { VisualDiffCard } from "@/components/app/visual-diff-card";
import { UiReferenceChatCard } from "@/components/app/ui-reference-preview";
import { SmoothStreamingMarkdown } from "@/components/app/smooth-streaming-markdown";
import { springs } from "@/lib/motion";
import type {
  ImagePreviewItem,
  LiveUpdateItem,
  ResearchSourcesItem,
  UiReferenceShowcaseItem,
  VisualDiffItem,
} from "@/lib/types";
import type { ChatPaneProps } from "./chat-types";
import type { ChatScrollState } from "./use-chat-scroll";
import type { CommandRequest } from "@/lib/types";
import { MemoizedMarkdown } from "./message-markdown";
import { ImagePreviewCard } from "./image-preview-card";

const BITTER_REASONING_LABELS = {
  thinking: "Thinking",
  thought: (d: string) => `Thought ${d}`,
  thoughtBriefly: "Thought briefly",
  stopped: (d: string) => `Stopped · ${d}`,
  show: "Show",
  hide: "Hide",
};

const BITTER_TOOL_TIMELINE_LABELS = {
  summary: (n: number) => `${n} automated ${n === 1 ? "step" : "steps"}`,
  progress: (d: number, t: number) => `${d} of ${t} completed`,
  running: (title: string) => `${title}...`,
  input: "Input",
  output: "Output",
  error: "Error",
  logs: "Logs",
  approve: "Allow",
  reject: "Deny",
  retry: "Retry",
  showDetails: "Expand all",
  hideDetails: "Collapse all",
  empty: "No activity yet",
};

function formatLiveCommand(item: CommandRequest): WingoToolCall {
  return {
    id: `tool_${item.id}`,
    name: "run_command",
    title: item.command,
    status: item.status === "executed"
      ? item.exitCode === 0 || item.exitCode === undefined ? "complete" : "error"
      : item.status === "denied" ? "canceled" : "running",
    input: { command: item.command },
    output: item.output,
    error: item.status === "denied"
      ? item.reason || "Command blocked"
      : item.exitCode && item.exitCode !== 0 ? `Exit code ${item.exitCode}` : undefined,
  };
}

export function LiveAssistantMessage({ props, scroll, markdownComponents }: {
  props: ChatPaneProps;
  scroll: ChatScrollState;
  markdownComponents: Components;
}) {
  const {
    streamingTools, streamingText, streamingStatus, streamingPlan, streamingSubagents, streamingSteps,
    activeUiReferenceId, onOpenUiReference,
  } = props;
  const { msgRefs, streamStartedAt, handleLiveRevealedLength, handleStreamRevealProgress } = scroll;

  const liveWingoToolCalls = React.useMemo<WingoToolCall[]>(() => {
    const out: WingoToolCall[] = streamingSteps.map((st) => ({
      id: st.id,
      name: st.name,
      title: st.detail ? `${st.label} · ${st.detail}` : st.label,
      status: "complete",
    }));

    for (const item of streamingTools) {
      if (
        item.kind === "plan" ||
        item.kind === "plan_approval" ||
        item.kind === "subagent_group" ||
        item.kind === "image_preview" ||
        item.kind === "visual_diff" ||
        item.kind === "skills_used" ||
        item.kind === "ask_user" ||
        item.kind === "research_sources" ||
        item.kind === "follow_up_chips" ||
        item.kind === "ui_references" ||
        item.kind === "live_update" ||
        item.kind === "turn_outcome"
      )
        continue;
      if (item.kind === "write_file") {
        out.push({
          id: `tool_${item.id}`,
          name: "write_file",
          title: `Writing ${item.path}`,
          status: item.status === "applied" ? "complete" : "running",
          input: { path: item.path },
        });
      } else if (item.kind === "run_command") {
        out.push(formatLiveCommand(item));
      }
    }
    return out;
  }, [streamingSteps, streamingTools]);

  return (
    <motion.div
      ref={(el) => {
        if (el) msgRefs.current.set("__streaming__", el);
        else msgRefs.current.delete("__streaming__");
      }}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={springs.smooth}
      className="min-w-0 max-w-full space-y-3"
    >
      {/* 01 · Pure Seamless Live Update Lead (appears immediately above untouched Zenitsu Thinking + steps) */}
      {streamingTools
        .filter(
          (item): item is LiveUpdateItem =>
            item.kind === "live_update" && item.phase !== "progress"
        )
        .map((item) => (
          <div
            key={item.id}
            data-live-update="lead"
            className="min-w-0 max-w-full"
          >
            <MemoizedMarkdown content={item.text} components={markdownComponents} />
          </div>
        ))}

      {/* Minimalist Zenitsu Avatar + Quiet "Thinking · 1s" Indicator (zero duplicate steps/timer) */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/80 bg-[#0F0F11]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/splash/ronin-start.jpg"
            alt=""
            width={28}
            height={28}
            className="size-7 object-contain mix-blend-lighten"
          />
        </span>
        <ReasoningIndicator
          streaming={!streamingText}
          startedAt={streamStartedAt ?? undefined}
          showIcon={false}
          tone="neutral"
          shimmer
          size="sm"
          className="shrink-0"
          classNames={{
            label: "overflow-visible text-clip whitespace-nowrap pr-2",
          }}
          labels={BITTER_REASONING_LABELS}
        />
        {streamingStatus &&
          !/\b(vane|deep research|searching web|researching)\b/i.test(streamingStatus) && (
            <span className="inline-flex min-w-0 max-w-[360px] items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 text-[11px] text-text-secondary">
              <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
              <span className="truncate">{streamingStatus}</span>
            </span>
          )}
      </div>

      {/* 01 · Quiet Signal Card (Live Vane Searching State) */}
      {streamingStatus &&
        /\b(vane|deep research|searching web|researching)\b/i.test(streamingStatus) && (
          <VaneSearchingLiveCard status={streamingStatus} />
        )}

      {/* Live Agent Task Checklist (appears right after thinking for multi-step fixes & builds) */}
      {streamingPlan.length > 0 && (
        <AgentPlanCard steps={streamingPlan} />
      )}

      {/* Live Parallel Sub-Agents Card */}
      {streamingSubagents.map((grp) => (
        <SubagentGroupCard
          key={grp.id}
          agents={grp.agents}
          autoSpawned={grp.autoSpawned}
        />
      ))}

      {/* Wingo UI ToolCallTimeline for live auto-executed steps & commands */}
      {liveWingoToolCalls.length > 0 && (
        <ToolCallTimeline
          variant="inline"
          size="sm"
          tone="neutral"
          calls={liveWingoToolCalls}
          labels={BITTER_TOOL_TIMELINE_LABELS}
        />
      )}

      {/* Live Captured Screenshots / Inspected Images */}
      {streamingTools
        .filter((item): item is ImagePreviewItem => item.kind === "image_preview")
        .map((item) => (
          <ImagePreviewCard key={item.id} item={item} />
        ))}

      {/* Live Visual Diff Comparisons */}
      {streamingTools
        .filter((item): item is VisualDiffItem => item.kind === "visual_diff")
        .map((item) => (
          <VisualDiffCard key={item.id} item={item} />
        ))}

      {/* Live Interactive UI/UX Reference Showcases */}
      {streamingTools
        .filter(
          (item): item is UiReferenceShowcaseItem => item.kind === "ui_references"
        )
        .map((item) => (
          <UiReferenceChatCard
            key={item.id}
            item={item}
            isActiveInPanel={activeUiReferenceId === item.id}
            onOpenPreview={(target) => onOpenUiReference?.(target)}
          />
        ))}

      {/* Live Bitter Deep Research Sources */}
      {streamingTools
        .filter(
          (item): item is ResearchSourcesItem => item.kind === "research_sources"
        )
        .map((item) => (
          <ResearchSourcesCard
            key={item.id}
            item={item}
            reportMarkdown={streamingText || undefined}
          />
        ))}

      {/* 01 · Pure Seamless Interleaved Live Update Progress (below untouched automated steps) */}
      {streamingTools
        .filter(
          (item): item is LiveUpdateItem =>
            item.kind === "live_update" && item.phase === "progress"
        )
        .map((item) => (
          <div
            key={item.id}
            data-live-update="progress"
            className="min-w-0 max-w-full text-foreground/85"
          >
            <MemoizedMarkdown content={item.text} components={markdownComponents} />
          </div>
        ))}

      {streamingText &&
        !streamingTools.some(
          (item) =>
            item.kind === "plan_approval" &&
            Boolean(item.title) &&
            (Boolean(item.summary) || (item.steps?.length ?? 0) > 0)
        ) && (
          <div data-assistant-reply="true" className="min-w-0 max-w-full">
            <SmoothStreamingMarkdown
              text={streamingText}
              streaming={true}
              onRevealedLengthChange={handleLiveRevealedLength}
              onProgress={handleStreamRevealProgress}
              components={markdownComponents}
            />
          </div>
        )}

      {/* Live 03 · Summary + Steps Ghost Plan Card (zero blank gap before DB commit) */}
      {streamingTools
        .filter((item) => item.kind === "plan_approval")
        .map((item) => (
          <PlanApprovalCard
            key={item.id}
            item={item}
            isStreaming={true}
            onApprove={() => {}}
          />
        ))}
    </motion.div>
  );
}
