"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { GitBranch, Maximize2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import { springs } from "@/lib/motion";
import {
  computeVisualFlowLayout,
  type FlowLayoutDirection,
  type VisualFlowGraph,
} from "@/lib/visual-flow-parser";
import { StudioFlowSvg } from "./visual-flow/studio-svg";
import { StudioHeaderBar, StudioNodeInspector } from "./visual-flow/studio-chrome";
import { serializeAndExportSvg, useNodeNeighbors } from "./visual-flow/studio-export";

interface VisualFlowCanvasProps {
  graph: VisualFlowGraph;
  rawCode: string;
  lang?: string;
  onAskAboutNode?: (snippet: string) => void;
}

export const VisualFlowCanvas = React.memo(function VisualFlowCanvas({
  graph,
  rawCode,
  lang,
  onAskAboutNode,
}: VisualFlowCanvasProps) {
  const defaultNodeId = React.useMemo(
    () => graph.nodes.find((n) => n.role === "layer")?.id ?? graph.nodes[0]?.id ?? "",
    [graph.nodes]
  );

  const [studioOpen, setStudioOpen] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string>(defaultNodeId);
  const [simulating, setSimulating] = React.useState(false);
  const [direction, setDirection] = React.useState<FlowLayoutDirection>("auto");
  const [zoom, setZoom] = React.useState(1);
  const [pan, setPan] = React.useState({ x: 0, y: 0 });
  const [dragging, setDragging] = React.useState(false);
  const [exportingSvg, setExportingSvg] = React.useState(false);
  const [exportedRecently, setExportedRecently] = React.useState(false);
  const [fitPulse, setFitPulse] = React.useState(false);

  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const dragOriginRef = React.useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const layout = React.useMemo(() => computeVisualFlowLayout(graph, { direction }), [graph, direction]);
  const selectedNode = graph.nodes.find((n) => n.id === selectedId) ?? graph.nodes[0];
  const activeStepIdx = Math.max(0, graph.steps.findIndex((s) => s.nodeId === selectedId));
  const neighbors = useNodeNeighbors(graph, selectedNode);

  React.useEffect(() => {
    if (!graph.nodes.some((n) => n.id === selectedId)) setSelectedId(defaultNodeId);
  }, [graph.nodes, selectedId, defaultNodeId]);

  const fitToViewport = React.useCallback(
    (withFeedback = false) => {
      const vp = viewportRef.current;
      if (!vp || vp.clientWidth < 80 || vp.clientHeight < 80) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      const availW = Math.max(240, vp.clientWidth - 36);
      const availH = Math.max(220, vp.clientHeight - 28);
      const fitScale = Math.min(availW / layout.width, availH / layout.height, 1.45);
      setZoom(Math.max(0.5, Math.min(1.45, Number(fitScale.toFixed(2)))));
      setPan({ x: 0, y: 0 });
      if (withFeedback) {
        setFitPulse(true);
        window.setTimeout(() => setFitPulse(false), 450);
      }
    },
    [layout.width, layout.height]
  );

  React.useEffect(() => {
    if (!studioOpen) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => fitToViewport(false));
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [studioOpen, layout.direction, fitToViewport]);

  React.useEffect(() => {
    if (!studioOpen || !simulating || graph.steps.length === 0) return;
    let stepIdx = Math.max(0, graph.steps.findIndex((s) => s.nodeId === selectedId));
    const timer = window.setInterval(() => {
      stepIdx = (stepIdx + 1) % graph.steps.length;
      setSelectedId(graph.steps[stepIdx].nodeId);
    }, 1050);
    return () => window.clearInterval(timer);
  }, [studioOpen, simulating, graph.steps, selectedId]);

  React.useEffect(() => {
    if (!studioOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSimulating(false);
        setStudioOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [studioOpen]);

  const closeStudio = () => {
    setSimulating(false);
    setStudioOpen(false);
  };

  const handleStep = (delta: number) => {
    if (graph.steps.length === 0) return;
    setSimulating(false);
    setSelectedId(graph.steps[(activeStepIdx + delta + graph.steps.length) % graph.steps.length].nodeId);
  };

  const handleExportSvg = async () => {
    if (!svgRef.current || exportingSvg) return;
    setExportingSvg(true);
    try {
      const ok = await serializeAndExportSvg(svgRef.current, graph.title, layout.width, layout.height);
      if (ok) {
        setExportedRecently(true);
        window.setTimeout(() => setExportedRecently(false), 1800);
      }
    } catch {
      toast.error("Failed to export SVG");
    } finally {
      setExportingSvg(false);
    }
  };

  const handleAskSelected = () => {
    if (!selectedNode || !onAskAboutNode) return;
    const summary =
      selectedNode.details.length > 0
        ? `${selectedNode.badge} · ${selectedNode.label}: ${selectedNode.details.join("; ")}`
        : `${selectedNode.badge} · ${selectedNode.label}${selectedNode.sublabel ? ` (${selectedNode.sublabel})` : ""}`;
    closeStudio();
    onAskAboutNode(summary);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element | null)?.closest("[data-flow-node='true']")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    setPan({ x: origin.panX + (e.clientX - origin.x), y: origin.panY + (e.clientY - origin.y) });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    dragOriginRef.current = null;
    setDragging(false);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  const sourceBadge =
    lang?.trim() || (graph.sourceKind === "mermaid" ? "mermaid" : graph.sourceKind === "flow-json" ? "flow" : "diagram");
  const detailLine =
    selectedNode?.details.length > 0
      ? selectedNode.details.join(" · ")
      : selectedNode?.sublabel || `${graph.nodes.length} nodes · ${graph.edges.length} flows`;

  const studioOverlay =
    typeof document !== "undefined"
      ? createPortal(
          <AnimatePresence>
            {studioOpen && (
              <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
                onClick={closeStudio}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.975, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 6 }} transition={springs.smooth}
                  onClick={(e) => e.stopPropagation()}
                  className="flex h-[90vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl dark:border-white/[0.09] dark:bg-[#101013]"
                >
                  <StudioHeaderBar
                    graph={graph} sourceBadge={sourceBadge} rawCode={rawCode} simulating={simulating}
                    activeStepIdx={activeStepIdx} direction={layout.direction} zoom={zoom} fitPulse={fitPulse}
                    exportingSvg={exportingSvg} exportedRecently={exportedRecently}
                    onToggleSimulate={() => setSimulating((v) => !v)} onStep={handleStep}
                    onToggleDirection={() =>
                      setDirection((cur) => (cur === "auto" ? (layout.direction === "horizontal" ? "vertical" : "horizontal") : cur === "horizontal" ? "vertical" : "horizontal"))
                    }
                    onZoomChange={(delta) => setZoom((z) => Math.max(0.35, Math.min(2.2, Number((z + delta).toFixed(2)))))}
                    onResetZoom={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
                    onFit={() => fitToViewport(true)} onExportSvg={() => void handleExportSvg()} onClose={closeStudio}
                  />

                  <div className="flex min-h-0 flex-1 flex-col">
                    <div
                      ref={viewportRef}
                      onPointerDown={handlePointerDown} onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}
                      onWheel={(e) => {
                        e.preventDefault();
                        const factor = e.deltaY < 0 ? 1.09 : 0.92;
                        setZoom((prev) => Math.max(0.35, Math.min(2.2, Number((prev * factor).toFixed(2)))));
                      }}
                      className={cn(
                        "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#f7f7f9] text-foreground dark:bg-[#0b0b0e]",
                        dragging ? "cursor-grabbing" : "cursor-grab"
                      )}
                    >
                      <div
                        aria-hidden
                        style={{ background: "radial-gradient(ellipse 68% 62% at 50% 44%, rgba(255,255,255,0.045) 0%, rgba(11,11,14,0) 70%)" }}
                        className="pointer-events-none absolute inset-0 hidden dark:block dark:shadow-[inset_0_0_120px_rgba(0,0,0,0.65)]"
                      />
                      {/* B1 Vignette-Masked Micro-Dots Layer */}
                      <div
                        aria-hidden
                        style={{
                          backgroundImage: "radial-gradient(color-mix(in srgb, currentColor 12%, transparent) 1px, transparent 1px)",
                          backgroundSize: "22px 22px",
                          maskImage: "radial-gradient(ellipse 75% 75% at 50% 50%, black 25%, transparent 92%)",
                          WebkitMaskImage: "radial-gradient(ellipse 75% 75% at 50% 50%, black 25%, transparent 92%)",
                        }}
                        className="pointer-events-none absolute inset-0"
                      />
                      <div
                        className="relative z-10"
                        style={{
                          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                          transformOrigin: "center center",
                          transition: dragging ? "none" : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
                        }}
                      >
                        <StudioFlowSvg
                          graph={graph} layout={layout} selectedId={selectedId} simulating={simulating}
                          onSelectNode={(id) => { setSimulating(false); setSelectedId(id); }} svgRef={svgRef}
                        />
                      </div>
                      <div className="pointer-events-none absolute right-3 bottom-2.5 z-10 rounded-full border border-border/50 bg-card/70 px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground/75 backdrop-blur-sm">
                        Drag · Scroll
                      </div>
                    </div>

                    {selectedNode && (
                      <StudioNodeInspector
                        selectedNode={selectedNode} detailLine={detailLine} neighbors={neighbors}
                        onSelectNeighbor={(id) => { setSimulating(false); setSelectedId(id); }}
                        onAskSelected={onAskAboutNode ? handleAskSelected : undefined}
                      />
                    )}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )
      : null;

  return (
    <>
      <div className="my-3 flex items-center justify-between gap-3 rounded-xl border border-border/90 bg-card/55 px-3.5 py-2.5 transition-colors hover:border-foreground/20">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-secondary/55 text-foreground/80">
            <GitBranch className="size-3.5 stroke-[1.75]" />
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">{graph.title}</span>
            <span className="shrink-0 text-[11.5px] text-muted-foreground">· {graph.nodes.length} nodes</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <CopyButton value={rawCode} copyLabel="Copy source" copiedLabel="Copied" size="sm" variant="ghost" className="h-7 w-7 text-muted-foreground" />
          <button
            type="button"
            onClick={() => setStudioOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-foreground/[0.13] bg-foreground/[0.055] px-2.5 text-[11.5px] font-medium text-foreground/90 transition-colors hover:border-foreground/[0.24] hover:bg-foreground/[0.105] hover:text-foreground"
          >
            <Maximize2 className="size-3 opacity-80" />
            <span>Open Graph</span>
          </button>
        </div>
      </div>
      {studioOverlay}
    </>
  );
});
