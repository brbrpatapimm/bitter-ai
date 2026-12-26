"use client";

import * as React from "react";
import {
  Activity,
  ArrowUpCircle,
  Brain,
  ChevronDown,
  ChevronRight,
  Cpu,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { IntelligenceSnapshot, LiveContextStats, LiveIntelligenceEvent } from "./types";
import { ContextBudgetCard } from "./context-budget-card";

function RepoRulesAndDoctor({
  intel,
  deletingRuleId,
  onDeleteRule,
}: {
  intel: IntelligenceSnapshot;
  deletingRuleId: string | null;
  onDeleteRule: (ruleId: string) => void;
}) {
  const [showRules, setShowRules] = React.useState(false);
  const [showDoctor, setShowDoctor] = React.useState(false);

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => setShowRules((v) => !v)}
        className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {showRules ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          Learned repo rules
        </span>
        <span className="font-mono text-[10.5px] tabular-nums">{intel.repoRules.length}</span>
      </button>
      {showRules && (
        <div className="space-y-1 pl-1">
          {intel.repoRules.length === 0 ? (
            <p className="px-2 py-1 text-[10.5px] text-muted-foreground">
              No learned operational rules for this repo yet — Bitter AI records verified test commands and recovered pitfalls automatically.
            </p>
          ) : (
            intel.repoRules.map((rule) => (
              <div key={rule.id} className="group flex items-start justify-between gap-1.5 rounded-md border border-border/50 bg-secondary/20 px-2 py-1.5 text-[10.5px]">
                <span className="min-w-0 flex-1 leading-snug text-foreground/85">{rule.content}</span>
                <button
                  type="button"
                  disabled={deletingRuleId === rule.id}
                  onClick={() => onDeleteRule(rule.id)}
                  className="shrink-0 rounded p-0.5 text-muted-foreground opacity-60 hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                  title="Forget this repo rule"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowDoctor((v) => !v)}
        className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {showDoctor ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          <Cpu className="size-3" />
          System doctor &amp; traces
        </span>
        <span className="font-mono text-[10.5px] tabular-nums">
          {intel.doctorChecks.filter((c) => c.ok).length}/{intel.doctorChecks.length}
        </span>
      </button>
      {showDoctor && (
        <div className="space-y-2 pl-1">
          <div className="space-y-1">
            {intel.doctorChecks.map((chk) => (
              <div key={chk.id} className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[10.5px]" title={chk.detail}>
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-foreground/85">
                  <span className={cn("size-1.5 shrink-0 rounded-full", chk.ok ? "bg-emerald-500" : "bg-amber-500/80")} />
                  <span className="truncate">{chk.label}</span>
                </span>
                <span className="max-w-[46%] shrink-0 truncate font-mono text-[9.5px] text-muted-foreground">{chk.detail}</span>
              </div>
            ))}
          </div>
          {intel.traces.length > 0 && (
            <div className="space-y-1 border-t border-border/50 pt-1.5">
              <div className="px-2 text-[10px] font-medium text-muted-foreground">Recent traces</div>
              {intel.traces.slice(0, 4).map((tr) => (
                <div
                  key={tr.turnId}
                  className="flex items-center justify-between gap-2 rounded px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                  title={`${tr.modelUsed} · guards: ${tr.guardsTriggered.join(", ") || "none"}`}
                >
                  <span className="truncate">
                    {tr.outcome === "success" ? "OK" : tr.outcome.toUpperCase()} · {tr.toolsCount}t · {tr.stepsCount}s
                  </span>
                  <span className="shrink-0 tabular-nums">{(tr.durationMs / 1000).toFixed(1)}s</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function LocalPrivacyAndRamRow({
  intel,
  trimmingRam,
  togglingPrivacy,
  onTrimRam,
  onTogglePrivacyMode,
}: {
  intel: IntelligenceSnapshot;
  trimmingRam: boolean;
  togglingPrivacy: boolean;
  onTrimRam: () => void;
  onTogglePrivacyMode: () => void;
}) {
  const localLlm = intel.localLlm;
  const isPrivacyOn = Boolean(localLlm?.localOnlyPrivacyMode);
  const privacyTitle = isPrivacyOn
    ? "Strict Air-Gapped Local-Only Mode ON (blocks all cloud LLMs & outbound web tools). Click to disable."
    : `Local offline engines: ${localLlm?.onlineEngines.length ?? 0} online (${localLlm?.totalLocalModels ?? 0} models). Click to enforce Local-Only Privacy Mode.`;
  const ramLabel = intel.memory ? `${Math.round(intel.memory.rssMb)}MB` : "—";

  return (
    <div className="grid grid-cols-2 gap-1.5 text-[10.5px]">
      <button
        type="button"
        disabled={togglingPrivacy}
        onClick={onTogglePrivacyMode}
        className={cn(
          "flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors",
          isPrivacyOn
            ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500"
            : "border-border/60 bg-secondary/20 text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
        )}
        title={privacyTitle}
      >
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium">
          <ShieldCheck className="size-3 shrink-0" />
          <span className="truncate">{isPrivacyOn ? "Local-Only ON" : "Local LLMs"}</span>
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums">{localLlm?.totalLocalModels ?? 0}</span>
      </button>

      <button
        type="button"
        disabled={trimmingRam}
        onClick={onTrimRam}
        className="flex items-center justify-between gap-1.5 rounded-lg border border-border/60 bg-secondary/20 px-2 py-1.5 text-left text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground"
        title="Click to release idle TypeScript LSP services, file read cache, and SQLite handles."
      >
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium">
          <Cpu className="size-3 shrink-0" />
          <span className="truncate">{trimmingRam ? "Trimming..." : "RAM"}</span>
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-foreground/80">{ramLabel}</span>
      </button>
    </div>
  );
}

export function OverviewIntelligenceSection({
  intel,
  liveContextStats,
  liveIntelligenceEvents,
  deletingRuleId,
  trimmingRam,
  togglingPrivacy,
  onRefreshIntel,
  onDeleteRule,
  onTrimRam,
  onTogglePrivacyMode,
  onQuickPrompt,
}: {
  intel: IntelligenceSnapshot | null;
  liveContextStats: LiveContextStats | null;
  liveIntelligenceEvents: LiveIntelligenceEvent[];
  deletingRuleId: string | null;
  trimmingRam: boolean;
  togglingPrivacy: boolean;
  onRefreshIntel: () => void;
  onDeleteRule: (ruleId: string) => void;
  onTrimRam: () => void;
  onTogglePrivacyMode: () => void;
  onQuickPrompt?: (prompt: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const update = intel?.update;

  return (
    <section className="border-t border-foreground/[0.06] py-2.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none"
        >
          <Brain className="size-3 shrink-0 opacity-70" />
          <span>Intelligence</span>
          {intel?.version && (
            <span className="rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-[9.5px] text-muted-foreground/85">
              v{intel.version}
            </span>
          )}
          {liveContextStats && (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground/65">
              {liveContextStats.usagePct}%
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {update?.hasUpdate && update.releaseUrl && (
            <a
              href={update.releaseUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/20"
              title={`Download Bitter AI v${update.latestVersion}`}
            >
              <ArrowUpCircle className="size-3" />
              v{update.latestVersion}
            </a>
          )}
          {open && (
            <button
              type="button"
              onClick={onRefreshIntel}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 hover:bg-foreground/[0.06] hover:text-foreground"
              title="Refresh intelligence telemetry"
            >
              <RefreshCw className="size-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? "Collapse intelligence" : "Expand intelligence"}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground/90 focus-visible:outline-none"
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="mt-2.5 space-y-2.5">
          <ContextBudgetCard liveContextStats={liveContextStats} onQuickPrompt={onQuickPrompt} />

          {intel && (
            <LocalPrivacyAndRamRow
              intel={intel}
              trimmingRam={trimmingRam}
              togglingPrivacy={togglingPrivacy}
              onTrimRam={onTrimRam}
              onTogglePrivacyMode={onTogglePrivacyMode}
            />
          )}

          {liveIntelligenceEvents.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {liveIntelligenceEvents.slice(-5).map((ev) => (
                <span
                  key={ev.id}
                  className="inline-flex max-w-full items-center gap-1 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[10.5px] text-foreground/85"
                  title={ev.detail || ev.label}
                >
                  <Activity className="size-2.5 shrink-0 text-emerald-500" />
                  <span className="truncate">{ev.label}</span>
                </span>
              ))}
            </div>
          )}

          {intel && (
            <RepoRulesAndDoctor intel={intel} deletingRuleId={deletingRuleId} onDeleteRule={onDeleteRule} />
          )}
        </div>
      )}
    </section>
  );
}
