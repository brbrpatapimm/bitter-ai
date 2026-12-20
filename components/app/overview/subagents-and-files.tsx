"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, FileCode2, Loader2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import type { SkillUsedEntry } from "@/lib/types";
import { formatStatusMeta, type OverviewModifiedFile, type OverviewSubagentItem } from "./types";

function SubagentStatusIcon({ status }: { status: OverviewSubagentItem["status"] }) {
  if (status === "running") return <Loader2 className="size-3.5 animate-spin text-foreground" />;
  if (status === "failed") return <AlertCircle className="size-3.5 text-destructive" />;
  return <CheckCircle2 className="size-3.5 text-muted-foreground" />;
}

export function OverviewSubagentsSection({ subagents }: { subagents: OverviewSubagentItem[] }) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = React.useState(false);
  const runningCount = React.useMemo(() => subagents.filter((a) => a.status === "running").length, [subagents]);

  return (
    <section className="px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <TablerSubtaskIcon className="size-3.5" />
          <span>Sub-agents</span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-1.5 py-0.2 text-[10px] font-medium text-foreground">
              <span className="size-1.5 animate-pulse rounded-full bg-foreground" />
              <span>{runningCount} active</span>
            </span>
          )}
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{subagents.length}</span>
      </div>

      {subagents.length === 0 ? (
        <p className="text-xs text-muted-foreground/75">No active sub-agents in this session.</p>
      ) : (
        <div className="space-y-1.5">
          {(showAll ? subagents : subagents.slice(0, 2)).map((agent) => {
            const isOpen = Boolean(expanded[agent.id]);
            const secs = typeof agent.durationMs === "number" ? `${(agent.durationMs / 1000).toFixed(1)}s` : null;
            return (
              <div
                key={agent.id}
                className={cn(
                  "overflow-hidden rounded-lg border transition-colors",
                  agent.status === "running" ? "border-foreground/25 bg-secondary/45" : "border-border/65 bg-secondary/20"
                )}
              >
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))}
                  className="flex w-full min-w-0 items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-secondary/50"
                >
                  <span className="mt-0.5 shrink-0"><SubagentStatusIcon status={agent.status} /></span>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">{agent.role}</span>
                      {agent.autoSpawned && <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">auto</span>}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">{agent.prompt}</div>
                    {agent.conversationTitle && (
                      <div className="mt-0.5 truncate font-mono text-[10px] text-[#4366A8] dark:text-[#96B4E3]">
                        {agent.conversationTitle}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[10.5px] text-muted-foreground">
                    {agent.status === "running" ? (
                      <span className="font-mono text-[10px] text-foreground">live</span>
                    ) : (
                      secs && <span className="font-mono tabular-nums">{secs}</span>
                    )}
                    {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  </div>
                </button>

                {isOpen && (
                  <div className="space-y-1.5 border-t border-border/60 bg-background/60 px-2.5 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                      <span>Status: {agent.status}</span>
                      {agent.stepsCount > 0 && <span>· {agent.stepsCount} step{agent.stepsCount === 1 ? "" : "s"}</span>}
                      {secs && <span>· {secs}</span>}
                    </div>
                    <p className="text-muted-foreground">
                      <span className="font-medium text-foreground/85">Task:</span> {agent.prompt}
                    </p>
                    {agent.summary && (
                      <div
                        className={cn(
                          "max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/70 bg-card p-2 text-[11px] leading-relaxed",
                          agent.status === "failed" ? "text-destructive" : "text-muted-foreground"
                        )}
                      >
                        {agent.summary}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {subagents.length > 2 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="mt-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
            >
              <span>{showAll ? "Show less" : `See all (${subagents.length})`}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function OverviewModifiedFilesSection({
  modifiedFiles,
  onSelectModifiedFile,
}: {
  modifiedFiles: OverviewModifiedFile[];
  onSelectModifiedFile?: (filePath: string) => void;
}) {
  const [showAll, setShowAll] = React.useState(false);

  return (
    <section className="px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">Modified files</span>
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{modifiedFiles.length}</span>
      </div>

      {modifiedFiles.length === 0 ? (
        <p className="text-xs text-muted-foreground/75">No files edited in this session yet.</p>
      ) : (
        <div className="space-y-1">
          {(showAll ? modifiedFiles : modifiedFiles.slice(0, 2)).map((file) => {
            const statusMeta = formatStatusMeta(file.status);
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onSelectModifiedFile?.(file.path)}
                title={file.path}
                className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-secondary/65"
              >
                <FileCode2 className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="truncate text-xs font-medium text-foreground">{file.name}</div>
                  {file.dir && <div className="truncate font-mono text-[10.5px] text-muted-foreground/80">{file.dir}</div>}
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  <span className={cn("size-1.5 rounded-full", statusMeta.dotClass)} />
                  {statusMeta.label}
                </span>
                <ChevronRight className="size-3 shrink-0 text-muted-foreground/50 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground/70" />
              </button>
            );
          })}
          {modifiedFiles.length > 2 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="mt-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
            >
              <span>{showAll ? "Show less" : `See all (${modifiedFiles.length})`}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function OverviewSkillsSection({ skillsUsed }: { skillsUsed: SkillUsedEntry[] }) {
  if (skillsUsed.length === 0) return null;
  return (
    <section className="px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Sparkles className="size-3" />
          Active skills
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{skillsUsed.length}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {skillsUsed.map((skill) => (
          <span
            key={skill.slug}
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-secondary/40 px-2.5 py-0.5 text-[11px] text-foreground/90"
            title={skill.sourceLabel || skill.slug}
          >
            <span className="truncate font-medium">{skill.name}</span>
            <span className="shrink-0 text-[9.5px] font-medium tracking-wide text-muted-foreground uppercase">
              {skill.mode}
            </span>
          </span>
        ))}
      </div>
    </section>
  );
}
