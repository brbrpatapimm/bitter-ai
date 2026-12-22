"use client";

import * as React from "react";
import { Download, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  applyTimelineGapSync,
  exportSanitizedTimeline,
  type DecisionTimelineSnapshot,
  type SanitizedTimelineExport,
  type TimelineEventKind,
} from "@/lib/workflow/decision-timeline";

const KIND_BADGE_MAP: Record<TimelineEventKind, { label: string; tone: string }> = {
  stage: { label: "stage", tone: "border-border bg-secondary/40 text-foreground/80" },
  replan: { label: "replan", tone: "border-[#d6b277]/40 bg-[#d6b277]/15 text-[#d6b277]" },
  model_fallback: { label: "fallback", tone: "border-[#d6b277]/40 bg-[#d6b277]/15 text-[#d6b277]" },
  file_change: { label: "file changed", tone: "border-[#8fa9c7]/40 bg-[#8fa9c7]/15 text-[#8fa9c7]" },
  test_failed: { label: "test failed", tone: "border-[#cf8a92]/40 bg-[#cf8a92]/15 text-[#cf8a92]" },
  test_passed: { label: "test passed", tone: "border-[#8ab89d]/40 bg-[#8ab89d]/15 text-[#8ab89d]" },
  approval_requested: { label: "awaiting approval", tone: "border-[#d6b277]/40 bg-[#d6b277]/15 text-[#d6b277]" },
  progress: { label: "progress", tone: "border-border/60 bg-background text-muted-foreground" },
  stopped: { label: "stopped", tone: "border-zinc-500/40 bg-zinc-800/40 text-zinc-300" },
  failed: { label: "failed", tone: "border-[#cf8a92]/40 bg-[#cf8a92]/15 text-[#cf8a92]" },
  completed: { label: "completed", tone: "border-[#8ab89d]/40 bg-[#8ab89d]/15 text-[#8ab89d]" },
};

