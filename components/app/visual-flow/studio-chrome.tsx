"use client";

import * as React from "react";
import {
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Download,
  GitBranch,
  Minus,
  Pause,
  Play,
  Plus,
  Scan,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import type { VisualFlowGraph, VisualFlowNode } from "@/lib/visual-flow-parser";

export function StudioHeaderBar({
  graph,
  sourceBadge,
  rawCode,
  simulating,
  activeStepIdx,
  direction,
  zoom,
  fitPulse,
  exportingSvg,
  exportedRecently,
  onToggleSimulate,
  onStep,
  onToggleDirection,
  onZoomChange,
  onResetZoom,
  onFit,
  onExportSvg,
  onClose,
}: {
  graph: VisualFlowGraph;
  sourceBadge: string;
  rawCode: string;
  simulating: boolean;
  activeStepIdx: number;
  direction: "horizontal" | "vertical";
  zoom: number;
  fitPulse: boolean;
  exportingSvg: boolean;
  exportedRecently: boolean;
  onToggleSimulate: () => void;
  onStep: (delta: number) => void;
  onToggleDirection: () => void;
  onZoomChange: (delta: number) => void;
  onResetZoom: () => void;
  onFit: () => void;
  onExportSvg: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-card px-4 py-2.5 dark:border-white/[0.06] dark:bg-[#101013]">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-secondary/50 text-foreground/80">
          <GitBranch className="size-3.5 stroke-[1.75]" />
        </div>
        <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">{graph.title}</span>
        <span className="rounded-md border border-border/80 bg-secondary/45 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {sourceBadge}
        </span>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          {graph.nodes.length} nodes · {graph.edges.length} flows
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/35 p-0.5">
          <button
            type="button"
            onClick={onToggleSimulate}
            className={cn(
              "inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors",
              simulating ? "border border-foreground/20 bg-foreground/14 text-foreground" : "text-foreground/85 hover:bg-secondary"
            )}
          >
            {simulating ? <Pause className="size-2.5 fill-current" /> : <Play className="size-2.5 fill-current" />}
            <span>{simulating ? "Pause" : "Simulate"}</span>
          </button>
          <button
            type="button"
            onClick={() => onStep(-1)}
            title="Previous step"
            aria-label="Previous step"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span className="px-1 font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {activeStepIdx + 1}/{Math.max(1, graph.steps.length)}
          </span>
          <button
            type="button"
            onClick={() => onStep(1)}
            title="Next step"
            aria-label="Next step"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleDirection}
          title="Switch Horizontal (LR) / Vertical (TB)"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-secondary/35 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          {direction === "horizontal" ? <ArrowLeftRight className="size-3" /> : <ArrowDownUp className="size-3" />}
          <span className="font-mono text-[10.5px]">{direction === "horizontal" ? "LR" : "TB"}</span>
        </button>

        <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/35 p-0.5">
          <button
            type="button"
            onClick={() => onZoomChange(-0.15)}
            title="Zoom out"
            aria-label="Zoom out"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Minus className="size-3" />
          </button>
          <button
            type="button"
            onClick={onResetZoom}
            title="Reset 100%"
            className="h-6 min-w-[42px] rounded-md px-1 font-mono text-[10.5px] tabular-nums text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => onZoomChange(0.15)}
            title="Zoom in"
            aria-label="Zoom in"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Plus className="size-3" />
          </button>
          <button
            type="button"
            onClick={onFit}
            title="Fit diagram to canvas"
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors",
              fitPulse ? "bg-foreground/15 text-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            )}
          >
            <Scan className="size-3" />
            <span>Fit</span>
          </button>
        </div>

        <button
          type="button"
          disabled={exportingSvg}
          onClick={onExportSvg}
          title="Save standalone SVG to Downloads"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-secondary/35 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-60"
        >
          {exportedRecently ? <Check className="size-3 text-foreground" /> : <Download className="size-3" />}
          <span>{exportedRecently ? "Saved" : "SVG"}</span>
        </button>

        <CopyButton
          value={rawCode}
          copyLabel="Copy diagram source"
          copiedLabel="Copied"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px]"
        >
          Copy
        </CopyButton>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Open Graph Studio"
          title="Close (Esc)"
          className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}

export function StudioNodeInspector({
  selectedNode,
  detailLine,
  neighbors,
  onSelectNeighbor,
  onAskSelected,
}: {
  selectedNode: VisualFlowNode;
  detailLine: string;
  neighbors: { incoming: VisualFlowNode[]; outgoing: VisualFlowNode[] };
  onSelectNeighbor: (id: string) => void;
  onAskSelected?: () => void;
}) {
  return (
    <div className="border-t border-border/80 bg-card/90 px-4 py-2.5 dark:border-white/[0.06] dark:bg-[#101013]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              {selectedNode.badge}
            </span>
            <span className="font-medium text-foreground">{selectedNode.label}</span>
            <span className="text-muted-foreground opacity-50">·</span>
            <span className="truncate text-muted-foreground">{detailLine}</span>
          </div>

          {(neighbors.incoming.length > 0 || neighbors.outgoing.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {neighbors.incoming.map((n) => (
                <button
                  key={`in-${n.id}`}
                  type="button"
                  onClick={() => onSelectNeighbor(n.id)}
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
                >
                  <span className="opacity-60">←</span>
                  <span className="max-w-[180px] truncate">{n.label}</span>
                </button>
              ))}
              {neighbors.outgoing.map((n) => (
                <button
                  key={`out-${n.id}`}
                  type="button"
                  onClick={() => onSelectNeighbor(n.id)}
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
                >
                  <span className="opacity-60">→</span>
                  <span className="max-w-[180px] truncate">{n.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {onAskSelected && (
          <button
            type="button"
            onClick={onAskSelected}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-foreground/[0.14] bg-foreground/[0.06] px-2.5 text-[11.5px] font-medium text-foreground/90 transition-colors hover:border-foreground/[0.26] hover:bg-foreground/[0.11] hover:text-foreground"
          >
            <CornerDownRight className="size-3 opacity-80" />
            <span>Ask Node</span>
          </button>
        )}
      </div>
    </div>
  );
}
