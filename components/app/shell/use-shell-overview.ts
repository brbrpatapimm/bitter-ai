import * as React from "react";
import { type PendingProposalItem } from "@/components/app/right-panel";
import { buildPathDisplay, type OverviewModifiedFile, type OverviewSubagentItem, type OverviewUploadItem } from "@/components/app/overview-panel";
import { buildAgentActivitySummary } from "@/components/app/overview/activity-summary";
import type { AgentToolItem, SubagentGroupItem } from "@/lib/types";

import type { useConversationsState } from "./use-conversations-state";
import type { useChatStreamState } from "./use-chat-stream-state";

interface ShellOverviewOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "messages" | "conversations">;
  stream: Pick<
    ReturnType<typeof useChatStreamState>,
    | "streamingTools"
    | "streamingSteps"
    | "streamingStatus"
    | "streamingSubagents"
    | "otherConvRunningSubagentsSig"
    | "streamsByConvRef"
    | "currentStreamKey"
    | "isStreaming"
    | "isStopping"
    | "streamingConvId"
    | "activeModelUsed"
    | "fallbackFrom"
  >;
}

export function useShellOverview({
  conversation,
  stream,
}: ShellOverviewOptions) {
  const { messages, conversations } = conversation;
  const {
    streamingTools,
    streamingSteps,
    streamingStatus,
    streamingSubagents,
    otherConvRunningSubagentsSig,
    streamsByConvRef,
    currentStreamKey,
    isStreaming,
    isStopping,
    streamingConvId,
    activeModelUsed,
    fallbackFrom,
  } = stream;

  const proposals: PendingProposalItem[] = React.useMemo(() => {
    const items: PendingProposalItem[] = [];
    for (const m of messages) {
      if (!Array.isArray(m.tool_calls)) continue;
      for (const tc of m.tool_calls) {
        if (tc.kind === "write_file") {
          items.push({ messageId: m.id, proposal: tc });
        }
      }
    }
    return items;
  }, [messages]);

  const pendingProposalsCount = proposals.filter(
    (p) => p.proposal.status === "pending"
  ).length;

  const sessionOverview = React.useMemo(() => {
    const fileMap = new Map<string, OverviewModifiedFile>();
    const uploads: OverviewUploadItem[] = [];
    const skillMap = new Map<string, import("@/lib/types").SkillUsedEntry>();
    const subagentMap = new Map<string, OverviewSubagentItem>();

    const absorbSubagentGroup = (
      grp: SubagentGroupItem,
      conversationTitle?: string,
      onlyRunning = false
    ) => {
      if (!Array.isArray(grp.agents)) return;
      for (const ag of grp.agents) {
        if (!ag?.id) continue;
        if (onlyRunning && ag.status !== "running") continue;
        subagentMap.set(ag.id, {
          id: ag.id,
          role: ag.role,
          prompt: ag.prompt,
          status: ag.status,
          summary: ag.summary,
          stepsCount: ag.stepsCount ?? 0,
          durationMs: ag.durationMs,
          autoSpawned: grp.autoSpawned,
          ...(conversationTitle ? { conversationTitle } : {}),
        });
      }
    };

    const collectTools = (items: AgentToolItem[] | null | undefined) => {
      if (!Array.isArray(items)) return;
      for (const tc of items) {
        if (tc.kind === "write_file") {
          const { name, dir } = buildPathDisplay(tc.path);
          fileMap.set(tc.path, { path: tc.path, name, dir, status: tc.status });
        } else if (tc.kind === "image_preview") {
          uploads.push({
            id: tc.id,
            name: tc.title,
            kind: "image",
            subtitle: tc.subtitle,
          });
        } else if (tc.kind === "skills_used") {
          for (const sk of tc.skills) {
            skillMap.set(sk.slug, sk);
          }
        } else if (tc.kind === "subagent_group") {
          absorbSubagentGroup(tc);
        }
      }
    };

    for (const m of messages) {
      if (Array.isArray(m.attachments)) {
        for (const att of m.attachments) {
          uploads.push({
            id: att.id,
            name: att.name,
            kind: att.kind,
          });
        }
      }
      collectTools(m.tool_calls);
    }
    collectTools(streamingTools);

    // Live sub-agents in the currently viewed conversation (highest priority)
    for (const grp of streamingSubagents) {
      absorbSubagentGroup(grp);
    }

    // Live running sub-agents from any other concurrent background conversations
    if (otherConvRunningSubagentsSig) {
      for (const [streamKey, streamState] of Object.entries(streamsByConvRef.current)) {
        if (streamKey === currentStreamKey) continue;
        if (!Array.isArray(streamState.subagents) || streamState.subagents.length === 0) continue;
        const convTitle =
          conversations.find((c) => c.id === streamKey)?.title || "Background chat";
        for (const grp of streamState.subagents) {
          absorbSubagentGroup(grp, convTitle, true);
        }
      }
    }

    // Running sub-agents always first, followed by most recent finished/failed ones
    const allSubagents = Array.from(subagentMap.values()).reverse();
    const sortedSubagents = [
      ...allSubagents.filter((a) => a.status === "running"),
      ...allSubagents.filter((a) => a.status !== "running"),
    ];

    return {
      modifiedFiles: Array.from(fileMap.values()).reverse(),
      uploads: uploads.reverse(),
      skillsUsed: Array.from(skillMap.values()),
      subagents: sortedSubagents,
    };
  }, [
    messages,
    streamingTools,
    streamingSubagents,
    otherConvRunningSubagentsSig,
    currentStreamKey,
    streamsByConvRef,
    conversations,
  ]);

  const allUiReferences = React.useMemo(() => {
    const out: import("@/lib/types").UiReferenceShowcaseItem[] = [];
    const seen = new Set<string>();
    const absorb = (items: unknown) => {
      if (!Array.isArray(items)) return;
      for (const it of items) {
        const rec = it as import("@/lib/types").UiReferenceShowcaseItem | null;
        if (rec && rec.kind === "ui_references" && rec.id && !seen.has(rec.id)) {
          seen.add(rec.id);
          out.push(rec);
        }
      }
    };
    for (const m of messages) absorb(m.tool_calls);
    absorb(streamingTools);
    return out;
  }, [messages, streamingTools]);

  const isStreamingThisConv =
    isStreaming && (!streamingConvId || streamingConvId === currentStreamKey);

  const activity = React.useMemo(
    () =>
      buildAgentActivitySummary({
        messages,
        streamingTools,
        streamingSteps,
        streamingStatus,
        isStreamingThisConv,
        isStopping,
        activeModelUsed,
        fallbackFrom,
      }),
    [
      messages,
      streamingTools,
      streamingSteps,
      streamingStatus,
      isStreamingThisConv,
      isStopping,
      activeModelUsed,
      fallbackFrom,
    ]
  );

  return {
    proposals,
    pendingProposalsCount,
    sessionOverview,
    activity,
    allUiReferences,
  };
}
