"use client";

import * as React from "react";
import { ArrowRightLeft, List, Network, RefreshCw, RotateCcw, Square } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export interface BoardNodeView {
  nodeId: string;
  title: string;
  ownerAgentId: string;
  status: string;
  dependsOn: string[];
  artifacts: string[];
  scopeFiles: string[];
  inputs: string[];
  decisionMessage: string | null;
  attempt: number;
  revision: number;
  generation: number;
  durationMs: number;
  costUsd: number;
}

interface BoardProjectionView {
  workspaceKey: string;
  nodes: BoardNodeView[];
  edges: Array<{ from: string; to: string }>;
  cycleChains: string[][];
  hasCycle: boolean;
  serverRevision: number;
}

const STATUS_STYLE: Record<string, string> = {
  done: "border-[#8ab89d]/40 bg-[#8ab89d]/15 text-[#8ab89d]",
  running: "border-[#8fa9c7]/40 bg-[#8fa9c7]/15 text-[#8fa9c7]",
  awaiting_permission: "border-[#d6b277]/40 bg-[#d6b277]/15 text-[#d6b277]",
  waiting_dependency: "border-border bg-secondary/40 text-muted-foreground",
  blocked: "border-[#cf8a92]/40 bg-[#cf8a92]/15 text-[#cf8a92]",
  failed: "border-[#cf8a92]/40 bg-[#cf8a92]/15 text-[#cf8a92]",
  stopped: "border-zinc-600/50 bg-zinc-800/40 text-zinc-400",
  queued: "border-border/70 bg-background text-muted-foreground",
};

const CHANNEL_NAME = "bitter-interactive-board-sync";