export function DecisionTimelinePanel({
  workspaceRoot,
  initialRunId,
}: {
  workspaceRoot: string | null;
  initialRunId?: string | null;
}) {
  const [runIds, setRunIds] = React.useState<string[]>([]);
  const [selectedRunId, setSelectedRunId] = React.useState<string>(initialRunId || "");
  const [snapshot, setSnapshot] = React.useState<DecisionTimelineSnapshot | null>(null);
  const [exportPreview, setExportPreview] = React.useState<SanitizedTimelineExport | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);

  const loadRuns = React.useCallback(async () => {
    if (!workspaceRoot) return;
    try {
      const res = await fetch(
        `/api/workforce/timeline?workspaceRoot=${encodeURIComponent(workspaceRoot)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { runIds?: string[] };
      const list = data.runIds ?? [];
      setRunIds(list);
      setSelectedRunId((cur) => cur || initialRunId || list[0] || "");
    } catch {
      // Non-fatal run listing error
    }
  }, [workspaceRoot, initialRunId]);

  const syncRun = React.useCallback(
    async (runId: string, useCursor: boolean) => {
      if (!workspaceRoot || !runId) return;
      setLoading(true);
      try {
        const afterSeq = useCursor && snapshot && snapshot.runId === runId ? snapshot.lastCursor : 0;
        const res = await fetch(
          `/api/workforce/timeline?workspaceRoot=${encodeURIComponent(workspaceRoot)}&runId=${encodeURIComponent(runId)}&afterSeq=${afterSeq}`,
          { cache: "no-store" }
        );
        if (!res.ok) throw new Error(`Failed to fetch timeline (${res.status})`);
        const data = (await res.json()) as { snapshot: DecisionTimelineSnapshot };
        setSnapshot((prev) =>
          useCursor && prev && prev.runId === runId
            ? applyTimelineGapSync({
                runId,
                workspaceId: data.snapshot.workspaceId,
                existing: prev.events,
                incoming: data.snapshot.events,
              })
            : data.snapshot
        );
        setErrorBanner(null);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Failed to load timeline");
      } finally {
        setLoading(false);
      }
    },
    [workspaceRoot, snapshot]
  );

  React.useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  React.useEffect(() => {
    if (selectedRunId) {
      void syncRun(selectedRunId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRunId, workspaceRoot]);

  if (!workspaceRoot) {
    return (
      <div className="rounded-xl border border-dashed border-border/70 bg-card/30 px-4 py-8 text-center text-xs text-muted-foreground">
        Link a local workspace folder to inspect decision timelines and evidence.
      </div>
    );
  }

  return (
    <div role="region" aria-label="Decision timeline" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-foreground">Decision Timeline</span>
          {runIds.length > 0 && (
            <select
              aria-label="Select timeline run"
              value={selectedRunId}
              onChange={(e) => {
                setExportPreview(null);
                setSelectedRunId(e.target.value);
              }}
              className="h-7 rounded-md border border-border bg-secondary/40 px-2 font-mono text-[11px] text-foreground"
            >
              {runIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {snapshot && (
            <Button
              size="sm"
              variant="outline"
              aria-label="Preview sanitized timeline export"
              onClick={() => setExportPreview(exportSanitizedTimeline(snapshot))}
              className="h-7 gap-1.5 text-xs"
            >
              <Download className="size-3" />
              Export preview
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={loading || !selectedRunId}
            aria-label="Sync timeline"
            onClick={() => void syncRun(selectedRunId, true)}
            className="h-7 gap-1.5 text-xs"
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
            Sync
          </Button>
        </div>
      </div>

      {errorBanner && (
        <div role="alert" className="rounded-lg border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
          {errorBanner}
        </div>
      )}

      {snapshot && (
        <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-card/40 p-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-[10.5px] text-muted-foreground">Status / Current work</dt>
            <dd className="font-medium text-foreground">
              <span className="mr-1.5 font-mono uppercase">{snapshot.summary.status}</span>
              <span className="text-muted-foreground">{snapshot.summary.currentWork}</span>
            </dd>
          </div>
          <div>
            <dt className="text-[10.5px] text-muted-foreground">Why stopped / First failure</dt>
            <dd className="text-foreground/90">
              {snapshot.summary.firstFailureCause || "No failure recorded."}
            </dd>
          </div>
          <div>
            <dt className="text-[10.5px] text-muted-foreground">Next action</dt>
            <dd className="text-foreground/90">{snapshot.summary.nextAction}</dd>
          </div>
        </dl>
      )}

      {!snapshot || snapshot.groups.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
          No decision timeline events recorded for this workspace.
        </p>
      ) : (
        <ol className="space-y-2" aria-label="Timeline steps">
          {snapshot.groups.map((grp) => {
            const ev = grp.primary;
            const badge = KIND_BADGE_MAP[ev.kind] ?? KIND_BADGE_MAP.progress;
            return (
              <li
                key={grp.groupId}
                data-timeline-seq={ev.serverSeq}
                data-timeline-event={ev.eventId}
                className="rounded-lg border border-border/70 bg-card/30 px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] text-muted-foreground">#{ev.serverSeq}</span>
                  <span className={cn("rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase", badge.tone)}>
                    {badge.label}
                  </span>
                  <span className="font-medium text-foreground">{ev.stage}</span>
                  {grp.count > 1 && (
                    <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      ×{grp.count} grouped
                    </span>
                  )}
                  {ev.modelActual && (
                    <span className="font-mono text-[10px] text-muted-foreground">{ev.modelActual}</span>
                  )}
                </div>
                <p className="mt-1 text-foreground/90">{ev.summary}</p>
                {(ev.commandFiltered || ev.changedFiles.length > 0 || ev.evidenceRefs.length > 0) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {ev.commandFiltered && (
                      <code className="rounded bg-secondary/50 px-1.5 py-0.5 font-mono">{ev.commandFiltered}</code>
                    )}
                    {ev.changedFiles.length > 0 && (
                      <span className="font-mono">{ev.changedFiles.join(", ")}</span>
                    )}
                    {ev.evidenceRefs.map((ref) => (
                      <a
                        key={ref.id}
                        href={ref.href}
                        className="rounded border border-border/70 px-1.5 py-0.5 text-foreground/90 underline-offset-2 hover:bg-secondary/60 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        {ref.label}
                      </a>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {exportPreview && (
        <pre
          data-testid="timeline-export-preview"
          className="max-h-56 overflow-auto rounded-lg border border-border/70 bg-background p-3 font-mono text-[10.5px] text-foreground/90"
        >
          {JSON.stringify(exportPreview, null, 2)}
        </pre>
      )}
    </div>
  );
}
