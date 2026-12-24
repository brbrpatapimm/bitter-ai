"use client";

import * as React from "react";
import { Pause, Play, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

interface RolloutAuthority {
  skillId: string;
  activeVersion: number | null;
  previousActiveVersion: number | null;
  revision: number;
  optInWorkspace: boolean;
}

interface RolloutVersion {
  skillId: string;
  version: number;
  status: "draft" | "candidate" | "replayed" | "shadow" | "active" | "paused" | "retired";
  quarantined: boolean;
  quarantineReason: string | null;
  shadowMatches: number;
  shadowMismatches: number;
  shadowRegressions: number;
  evidence: {
    replayMode: string;
    holdoutVerified: boolean;
    sampleSize: number;
    comparisonSummary: string;
  };
}

interface ReplayRunSummary {
  runId: string;
  mode: "isolated_replay";
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  status: string;
  promotionReady: boolean;
  promotionBlockReason: string | null;
  cases: Array<{
    caseId: string;
    kind: string;
    baselineVerdict: string;
    candidateVerdict: string;
  }>;
}

interface HeldoutRunSummary {
  evalId: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  status: string;
  executorKind?: string;
  oracleIsolated?: boolean;
  eligibleForPromotion: boolean;
  ineligibleReasons: string[];
  pairs: Array<{ caseId: string; outcome: string }>;
}

interface RolloutSnapshot {
  workspaceKey: string;
  authorities: RolloutAuthority[];
  versions: RolloutVersion[];
  history: Array<{ id: number; skillId: string; action: string; fromVersion: number | null; toVersion: number | null; reason: string }>;
}

const STATUS_BADGE_STYLE: Record<RolloutVersion["status"], string> = {
  active: "border-[#8ab89d]/40 bg-[#8ab89d]/15 text-[#8ab89d]",
  shadow: "border-[#8fa9c7]/40 bg-[#8fa9c7]/15 text-[#8fa9c7]",
  paused: "border-[#d6b277]/40 bg-[#d6b277]/15 text-[#d6b277]",
  retired: "border-zinc-600/50 bg-zinc-800/40 text-zinc-400",
  replayed: "border-border bg-secondary/50 text-foreground/80",
  candidate: "border-border bg-secondary/30 text-muted-foreground",
  draft: "border-border/60 bg-background text-muted-foreground",
};

export function AgentHubSkillsRollout({ workspaceRoot }: { workspaceRoot: string | null }) {
  const [snapshot, setSnapshot] = React.useState<RolloutSnapshot | null>(null);
  const [replayRuns, setReplayRuns] = React.useState<ReplayRunSummary[]>([]);
  const [heldoutRuns, setHeldoutRuns] = React.useState<HeldoutRunSummary[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const refresh = React.useCallback(async (preserveError = false) => {
    if (!workspaceRoot) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/workforce/skills?workspaceRoot=${encodeURIComponent(workspaceRoot)}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`Failed to load skill rollout (${res.status})`);
      const data = (await res.json()) as {
        rollout?: RolloutSnapshot;
        replayRuns?: ReplayRunSummary[];
        heldoutRuns?: HeldoutRunSummary[];
      };
      setSnapshot(data.rollout ?? null);
      setReplayRuns(Array.isArray(data.replayRuns) ? data.replayRuns : []);
      setHeldoutRuns(Array.isArray(data.heldoutRuns) ? data.heldoutRuns : []);
      if (!preserveError) setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load rollout state");
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  async function postAction(payload: Record<string, unknown>, key: string, okText: string) {
    if (!workspaceRoot) return;
    setBusyKey(key);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/workforce/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, workspaceRoot }),
      });
      const data = (await res.json()) as { ok?: boolean; reason?: string; error?: string };
      const failed = !res.ok || data.ok === false;
      if (failed) {
        setErrorBanner(data.reason || data.error || `Request failed (${res.status})`);
      } else {
        setStatusMessage(okText);
      }
      await refresh(failed);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusyKey(null);
    }
  }

  if (!workspaceRoot) {
    return (
      <div className="rounded-xl border border-dashed border-border/70 bg-card/30 px-4 py-8 text-center text-xs text-muted-foreground">
        Link a local workspace folder to inspect and control per-workspace skill rollouts.
      </div>
    );
  }

  const authBySkill = new Map((snapshot?.authorities ?? []).map((a) => [a.skillId, a]));

  return (
    <div role="region" aria-label="Skill rollout manager" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Skill Rollout &amp; Versions</span>
          {snapshot && (
            <span className="rounded border border-border/70 bg-secondary/30 px-1.5 py-0.5 font-mono text-[10px]">
              {snapshot.versions.length} versions · {snapshot.history.length} events
            </span>
          )}
        </div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()} className="h-7 gap-1.5 text-xs">
          <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {errorBanner && (
        <div role="alert" className="rounded-lg border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
          {errorBanner}
        </div>
      )}

      {statusMessage && (
        <div role="status" className="rounded-lg border border-[#8ab89d]/35 bg-[#8ab89d]/10 px-3 py-2 text-xs text-[#8ab89d]">
          {statusMessage}
        </div>
      )}

      {(snapshot?.versions ?? []).length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
          No staged skill versions recorded for this workspace.
        </p>
      ) : (
        <div className="space-y-2">
          {(snapshot?.versions ?? []).map((ver) => {
            const auth = authBySkill.get(ver.skillId);
            const rowKey = `${ver.skillId}-v${ver.version}`;
            const isBusy = busyKey === rowKey;
            return (
              <div
                key={rowKey}
                data-testid={`skill-version-${ver.skillId}-v${ver.version}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/40 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium text-foreground">
                      {ver.skillId} · v{ver.version}
                    </span>
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase",
                        STATUS_BADGE_STYLE[ver.status]
                      )}
                    >
                      {ver.status}
                    </span>
                    {ver.quarantined && (
                      <span className="rounded border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#cf8a92]">
                        quarantined
                      </span>
                    )}
                    {auth?.activeVersion === ver.version && (
                      <span className="font-mono text-[10px] text-muted-foreground">
                        active rev {auth.revision}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {ver.evidence.comparisonSummary || `Replay: ${ver.evidence.replayMode} · Sample: ${ver.evidence.sampleSize}`}
                    {ver.status === "shadow" && ` · Shadow: ${ver.shadowMatches} match / ${ver.shadowRegressions} regressed`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {ver.status !== "active" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={`Run Replay ${ver.skillId} v${ver.version}`}
                        onClick={() =>
                          void postAction(
                            {
                              action: "paired_replay",
                              skillId: ver.skillId,
                              baselineVersion: auth?.activeVersion ?? Math.max(1, ver.version - 1),
                              candidateVersion: ver.version,
                            },
                            rowKey,
                            `Isolated paired replay completed for ${ver.skillId} v${ver.version}.`
                          )
                        }
                        className="h-7 gap-1 text-xs"
                      >
                        <Play className="size-3" />
                        Run Replay
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={`Run Holdout ${ver.skillId} v${ver.version}`}
                        onClick={() =>
                          void postAction(
                            {
                              action: "heldout_eval",
                              skillId: ver.skillId,
                              baselineVersion: auth?.activeVersion ?? Math.max(1, ver.version - 1),
                              candidateVersion: ver.version,
                            },
                            rowKey,
                            `Heldout benchmark completed for ${ver.skillId} v${ver.version}.`
                          )
                        }
                        className="h-7 gap-1 text-xs"
                      >
                        Run Holdout
                      </Button>
                    </>
                  )}
                  {(ver.status === "shadow" || ver.status === "candidate" || ver.status === "replayed") && auth && (
                    <>
                      {!auth.optInWorkspace && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          aria-label={`Enable Opt-In ${ver.skillId}`}
                          onClick={() =>
                            void postAction(
                              {
                                action: "rollout_opt_in",
                                skillId: ver.skillId,
                                optInWorkspace: true,
                              },
                              rowKey,
                              `Opt-in enabled for ${ver.skillId}.`
                            )
                          }
                          className="h-7 gap-1 text-xs"
                        >
                          Enable Opt-In
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={`Promote ${ver.skillId} v${ver.version}`}
                        onClick={() => {
                          const matchedReplay = replayRuns.find(
                            (r) =>
                              r.skillId === ver.skillId &&
                              r.candidateVersion === ver.version &&
                              r.promotionReady
                          );
                          const matchedHoldout = heldoutRuns.find(
                            (h) =>
                              h.skillId === ver.skillId &&
                              h.candidateVersion === ver.version &&
                              h.eligibleForPromotion &&
                              h.executorKind === "real_sandbox_runner" &&
                              h.oracleIsolated === true
                          );
                          void postAction(
                            {
                              action: "rollout_promote",
                              skillId: ver.skillId,
                              targetVersion: ver.version,
                              expectedActiveVersion: auth.activeVersion,
                              expectedRevision: auth.revision,
                              replayRunId: matchedReplay?.runId ?? null,
                              heldoutEvalId: matchedHoldout?.evalId ?? null,
                            },
                            rowKey,
                            `Promoted ${ver.skillId} to v${ver.version}.`
                          );
                        }}
                        className="h-7 gap-1 text-xs"
                      >
                        <ShieldCheck className="size-3" />
                        Promote
                      </Button>
                    </>
                  )}
                  {ver.status === "active" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={`Pause ${ver.skillId} v${ver.version}`}
                        onClick={() =>
                          void postAction(
                            {
                              action: "rollout_pause",
                              skillId: ver.skillId,
                              version: ver.version,
                              reason: "Paused from Agent Hub UI",
                            },
                            rowKey,
                            `Paused ${ver.skillId} v${ver.version}.`
                          )
                        }
                        className="h-7 gap-1 text-xs"
                      >
                        <Pause className="size-3" />
                        Pause
                      </Button>
                      {auth?.previousActiveVersion != null && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          aria-label={`Revert ${ver.skillId} v${ver.version}`}
                          onClick={() =>
                            void postAction(
                              {
                                action: "rollout_revert",
                                skillId: ver.skillId,
                                version: ver.version,
                                reason: "Reverted to previous stable version",
                              },
                              rowKey,
                              `Reverted ${ver.skillId} to v${auth.previousActiveVersion}.`
                            )
                          }
                          className="h-7 gap-1 text-xs"
                        >
                          <RotateCcw className="size-3" />
                          Revert
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {replayRuns.length > 0 && (
        <div
          data-testid="isolated-replay-dashboard"
          className="space-y-2 rounded-lg border border-border/70 bg-card/30 p-3 text-xs"
        >
          <div className="font-medium text-foreground">Isolated Paired Replay Evidence</div>
          {replayRuns.slice(0, 5).map((run) => (
            <div
              key={run.runId}
              data-replay-run-id={run.runId}
              className="rounded-md border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <span>
                  {run.skillId} (v{run.baselineVersion} → v{run.candidateVersion}) · {run.mode}
                </span>
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 text-[10px]",
                    run.promotionReady
                      ? "border-[#8ab89d]/40 bg-[#8ab89d]/15 text-[#8ab89d]"
                      : "border-[#cf8a92]/40 bg-[#cf8a92]/15 text-[#cf8a92]"
                  )}
                >
                  {run.promotionReady ? "promotion ready" : run.status}
                </span>
              </div>
              {run.promotionBlockReason && (
                <p className="mt-1 text-[11px] text-[#cf8a92]">{run.promotionBlockReason}</p>
              )}
              <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10px] text-muted-foreground">
                {run.cases.map((c) => (
                  <span key={c.caseId}>
                    {c.caseId}: base={c.baselineVerdict} / cand={c.candidateVerdict}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