export function HubInteractiveBoard({ workspaceRoot }: { workspaceRoot: string | null }) {
  const [viewMode, setViewMode] = React.useState<"list" | "graph">("list");
  const [projection, setProjection] = React.useState<BoardProjectionView | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const refresh = React.useCallback(async () => {
    if (!workspaceRoot) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/workforce/interactive-board?workspaceRoot=${encodeURIComponent(workspaceRoot)}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`Failed to load board (${res.status})`);
      const data = (await res.json()) as { projection: BoardProjectionView };
      setProjection(data.projection);
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  React.useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.onmessage = () => void refresh();
    return () => ch.close();
  }, [refresh]);

  async function postBoard(payload: Record<string, unknown>, okText: string) {
    if (!workspaceRoot) return;
    setErrorBanner(null);
    setStatusMessage(null);
    const res = await fetch("/api/workforce/interactive-board", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, workspaceRoot }),
    });
    const data = (await res.json()) as { ok?: boolean; reason?: string; error?: string };
    if (!res.ok || data.ok === false) {
      setErrorBanner(data.reason || data.error || `Conflict (${res.status})`);
    } else {
      setStatusMessage(okText);
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(CHANNEL_NAME);
        ch.postMessage({ ts: Date.now() });
        ch.close();
      }
    }
    await refresh();
  }

  if (!workspaceRoot) {
    return (
      <div className="rounded-xl border border-dashed border-border/70 bg-card/30 px-4 py-8 text-center text-xs text-muted-foreground">
        Link a local workspace folder to view the dependency board.
      </div>
    );
  }

  const selected = projection?.nodes.find((n) => n.nodeId === selectedId) ?? null;

  return (
    <div role="region" aria-label="Dependency and handoff board" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border bg-card/50 p-0.5 text-xs">
          <button
            type="button"
            aria-label="List view"
            onClick={() => setViewMode("list")}
            className={cn("inline-flex items-center gap-1 rounded px-2 py-1", viewMode === "list" ? "bg-secondary text-foreground" : "text-muted-foreground")}
          >
            <List className="size-3" /> List
          </button>
          <button
            type="button"
            aria-label="Graph view"
            onClick={() => setViewMode("graph")}
            className={cn("inline-flex items-center gap-1 rounded px-2 py-1", viewMode === "graph" ? "bg-secondary text-foreground" : "text-muted-foreground")}
          >
            <Network className="size-3" /> Graph
          </button>
        </div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()} className="h-7 gap-1 text-xs">
          <RefreshCw className={cn("size-3", loading && "animate-spin")} /> Refresh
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

      {projection?.hasCycle && (
        <div role="alert" className="rounded-lg border border-[#d6b277]/40 bg-[#d6b277]/10 px-3 py-2 text-xs text-[#d6b277]">
          Cycle detected: {projection.cycleChains.map((c) => c.join(" → ")).join(" | ")}
        </div>
      )}

      {!projection || projection.nodes.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
          No dependency nodes recorded.
        </p>
      ) : viewMode === "graph" ? (
        <div data-testid="board-graph-view" className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card/30 p-3 text-xs">
          <div className="flex flex-wrap gap-2">
            {projection.nodes.map((n) => (
              <button
                key={n.nodeId}
                type="button"
                onClick={() => setSelectedId(n.nodeId)}
                className={cn(
                  "rounded-md border px-2.5 py-1.5 text-left transition-colors",
                  selectedId === n.nodeId ? "border-foreground/50 bg-secondary" : "border-border bg-background/70"
                )}
              >
                <div className="font-mono text-[11px] font-medium text-foreground">{n.nodeId} · {n.ownerAgentId}</div>
                <div className="text-[10.5px] text-muted-foreground">{n.status} · deps: {n.dependsOn.join(", ") || "none"}</div>
              </button>
            ))}
          </div>
          <p className="font-mono text-[10.5px] text-muted-foreground">
            Edges: {projection.edges.map((e) => `${e.from}→${e.to}`).join(", ") || "none"}
          </p>
        </div>
      ) : (
        <ul data-testid="board-list-view" className="space-y-2">
          {projection.nodes.map((n) => (
            <li key={n.nodeId} data-node-id={n.nodeId} className="rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => setSelectedId(n.nodeId)} className="flex flex-wrap items-center gap-2 text-left">
                  <span className="font-mono font-medium text-foreground">{n.nodeId}</span>
                  <span className="text-foreground/90">{n.title}</span>
                  <span className={cn("rounded border px-1.5 py-0.5 font-mono text-[10px]", STATUS_STYLE[n.status] ?? STATUS_STYLE.queued)}>
                    {n.status.replace(/_/g, " ")}
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">owner:{n.ownerAgentId} · gen:{n.generation} · rev:{n.revision}</span>
                </button>
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Detach deps ${n.nodeId}`}
                    onClick={() => void postBoard({ action: "update_deps", nodeId: n.nodeId, dependsOn: [] }, `Updated dependencies for ${n.nodeId}.`)}
                    className="h-6 px-2 text-[10.5px]"
                  >
                    Detach
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Retry ${n.nodeId}`}
                    onClick={() =>
                      void postBoard(
                        { action: "retry", nodeId: n.nodeId, actorAgentId: n.ownerAgentId, expectedRevision: n.revision, expectedGeneration: n.generation, idempotencyKey: `ui-${n.nodeId}-${n.revision}` },
                        `Retried ${n.nodeId}.`
                      )
                    }
                    className="h-6 gap-1 px-2 text-[10.5px]"
                  >
                    <RotateCcw className="size-2.5" /> Retry
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Handoff ${n.nodeId}`}
                    onClick={() =>
                      void postBoard(
                        { action: "handoff", nodeId: n.nodeId, fromAgentId: n.ownerAgentId, toAgentId: "backup-agent", expectedRevision: n.revision },
                        `Handed off ${n.nodeId} to backup-agent.`
                      )
                    }
                    className="h-6 gap-1 px-2 text-[10.5px]"
                  >
                    <ArrowRightLeft className="size-2.5" /> Handoff
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Stop subtree ${n.nodeId}`}
                    onClick={() => void postBoard({ action: "stop_subtree", rootNodeId: n.nodeId }, `Stopped subtree at ${n.nodeId}.`)}
                    className="h-6 gap-1 px-2 text-[10.5px]"
                  >
                    <Square className="size-2.5" /> Stop
                  </Button>
                </div>
              </div>
              <p className="mt-1 font-mono text-[10.5px] text-muted-foreground">
                deps: {n.dependsOn.join(", ") || "none"} · artifacts: {n.artifacts.join(", ") || "none"}
              </p>
            </li>
          ))}
        </ul>
      )}

      {selected && (
        <aside aria-label={`Details for ${selected.nodeId}`} className="rounded-lg border border-border bg-card/50 p-3 text-xs space-y-1">
          <div className="font-medium text-foreground">{selected.nodeId}: {selected.title}</div>
          <div className="font-mono text-[10.5px] text-muted-foreground">
            scope: {selected.scopeFiles.join(", ") || "none"} · inputs: {selected.inputs.join(", ") || "none"} · cost: ${selected.costUsd.toFixed(4)}
          </div>
          {selected.decisionMessage && <p className="text-[#d6b277]">{selected.decisionMessage}</p>}
        </aside>
      )}
    </div>
  );
}
