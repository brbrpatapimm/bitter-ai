"use client";

import * as React from "react";
import { type Components } from "react-markdown";
import { AgentPlanCard } from "@/components/app/agent-plan-card";
import { PlanApprovalCard } from "@/components/app/plan-approval-card";
import { ResearchSourcesCard } from "@/components/app/research-sources-card";
import { SubagentGroupCard } from "@/components/app/subagent-group-card";
import { VisualDiffCard } from "@/components/app/visual-diff-card";
import { UiReferenceChatCard } from "@/components/app/ui-reference-preview";
import { SmoothStreamingMarkdown } from "@/components/app/smooth-streaming-markdown";
import type {
  AgentToolItem,
  CommandRequest,
  FileProposal,
  ImagePreviewItem,
  LiveUpdateItem,
  MessageData,
  ResearchSourcesItem,
  UiReferenceShowcaseItem,
  VisualDiffItem,
} from "@/lib/types";
import type { MessageActionHandlers } from "./chat-types";
import { MemoizedMarkdown } from "./message-markdown";
import { ImagePreviewCard } from "./image-preview-card";
import { CommandCard, ProposalCard } from "./message-tool-cards";

interface AssistantMessageBodyProps {
  msg: MessageData;
  tools: AgentToolItem[];
  markdownComponents: Components;
  activeUiReferenceId?: string | null;
  isStreaming: boolean;
  latestStreamedMsgId: string | null;
  finishedRevealIds: Record<string, boolean>;
  streamRevealedLenRef: React.RefObject<number>;
  handleStreamRevealProgress: () => void;
  setFinishedRevealIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  runningCommand: boolean;
  msgHandlersRef: React.RefObject<MessageActionHandlers>;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function AssistantMessageBody({
  msg, tools, markdownComponents, activeUiReferenceId, isStreaming, latestStreamedMsgId,
  finishedRevealIds, streamRevealedLenRef, handleStreamRevealProgress, setFinishedRevealIds,
  runningCommand, msgHandlersRef, composerRef,
}: AssistantMessageBodyProps) {
  return (
    <>
      {/* 01 · Pure Seamless Live Update Lead (above untouched step-by-step & automated steps) */}
      {tools
        .filter(
          (item): item is LiveUpdateItem =>
            item.kind === "live_update" &&
            item.phase !== "progress" &&
            item.text.trim() !== (msg.content || "").trim()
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

      {tools
        .filter((item) => item.kind === "plan")
        .map((item) => (
          <AgentPlanCard key={item.id} steps={item.steps} />
        ))}

      {tools
        .filter((item) => item.kind === "subagent_group")
        .map((item) => (
          <SubagentGroupCard
            key={item.id}
            agents={item.agents}
            autoSpawned={item.autoSpawned}
          />
        ))}

      {tools
        .filter((item): item is ImagePreviewItem => item.kind === "image_preview")
        .map((item) => (
          <ImagePreviewCard key={item.id} item={item} />
        ))}

      {tools
        .filter((item): item is VisualDiffItem => item.kind === "visual_diff")
        .map((item) => (
          <VisualDiffCard key={item.id} item={item} />
        ))}

      {tools
        .filter(
          (item): item is UiReferenceShowcaseItem => item.kind === "ui_references"
        )
        .map((item) => (
          <UiReferenceChatCard
            key={item.id}
            item={item}
            isActiveInPanel={activeUiReferenceId === item.id}
            onOpenPreview={(target) => msgHandlersRef.current.onOpenUiReference?.(target)}
          />
        ))}

      {tools
        .filter(
          (item): item is ResearchSourcesItem => item.kind === "research_sources"
        )
        .map((item) => (
          <ResearchSourcesCard
            key={item.id}
            item={item}
            reportMarkdown={msg.content || undefined}
            onSelectFollowUp={
              !isStreaming ? (q) => void msgHandlersRef.current.onSendMessage(q) : undefined
            }
          />
        ))}

      {/* 01 · Pure Seamless Interleaved Live Update Progress (below steps, above final reply) */}
      {tools
        .filter(
          (item): item is LiveUpdateItem =>
            item.kind === "live_update" &&
            item.phase === "progress" &&
            item.text.trim() !== (msg.content || "").trim()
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

      {msg.content &&
        !tools.some(
          (item) =>
            item.kind === "plan_approval" &&
            Boolean(item.title) &&
            (Boolean(item.summary) || (item.steps?.length ?? 0) > 0)
        ) && (
          <div data-assistant-reply="true" className="min-w-0 max-w-full">
            {msg.id === latestStreamedMsgId &&
              !finishedRevealIds[msg.id] &&
              streamRevealedLenRef.current < Math.max(0, msg.content.length - 80) ? (
              <SmoothStreamingMarkdown
                text={msg.content}
                streaming={false}
                initialRevealedLengthRef={streamRevealedLenRef}
                onProgress={handleStreamRevealProgress}
                onComplete={() =>
                  setFinishedRevealIds((prev) => ({ ...prev, [msg.id]: true }))
                }
                components={markdownComponents}
              />
            ) : (
              <MemoizedMarkdown content={msg.content} components={markdownComponents} />
            )}
          </div>
        )}

      {tools
        .filter(
          (item): item is FileProposal | CommandRequest =>
            (item.kind === "write_file" || item.kind === "run_command") &&
            item.status === "pending"
        )
        .map((item) =>
          item.kind === "write_file" ? (
            <ProposalCard
              key={item.id}
              proposal={item}
              onApply={() => msgHandlersRef.current.onProposalAction(msg.id, item.id, "apply")}
              onReject={() => msgHandlersRef.current.onProposalAction(msg.id, item.id, "reject")}
              onInspect={() => msgHandlersRef.current.onInspectProposal(item, msg.id)}
            />
          ) : (
            <CommandCard
              key={item.id}
              req={item}
              running={runningCommand}
              onRun={() => msgHandlersRef.current.onCommandAction(msg.id, item, false)}
              onDeny={() => msgHandlersRef.current.onCommandAction(msg.id, item, true)}
            />
          )
        )}

      {tools
        .filter((item) => item.kind === "plan_approval")
        .map((item) => (
          <PlanApprovalCard
            key={item.id}
            item={item}
            isStreaming={isStreaming}
            onApprove={() => msgHandlersRef.current.onApprovePlan(msg.id)}
            onEdit={() => {
              msgHandlersRef.current.onChangeExecutionMode("plan");
              composerRef.current?.focus();
            }}
          />
        ))}
    </>
  );
}
