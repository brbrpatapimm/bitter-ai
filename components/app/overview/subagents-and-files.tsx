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
const SECTION_CLASS = "border-t border-foreground/[0.06] py-2.5";
const COUNT_PILL_CLASS =
  "rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground/85";

function SubagentStatusIcon({ status }: { status: OverviewSubagentItem["status"] }) {
  if (status === "running") return <Loader2 className="size-3.5 animate-spin text-foreground/85" />;
  if (status === "failed") return <AlertCircle className="size-3.5 text-rose-400/85" />;
  return <CheckCircle2 className="size-3.5 text-muted-foreground/65" />;
}

export function OverviewSubagentsSection({ subagents }: { subagents: OverviewSubagentItem[] }) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = React.useState(false);
  const runningCount = React.useMemo(
    () => subagents.filter((a) => a.status === "running").length,
    [subagents]
  );

  return (
    <section className={SECTION_CLASS}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">
            <TablerSubtaskIcon className="size-3.5 opacity-75" />
            <span>Sub-agents</span>
          </span>
          <span className={COUNT_PILL_CLASS}>{subagents.length}</span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-foreground/[0.07] px-1.5 py-px text-[10px] font-medium text-foreground/85">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
              <span>{runningCount} live</span>
            </span>
          )}
        </div>
        {subagents.length > 2 && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="text-[11px] text-muted-foreground/75 transition-colors hover:text-foreground/90 focus-visible:outline-none"
          >
            {showAll ? "Show less" : `See all (${subagents.length})`}
          </button>
        )}
      </div>

      {subagents.length > 0 && (
        <div className="mt-1.5 space-y-0.5">
          {(showAll ? subagents : subagents.slice(0, 2)).map((agent) => {
            const isOpen = Boolean(expanded[agent.id]);
            const secs =
              typeof agent.durationMs === "number" ? `${(agent.durationMs / 1000).toFixed(1)}s` : null;
            return (
              <div key={agent.id} className="overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))}
                  className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.05] active:bg-foreground/[0.075] focus-visible:outline-none"
                >
                  <span className="mt-0.5 shrink-0">
                    <SubagentStatusIcon status={agent.status} />
                  </span>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12px] text-foreground/82">{agent.role}</span>
                      {agent.autoSpawned && (
                        <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/65">auto</span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground/70">{agent.prompt}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pt-0.5 text-[10.5px] text-muted-foreground/65">
                    {agent.status === "running" ? (
                      <span className="font-mono text-[10px] text-emerald-400">live</span>
                    ) : (
                      secs && <span className="font-mono tabular-nums">{secs}</span>
                    )}
                    {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  </div>
                </button>

                {isOpen && (
                  <div className="mt-1 mb-1 space-y-1.5 rounded-lg border border-foreground/[0.07] bg-background/50 px-2.5 py-2 text-[11px]">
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
                      <span className="font-medium text-foreground/80">Task:</span> {agent.prompt}
                    </p>
                    {agent.summary && (
                      <div
                        className={cn(
                          "max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-foreground/[0.06] bg-background/60 p-2 text-[11px] leading-relaxed",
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
    <section className={SECTION_CLASS}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span>Modified Files</span>
          <span className={COUNT_PILL_CLASS}>{modifiedFiles.length}</span>
        </span>
        {open ? <ChevronDown className="size-3 opacity-70" /> : <ChevronRight className="size-3 opacity-70" />}
      </button>

      {open && modifiedFiles.length > 0 && (
        <div className="mt-1.5 space-y-0.5">
          {(showAll ? modifiedFiles : modifiedFiles.slice(0, 2)).map((file) => {
            const statusMeta = formatStatusMeta(file.status);
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onSelectModifiedFile?.(file.path)}
                title={file.path}
                className="group flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-foreground/[0.05] active:bg-foreground/[0.075] focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground/85" />
                  <span className="truncate text-[12px] text-foreground/80">{file.name}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground/70">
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
              className="mt-1 text-[11px] text-muted-foreground/75 transition-colors hover:text-foreground/90 focus-visible:outline-none"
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
    <section className={SECTION_CLASS}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Sparkles className="size-3 opacity-70" />
          <span>Active Skills</span>
          <span className={COUNT_PILL_CLASS}>{skillsUsed.length}</span>
        </span>
        {open ? <ChevronDown className="size-3 opacity-70" /> : <ChevronRight className="size-3 opacity-70" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {visible.map((skill) => (
            <span
              key={skill.slug}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[11px] text-foreground/80"
              title={skill.sourceLabel || skill.slug}
            >
              <span className="truncate font-normal">{skill.name}</span>
              <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-wide text-muted-foreground/65">
                {skill.mode}
              </span>
            </span>
          ))}
          {skillsUsed.length > SKILLS_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="px-1.5 py-0.5 text-[11px] text-muted-foreground/75 transition-colors hover:text-foreground/90 focus-visible:outline-none"
            >
              {showAll ? "Show less" : `+${skillsUsed.length - SKILLS_LIMIT}`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
