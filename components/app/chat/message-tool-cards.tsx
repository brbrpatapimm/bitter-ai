"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronRight,
  FileCode2,
  Loader2,
  Play,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { presets } from "@/lib/motion";
import type { CommandRequest, FileProposal } from "@/lib/types";
import { countDiffStats } from "./chat-helpers";

export function ProposalCard({
  proposal,
  onApply,
  onReject,
  onInspect,
}: {
  proposal: FileProposal;
  onApply: () => void;
  onReject: () => void;
  onInspect: () => void;
}) {
  const [expanded, setExpanded] = React.useState(proposal.status === "pending");
  const stats = React.useMemo(
    () => countDiffStats(proposal.originalContent, proposal.proposedContent),
    [proposal.originalContent, proposal.proposedContent]
  );

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 stroke-[1.5] text-muted-foreground transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)]",
              expanded && "rotate-90"
            )}
          />
          <FileCode2 className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
          <span className="truncate font-mono text-foreground">{proposal.path}</span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span className="text-positive">+{stats.added}</span>
            <span className="text-destructive">-{stats.removed}</span>
          </span>
        </button>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onInspect}
          >
            Open Diff
          </Button>

          {proposal.status === "pending" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onReject}
              >
                Reject
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={onApply}
              >
                Apply
              </Button>
            </>
          ) : (
            <Badge
              variant={proposal.status === "applied" ? "secondary" : "outline"}
              className="capitalize"
            >
              {proposal.status === "applied" ? "Applied" : "Rejected"}
            </Badge>
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && stats.previewLines.length > 0 && (
          <motion.div
            {...presets.collapse}
            className="overflow-hidden border-t border-border bg-background/60"
          >
            <div className="overflow-x-auto py-2 font-mono text-[11px] leading-relaxed">
              {stats.previewLines.map((ln, idx) => (
                <div
                  key={idx}
                  className={cn(
                    "px-3.5 py-0.5 whitespace-pre",
                    ln.type === "add" && "bg-positive/10 text-positive",
                    ln.type === "del" && "bg-destructive/10 text-destructive",
                    ln.type === "ctx" && "text-muted-foreground"
                  )}
                >
                  <span className="mr-2 inline-block w-3 select-none opacity-70">
                    {ln.type === "add" ? "+" : ln.type === "del" ? "-" : " "}
                  </span>
                  {ln.text}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function CommandCard({
  req,
  running,
  onRun,
  onDeny,
}: {
  req: CommandRequest;
  running: boolean;
  onRun: () => void;
  onDeny: () => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <TerminalIcon className="mt-0.5 size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
          <code className="break-all whitespace-pre-wrap font-mono text-foreground">{req.command}</code>
        </div>

        <div className="flex items-center gap-1.5">
          {req.status === "pending" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={running}
                onClick={onDeny}
              >
                <X className="size-3.5" />
                <span>Deny</span>
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!req.allowed || running}
                onClick={onRun}
              >
                {running ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                <span>Run</span>
              </Button>
            </>
          ) : (
            <Badge
              variant="outline"
              className={cn(
                req.status === "executed" && req.exitCode === 0 && "text-positive",
                req.status === "executed" &&
                  req.exitCode !== undefined &&
                  req.exitCode !== 0 &&
                  "text-destructive"
              )}
            >
              {req.status === "denied"
                ? "Denied"
                : req.exitCode !== undefined
                  ? `Done · exit ${req.exitCode}`
                  : "Done"}
            </Badge>
          )}
        </div>
      </div>

      {!req.allowed && req.reason && (
        <p className="border-t border-border px-3.5 py-2 text-xs text-destructive">
          {req.reason}
        </p>
      )}
      {req.output && (
        <pre className="max-h-36 overflow-auto border-t border-border bg-background/70 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-text-secondary">
          {req.output}
        </pre>
      )}
    </div>
  );
}
