"use client";

import * as React from "react";
import { GitCompare } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DiffEditorPane } from "@/components/app/monaco-panel";
import { ReviewUndoGroupPanel } from "@/components/app/right-panel/review-undo-group";
import type { PendingProposalItem } from "@/components/app/right-panel/types";

interface RightPanelDiffTabProps {
  proposals: PendingProposalItem[];
  activeProposal: PendingProposalItem | null;
  onSelectProposal: (proposalId: string) => void;
  onProposalAction: (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => Promise<void>;
  onBackToOverview: () => void;
  localCwd?: string | null;
  conversationId?: string | null;
  onRefreshFiles?: () => void;
  undoGroup?: { workspaceRoot: string; groupId: string } | null;
}

export function RightPanelDiffTab({
  proposals,
  activeProposal,
  onSelectProposal,
  onProposalAction,
  onBackToOverview,
  localCwd,
  conversationId,
  onRefreshFiles,
  undoGroup,
}: RightPanelDiffTabProps) {
  const effectiveWorkspaceRoot = undoGroup?.workspaceRoot || localCwd || "";
  const undoGroupNode = effectiveWorkspaceRoot ? (
    <ReviewUndoGroupPanel
      workspaceRoot={effectiveWorkspaceRoot}
      groupId={undoGroup?.groupId ?? null}
      taskId={conversationId ?? null}
      onRefreshFiles={onRefreshFiles}
    />
  ) : null;

  if (proposals.length === 0 || !activeProposal) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {undoGroupNode}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <GitCompare className="size-6 text-muted-foreground/50" />
          <div className="text-xs text-muted-foreground">No pending diffs in this session</div>
          <Button type="button" variant="ghost" size="xs" onClick={onBackToOverview}>
            Back to Overview
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {undoGroupNode}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {proposals.map((item) => {
            const selected = item.proposal.id === activeProposal.proposal.id;
            return (
              <button
                key={item.proposal.id}
                type="button"
                onClick={() => onSelectProposal(item.proposal.id)}
                className={cn(
                  "shrink-0 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors duration-150",
                  selected
                    ? "border-foreground/20 bg-secondary text-foreground"
                    : "border-border/70 text-muted-foreground hover:text-foreground"
                )}
              >
                {item.proposal.path}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {activeProposal.proposal.status === "pending" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() =>
                  onProposalAction(activeProposal.messageId, activeProposal.proposal.id, "reject")
                }
              >
                Reject
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() =>
                  onProposalAction(activeProposal.messageId, activeProposal.proposal.id, "apply")
                }
              >
                Apply
              </Button>
            </>
          ) : (
            <Badge variant="outline" className="capitalize">
              {activeProposal.proposal.status === "applied" ? "Applied" : "Rejected"}
            </Badge>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <DiffEditorPane
          path={activeProposal.proposal.path}
          original={activeProposal.proposal.originalContent}
          modified={activeProposal.proposal.proposedContent}
        />
      </div>
    </div>
  );
}
