"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import type { SkillUsedEntry } from "@/lib/types";
import { formatStatusMeta, type OverviewModifiedFile, type OverviewSubagentItem } from "./types";

const SKILLS_LIMIT = 6;
const COUNT_PILL_CLASS =
  "rounded-full bg-foreground/[0.055] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground/80";

function SubagentStatusIcon({ status }: { status: OverviewSubagentItem["status"] }) {
  if (status === "running") return <Loader2 className="size-3.5 animate-spin text-foreground" />;
  if (status === "failed") return <AlertCircle className="size-3.5 text-destructive" />;
  return <CheckCircle2 className="size-3.5 text-muted-foreground" />;
}

export function OverviewSubagentsSection({ subagents }: { subagents: OverviewSubagentItem[] }) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = React.useState(false);
  const runningCount = React.useMemo(
    () => subagents.filter((a) => a.status === "running").length,
    [subagents]
  );

  return (
    <section className="rounded-2xl bg-foreground/[0.028] px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-foreground/80">
            <TablerSubtaskIcon className="size-3.5" />
            <span>Sub-agents</span>
          </span>
          <span className={COUNT_PILL_CLASS}>{subagents.length}</span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-foreground/[0.08] px-1.5 py-px text-[10px] font-medium text-foreground">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              <span>{runningCount} live</span>
            </span>
          )}
        </div>
        {subagents.length > 2 && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
          >
            {showAll ? "Show less" : `See all (${subagents.length})`}
          </button>
        )}
      </div>

      {subagents.length > 0 && (
        <div className="mt-2 space-y-1">
          {(showAll ? subagents : subagents.slice(0, 2)).map((agent) => {
            const isOpen = Boolean(expanded[agent.id]);
            const secs =
              typeof agent.durationMs === "number" ? `${(agent.durationMs / 1000).toFixed(1)}s` : null;
            return (
              <div key={agent.id} className="overflow-hidden rounded-lg">
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))}
                  className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.06] active:bg-foreground/[0.09] focus-visible:outline-none"
                >
                  <span className="mt-0.5 shrink-0">
                    <SubagentStatusIcon status={agent.status} />
                  </span>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">{agent.role}</span>
                      {agent.autoSpawned && (
                        <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">auto</span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">{agent.prompt}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[10.5px] text-muted-foreground">
                    {agent.status === "running" ? (
                      <span className="font-mono text-[10px] text-emerald-500">live</span>
                    ) : (
                      secs && <span className="font-mono tabular-nums">{secs}</span>
                    )}
                    {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  </div>
                </button>

                {isOpen && (
                  <div className="mt-1 space-y-1.5 rounded-lg border border-foreground/[0.06] bg-background/60 px-2.5 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                      <span>Status: {agent.status}</span>
                      {agent.stepsCount > 0 && (
                        <span>
                          · {agent.stepsCount} step{agent.stepsCount === 1 ? "" : "s"}
                        </span>
                      )}
                      {secs && <span>· {secs}</span>}
                    </div>
                    <p className="text-muted-foreground">
                      <span className="font-medium text-foreground/85">Task:</span> {agent.prompt}
                    </p>
                    {agent.summary && (
                      <div
                        className={cn(
                          "max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-foreground/[0.06] bg-background/70 p-2 text-[11px] leading-relaxed",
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
  const [open, setOpen] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);

  return (
    <section className="rounded-2xl bg-foreground/[0.028] px-3 py-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none"
      >
        <span className="font-medium">Modified Files</span>
        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
          <span>{modifiedFiles.length}</span>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
      </button>

      {open && modifiedFiles.length > 0 && (
        <div className="mt-2 space-y-0.5 border-t border-foreground/[0.045] pt-2">
          {(showAll ? modifiedFiles : modifiedFiles.slice(0, 2)).map((file) => {
            const statusMeta = formatStatusMeta(file.status);
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onSelectModifiedFile?.(file.path)}
                title={file.path}
                className="group flex w-full min-w-0 items-center justify-between gap-2 rounded-xl px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.045] active:bg-foreground/[0.07] focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="size-3.5 shrink-0 text-muted-foreground/65 transition-colors group-hover:text-foreground/85" />
                  <span className="truncate font-mono text-[11.5px] text-foreground/82">{file.name}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground/75">
                  <span className={cn("size-1.5 rounded-full", statusMeta.dotClass)} />
                  {statusMeta.label}
                </span>
              </button>
            );
          })}
          {modifiedFiles.length > 2 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="mt-0.5 rounded-full px-2 py-0.5 text-[10.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground/85 focus-visible:outline-none"
            >
              {showAll ? "Show less" : `See all (${modifiedFiles.length})`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function OverviewSkillsSection({ skillsUsed }: { skillsUsed: SkillUsedEntry[] }) {
  const [open, setOpen] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);
  if (skillsUsed.length === 0) return null;
  const visible = showAll ? skillsUsed : skillsUsed.slice(0, SKILLS_LIMIT);

  return (
    <section className="rounded-2xl bg-foreground/[0.028] px-3 py-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Sparkles className="size-3 opacity-75" />
          Active Skills
        </span>
        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
          <span>{skillsUsed.length}</span>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
      </button>
      {open && (
        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-foreground/[0.045] pt-2">
          {visible.map((skill) => (
            <span
              key={skill.slug}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.05] px-2.5 py-0.5 text-[11px] text-foreground/80"
              title={skill.sourceLabel || skill.slug}
            >
              <span className="truncate font-medium">{skill.name}</span>
              <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-wide text-muted-foreground/70">
                {skill.mode}
              </span>
            </span>
          ))}
          {skillsUsed.length > SKILLS_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="rounded-full px-2 py-0.5 text-[10.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground/85 focus-visible:outline-none"
            >
              {showAll ? "Show less" : `+${skillsUsed.length - SKILLS_LIMIT}`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
