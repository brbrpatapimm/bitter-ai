"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownUp,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Code2,
  CornerDownRight,
  Download,
  GitBranch,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  Scan,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import { springs } from "@/lib/motion";
import {
  computeVisualFlowLayout,
  type FlowLayoutDirection,
  type LayoutEdge,
  type VisualFlowGraph,
  type VisualFlowNode,
} from "@/lib/visual-flow-parser";

interface VisualFlowCanvasProps {
  graph: VisualFlowGraph;
  rawCode: string;
  lang?: string;
  onAskAboutNode?: (snippet: string) => void;
}

function collectRelatedNodeIds(
  selectedId: string,
  edges: LayoutEdge[]
): { relatedNodes: Set<string>; activeEdgeIds: Set<string> } {
  const relatedNodes = new Set<string>([selectedId]);
  const activeEdgeIds = new Set<string>();

  const upQueue = [selectedId];
  const visitedUp = new Set<string>([selectedId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const e of edges) {
      if (e.to === cur) {
        activeEdgeIds.add(e.id);
        relatedNodes.add(e.from);
        if (!visitedUp.has(e.from)) {
          visitedUp.add(e.from);
          upQueue.push(e.from);
        }
      }
    }
  }

  for (const e of edges) {
    if (e.from === selectedId) {
      activeEdgeIds.add(e.id);
      relatedNodes.add(e.to);
    }
  }

  return { relatedNodes, activeEdgeIds };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findMatchingSourceLines(
  rawLines: string[],
  node: VisualFlowNode | undefined
): Set<number> {
  const matched = new Set<number>();
  if (!node) return matched;

  const idClean = node.id.trim();
  const labelClean = node.label.trim().toLowerCase();
  const shortLabel = labelClean.slice(0, 18);
  const idRe =
    idClean.length >= 1
      ? new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRegExp(idClean)}(?:\\s*[\\[\\(\\{\\->=:]|$)`)
      : null;

  rawLines.forEach((line, idx) => {
    const lower = line.toLowerCase();
    if (labelClean.length >= 3 && lower.includes(labelClean)) {
      matched.add(idx);
      return;
    }
    if (shortLabel.length >= 6 && lower.includes(shortLabel)) {
      matched.add(idx);
      return;
    }
    if (idRe && idRe.test(line)) {
      matched.add(idx);
    }
  });

  return matched;
}

function findNodeForSourceLine(
  line: string,
  nodes: VisualFlowNode[]
): VisualFlowNode | null {
  const lower = line.toLowerCase();
  for (const node of nodes) {
    const lbl = node.label.trim().toLowerCase();
    if (lbl.length >= 3 && lower.includes(lbl)) return node;
  }
  for (const node of nodes) {
    const idClean = node.id.trim();
    if (!idClean) continue;
    const re = new RegExp(
      `(?:^|[^A-Za-z0-9_])${escapeRegExp(idClean)}(?:\\s*[\\[\\(\\{\\->=:]|$)`
    );
    if (re.test(line)) return node;
  }
  return null;
}

interface StudioSvgProps {
  graph: VisualFlowGraph;
  layout: ReturnType<typeof computeVisualFlowLayout>;
  selectedId: string;
  simulating: boolean;
  onSelectNode: (id: string) => void;
  svgRef: React.RefObject<SVGSVGElement | null>;
}

function StudioFlowSvg({
  graph,
  layout,
  selectedId,
  simulating,
  onSelectNode,
  svgRef,
}: StudioSvgProps) {
  const filterId = React.useId().replace(/:/g, "");
  const pathRefs = React.useRef<Map<string, SVGPathElement>>(new Map());
  const beadRefs = React.useRef<Map<string, SVGCircleElement>>(new Map());
  const phasesRef = React.useRef<Map<string, number>>(new Map());

  const { relatedNodes, activeEdgeIds } = React.useMemo(
    () => collectRelatedNodeIds(selectedId, layout.edges),
    [selectedId, layout.edges]
  );

  const simulatingRef = React.useRef(simulating);
  const activeEdgesRef = React.useRef(activeEdgeIds);
  simulatingRef.current = simulating;
  activeEdgesRef.current = activeEdgeIds;

  React.useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    layout.edges.forEach((edge, idx) => {
      if (!phasesRef.current.has(edge.id)) {
        phasesRef.current.set(edge.id, (idx * 0.17) % 1);
      }
    });

    const tick = (now: number) => {
      if (document.hidden) {
        lastTs = now;
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const mult = simulatingRef.current ? 1.8 : 1.0;

      for (const edge of layout.edges) {
        const pathEl = pathRefs.current.get(edge.id);
        const beadEl = beadRefs.current.get(edge.id);
        if (!pathEl || !beadEl) continue;

        let len = 0;
        try {
          len = pathEl.getTotalLength();
        } catch {
          len = 0;
        }
        if (len <= 0) continue;

        const prevPhase = phasesRef.current.get(edge.id) ?? 0;
        const nextPhase = (prevPhase + dt * 0.24 * mult) % 1;
        phasesRef.current.set(edge.id, nextPhase);

        const pt = pathEl.getPointAtLength(nextPhase * len);
        beadEl.setAttribute("cx", pt.x.toFixed(1));
        beadEl.setAttribute("cy", pt.y.toFixed(1));

        const isActive = simulatingRef.current || activeEdgesRef.current.has(edge.id);
        beadEl.setAttribute("opacity", isActive ? "0.92" : "0.26");
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (!document.hidden && rafId === 0) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (!document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [layout.edges]);

  return (
    <svg
      ref={svgRef}
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={graph.title}
      className="block select-none overflow-visible text-foreground"
    >
      <defs>
        <filter
          id={`bitter-bead-${filterId}`}
          x="-60%"
          y="-60%"
          width="220%"
          height="220%"
        >
          <feGaussianBlur stdDeviation="2.1" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <marker
          id={`bitter-arrow-active-${filterId}`}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="5.5"
          markerHeight="5.5"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" fillOpacity="0.7" />
        </marker>
        <marker
          id={`bitter-arrow-dim-${filterId}`}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="5.5"
          markerHeight="5.5"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" fillOpacity="0.22" />
        </marker>
      </defs>

      {/* Cubic Bézier Paths + Arrowheads + Glowing Signal Beads + Label Pills */}
      <g>
        {layout.edges.map((edge) => {
          const isActive = activeEdgeIds.has(edge.id);
          const trimmedLabel = edge.label
            ? edge.label.length > 26
              ? `${edge.label.slice(0, 25)}…`
              : edge.label
            : "";
          const pillW = trimmedLabel ? Math.max(36, trimmedLabel.length * 6.1 + 14) : 0;

          return (
            <g key={edge.id}>
              <path
                ref={(el) => {
                  if (el) pathRefs.current.set(edge.id, el);
                  else pathRefs.current.delete(edge.id);
                }}
                d={edge.pathD}
                fill="none"
                stroke="currentColor"
                strokeOpacity={isActive ? 0.56 : 0.16}
                strokeWidth={isActive ? 1.5 : 1.1}
                strokeDasharray={edge.isFeedback ? "4 3" : undefined}
                markerEnd={`url(#${isActive ? `bitter-arrow-active-${filterId}` : `bitter-arrow-dim-${filterId}`})`}
                className="transition-[stroke-opacity,stroke-width] duration-200"
              />
              <circle
                ref={(el) => {
                  if (el) beadRefs.current.set(edge.id, el);
                  else beadRefs.current.delete(edge.id);
                }}
                cx={edge.startX}
                cy={edge.startY}
                r={isActive ? 2.4 : 1.9}
                fill="currentColor"
                filter={`url(#bitter-bead-${filterId})`}
                opacity={isActive ? 0.92 : 0.26}
              />
              {trimmedLabel && (
                <g>
                  <rect
                    x={edge.labelX - pillW / 2}
                    y={edge.labelY - 10}
                    width={pillW}
                    height={17}
                    rx={5}
                    fill="var(--background)"
                    fillOpacity={0.92}
                    stroke="currentColor"
                    strokeOpacity={isActive ? 0.22 : 0.09}
                    strokeWidth={0.85}
                  />
                  <text
                    x={edge.labelX}
                    y={edge.labelY + 1.5}
                    textAnchor="middle"
                    fill="currentColor"
                    fillOpacity={isActive ? 0.86 : 0.52}
                    fontSize="9.5"
                    className="font-mono"
                  >
                    {trimmedLabel}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </g>

      {/* Frameless Ghost Outline Nodes (1-2 line crisp wrapping) */}
      <g>
        {layout.nodes.map((node) => {
          const isSelected = node.id === selectedId;
          const isRelated = relatedNodes.has(node.id);
          const isDimmed = !isRelated;
          const lines = node.lines.length > 0 ? node.lines : [node.label];

          return (
            <g
              key={node.id}
              data-flow-node="true"
              role="button"
              tabIndex={0}
              aria-label={`${node.badge}: ${node.label}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode(node.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectNode(node.id);
                }
              }}
              style={{ opacity: isDimmed ? 0.34 : 1 }}
              className="group/gnode cursor-pointer outline-none transition-opacity duration-200"
            >
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={11}
                fill="var(--background)"
                fillOpacity={0.88}
              />
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={11}
                fill="currentColor"
                fillOpacity={isSelected ? 0.095 : 0.025}
                stroke="currentColor"
                strokeOpacity={isSelected ? 0.8 : 0.16}
                strokeWidth={isSelected ? 1.35 : 1}
                className="transition-[fill-opacity,stroke-opacity] duration-150 group-hover/gnode:[fill-opacity:0.06] group-hover/gnode:[stroke-opacity:0.42]"
              />

              {/* Subtle monochrome status dot */}
              <circle
                cx={node.x + 15}
                cy={node.y + node.height / 2}
                r={isSelected ? 2.8 : 2.2}
                fill="currentColor"
                fillOpacity={isSelected ? 0.96 : 0.45}
              />

              {/* Crisp 1- or 2-line Cupertino typography */}
              {lines.length === 1 ? (
                <text
                  x={node.x + 26}
                  y={node.y + node.height / 2 + 4}
                  fill="currentColor"
                  fillOpacity={isSelected ? 0.98 : 0.9}
                  fontSize="12"
                  fontWeight={isSelected ? 600 : 500}
                  letterSpacing="-0.012em"
                >
                  {lines[0]}
                </text>
              ) : (
                <text
                  x={node.x + 26}
                  y={node.y + node.height / 2 - 3.5}
                  fill="currentColor"
                  fillOpacity={isSelected ? 0.98 : 0.9}
                  fontSize="11.5"
                  fontWeight={isSelected ? 600 : 500}
                  letterSpacing="-0.012em"
                >
                  <tspan x={node.x + 26} dy="0">
                    {lines[0]}
                  </tspan>
                  <tspan x={node.x + 26} dy="15">
                    {lines[1]}
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export const VisualFlowCanvas = React.memo(function VisualFlowCanvas({
  graph,
  rawCode,
  lang,
  onAskAboutNode,
}: VisualFlowCanvasProps) {
  const defaultNodeId = React.useMemo(() => {
    const firstLayer = graph.nodes.find((n) => n.role === "layer");
    return firstLayer?.id ?? graph.nodes[0]?.id ?? "";
  }, [graph.nodes]);

  const [studioOpen, setStudioOpen] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string>(defaultNodeId);
  const [simulating, setSimulating] = React.useState(false);
  const [direction, setDirection] = React.useState<FlowLayoutDirection>("auto");
  const [showSource, setShowSource] = React.useState(true);
  const [zoom, setZoom] = React.useState(1);
  const [pan, setPan] = React.useState({ x: 0, y: 0 });
  const [dragging, setDragging] = React.useState(false);

  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const sourceLineRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map());
  const dragOriginRef = React.useRef<{ x: number; y: number; panX: number; panY: number } | null>(
    null
  );

  const layout = React.useMemo(
    () => computeVisualFlowLayout(graph, { direction }),
    [graph, direction]
  );

  const rawLines = React.useMemo(() => rawCode.replace(/\r\n/g, "\n").split("\n"), [rawCode]);

  const selectedNode =
    graph.nodes.find((n) => n.id === selectedId) ?? graph.nodes[0];

  const matchedSourceLines = React.useMemo(
    () => findMatchingSourceLines(rawLines, selectedNode),
    [rawLines, selectedNode]
  );

  const activeStepIdx = React.useMemo(() => {
    const idx = graph.steps.findIndex((s) => s.nodeId === selectedId);
    return idx >= 0 ? idx : 0;
  }, [graph.steps, selectedId]);

  const neighbors = React.useMemo(() => {
    if (!selectedNode) return { incoming: [] as VisualFlowNode[], outgoing: [] as VisualFlowNode[] };
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const inIds = new Set<string>();
    const outIds = new Set<string>();
    for (const e of graph.edges) {
      if (e.to === selectedNode.id && e.from !== selectedNode.id) inIds.add(e.from);
      if (e.from === selectedNode.id && e.to !== selectedNode.id) outIds.add(e.to);
    }
    return {
      incoming: Array.from(inIds)
        .map((id) => nodeById.get(id))
        .filter((n): n is VisualFlowNode => Boolean(n)),
      outgoing: Array.from(outIds)
        .map((id) => nodeById.get(id))
        .filter((n): n is VisualFlowNode => Boolean(n)),
    };
  }, [graph.edges, graph.nodes, selectedNode]);

  React.useEffect(() => {
    if (!graph.nodes.some((n) => n.id === selectedId)) {
      setSelectedId(defaultNodeId);
    }
  }, [graph.nodes, selectedId, defaultNodeId]);

  const fitToViewport = React.useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const pad = 44;
    const availW = Math.max(240, vp.clientWidth - pad);
    const availH = Math.max(220, vp.clientHeight - pad);
    const fitScale = Math.min(availW / layout.width, availH / layout.height, 1.12);
    const clamped = Math.max(0.42, Math.min(1.12, Number(fitScale.toFixed(2))));
    setZoom(clamped);
    setPan({ x: 0, y: 0 });
  }, [layout.width, layout.height]);

  React.useEffect(() => {
    if (!studioOpen) return;
    const raf = window.requestAnimationFrame(() => fitToViewport());
    return () => window.cancelAnimationFrame(raf);
  }, [studioOpen, showSource, layout.direction, fitToViewport]);

  React.useEffect(() => {
    if (!studioOpen || !showSource || matchedSourceLines.size === 0) return;
    const firstIdx = Math.min(...Array.from(matchedSourceLines));
    const el = sourceLineRefs.current.get(firstIdx);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [studioOpen, showSource, matchedSourceLines]);

  React.useEffect(() => {
    if (!studioOpen || !simulating || graph.steps.length === 0) return;
    let stepIdx = Math.max(
      0,
      graph.steps.findIndex((s) => s.nodeId === selectedId)
    );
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

  const handleStep = (delta: number) => {
    if (graph.steps.length === 0) return;
    setSimulating(false);
    const nextIdx = (activeStepIdx + delta + graph.steps.length) % graph.steps.length;
    setSelectedId(graph.steps[nextIdx].nodeId);
  };

  const handleExportSvg = () => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const isDark = document.documentElement.classList.contains("dark");
    const fg = isDark ? "#f2f2f5" : "#141418";
    const bg = isDark ? "#0e0e11" : "#fafafa";
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute(
      "style",
      `color:${fg};background:${bg};font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;`
    );
    const serialized = new XMLSerializer()
      .serializeToString(clone)
      .replace(/var\(--background\)/g, bg);
    const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = graph.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    a.href = url;
    a.download = `${safeName || "bitter-flow"}.svg`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleAskSelected = () => {
    if (!selectedNode || !onAskAboutNode) return;
    const summary =
      selectedNode.details.length > 0
        ? `${selectedNode.badge} · ${selectedNode.label}: ${selectedNode.details.join("; ")}`
        : `${selectedNode.badge} · ${selectedNode.label}${selectedNode.sublabel ? ` (${selectedNode.sublabel})` : ""}`;
    setSimulating(false);
    setStudioOpen(false);
    onAskAboutNode(summary);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest("[data-flow-node='true']")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    setPan({
      x: origin.panX + (e.clientX - origin.x),
      y: origin.panY + (e.clientY - origin.y),
    });
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current) {
      dragOriginRef.current = null;
      setDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    setZoom((prev) => Math.max(0.35, Math.min(2.2, Number((prev * factor).toFixed(2)))));
  };

  const previewTrail = React.useMemo(() => {
    const labels = graph.nodes.map((n) => n.label);
    if (labels.length <= 3) return labels.join(" → ");
    return `${labels[0]} → ${labels[1]} → … → ${labels[labels.length - 1]}`;
  }, [graph.nodes]);

  const sourceBadge =
    lang?.trim() ||
    (graph.sourceKind === "mermaid"
      ? "mermaid"
      : graph.sourceKind === "flow-json"
        ? "flow"
        : "diagram");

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
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-md"
                onClick={() => {
                  setSimulating(false);
                  setStudioOpen(false);
                }}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.975, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 6 }}
                  transition={springs.smooth}
                  onClick={(e) => e.stopPropagation()}
                  className="flex h-[90vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
                >
                  {/* Top Studio Header Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                        {graph.title}
                      </span>
                      <span className="rounded-md border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {sourceBadge}
                      </span>
                      <span className="hidden text-xs text-muted-foreground sm:inline">
                        {graph.nodes.length} nodes · {graph.edges.length} flows
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Simulate + Step Walk */}
                      <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/35 p-0.5">
                        <button
                          type="button"
                          onClick={() => setSimulating((v) => !v)}
                          className={cn(
                            "inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors",
                            simulating
                              ? "bg-foreground text-background"
                              : "text-foreground/90 hover:bg-secondary"
                          )}
                        >
                          {simulating ? (
                            <Pause className="size-2.5 fill-current" />
                          ) : (
                            <Play className="size-2.5 fill-current" />
                          )}
                          <span>{simulating ? "Pause" : "Simulate"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStep(-1)}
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
                          onClick={() => handleStep(1)}
                          title="Next step"
                          aria-label="Next step"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <ChevronRight className="size-3.5" />
                        </button>
                      </div>

                      {/* Orientation Toggle (LR / TB) */}
                      <button
                        type="button"
                        onClick={() =>
                          setDirection((cur) =>
                            cur === "auto"
                              ? layout.direction === "horizontal"
                                ? "vertical"
                                : "horizontal"
                              : cur === "horizontal"
                                ? "vertical"
                                : "horizontal"
                          )
                        }
                        title="Switch Horizontal (LR) / Vertical (TB)"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-secondary/35 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        {layout.direction === "horizontal" ? (
                          <ArrowLeftRight className="size-3" />
                        ) : (
                          <ArrowDownUp className="size-3" />
                        )}
                        <span className="font-mono text-[10.5px]">
                          {layout.direction === "horizontal" ? "LR" : "TB"}
                        </span>
                      </button>

                      {/* Zoom & Fit Controls */}
                      <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/35 p-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(2))))
                          }
                          title="Zoom out"
                          aria-label="Zoom out"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <Minus className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setZoom(1);
                            setPan({ x: 0, y: 0 });
                          }}
                          title="Reset 100%"
                          className="h-6 min-w-[42px] rounded-md px-1 font-mono text-[10.5px] tabular-nums text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          {Math.round(zoom * 100)}%
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))
                          }
                          title="Zoom in"
                          aria-label="Zoom in"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <Plus className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={fitToViewport}
                          title="Fit diagram to canvas"
                          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <Scan className="size-3" />
                          <span>Fit</span>
                        </button>
                      </div>

                      {/* Dual-Pane Live Source Toggle */}
                      <button
                        type="button"
                        onClick={() => setShowSource((v) => !v)}
                        title="Toggle Live Source pane"
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition-colors",
                          showSource
                            ? "border-foreground/25 bg-foreground/10 text-foreground"
                            : "border-border/80 bg-secondary/35 text-muted-foreground hover:bg-secondary hover:text-foreground"
                        )}
                      >
                        <Code2 className="size-3" />
                        <span>Source</span>
                      </button>

                      {/* Export SVG */}
                      <button
                        type="button"
                        onClick={handleExportSvg}
                        title="Download standalone SVG"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-secondary/35 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        <Download className="size-3" />
                        <span>SVG</span>
                      </button>

                      <CopyButton
                        value={rawCode}
                        copyLabel="Copy source"
                        copiedLabel="Copied"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                      >
                        Copy
                      </CopyButton>

                      <button
                        type="button"
                        onClick={() => {
                          setSimulating(false);
                          setStudioOpen(false);
                        }}
                        aria-label="Close Open Graph Studio"
                        title="Close (Esc)"
                        className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>

                  {/* Dual-Pane Body: Interactive Graph Canvas (Left) + Live Source (Right) */}
                  <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                    {/* Left: Interactive Pan & Zoom Dot-Grid Canvas */}
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                      <div
                        ref={viewportRef}
                        onPointerDown={handleCanvasPointerDown}
                        onPointerMove={handleCanvasPointerMove}
                        onPointerUp={handleCanvasPointerUp}
                        onPointerCancel={handleCanvasPointerUp}
                        onWheel={handleCanvasWheel}
                        style={{
                          backgroundImage:
                            "radial-gradient(color-mix(in srgb, currentColor 11%, transparent) 1px, transparent 1px)",
                          backgroundSize: "20px 20px",
                        }}
                        className={cn(
                          "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-background text-foreground",
                          dragging ? "cursor-grabbing" : "cursor-grab"
                        )}
                      >
                        <div
                          style={{
                            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                            transformOrigin: "center center",
                            transition: dragging ? "none" : "transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
                          }}
                        >
                          <StudioFlowSvg
                            graph={graph}
                            layout={layout}
                            selectedId={selectedId}
                            simulating={simulating}
                            onSelectNode={(id) => {
                              setSimulating(false);
                              setSelectedId(id);
                            }}
                            svgRef={svgRef}
                          />
                        </div>

                        <div className="pointer-events-none absolute right-3 bottom-2.5 rounded-full border border-border/50 bg-card/70 px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground/75 backdrop-blur-sm">
                          Drag · Scroll
                        </div>
                      </div>

                      {/* Bottom Hairline Node Inspector Bar */}
                      {selectedNode && (
                        <div className="border-t border-border bg-card/90 px-4 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="rounded border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                                  {selectedNode.badge}
                                </span>
                                <span className="font-medium text-foreground">
                                  {selectedNode.label}
                                </span>
                                <span className="text-muted-foreground opacity-50">·</span>
                                <span className="truncate text-muted-foreground">
                                  {detailLine}
                                </span>
                              </div>

                              {(neighbors.incoming.length > 0 ||
                                neighbors.outgoing.length > 0) && (
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                  {neighbors.incoming.map((n) => (
                                    <button
                                      key={`in-${n.id}`}
                                      type="button"
                                      onClick={() => {
                                        setSimulating(false);
                                        setSelectedId(n.id);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
                                    >
                                      <span className="opacity-60">←</span>
                                      <span className="max-w-[160px] truncate">{n.label}</span>
                                    </button>
                                  ))}
                                  {neighbors.outgoing.map((n) => (
                                    <button
                                      key={`out-${n.id}`}
                                      type="button"
                                      onClick={() => {
                                        setSimulating(false);
                                        setSelectedId(n.id);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
                                    >
                                      <span className="opacity-60">→</span>
                                      <span className="max-w-[160px] truncate">{n.label}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            {onAskAboutNode && (
                              <button
                                type="button"
                                onClick={handleAskSelected}
                                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-foreground/20 bg-foreground px-2.5 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90"
                              >
                                <CornerDownRight className="size-3" />
                                <span>Ask Node</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Right: Minimalist Editorial Live Source Pane (Dual-Pane) */}
                    {showSource && (
                      <div className="flex h-[34%] w-full shrink-0 flex-col border-t border-border/80 bg-background/60 lg:h-full lg:w-[32%] lg:min-w-[290px] lg:max-w-[420px] lg:border-t-0 lg:border-l">
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="text-[11.5px] font-medium tracking-tight text-foreground/85">
                              Source
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground/60">
                              {sourceBadge}
                            </span>
                          </div>
                          <CopyButton
                            value={rawCode}
                            copyLabel="Copy source"
                            copiedLabel="Copied"
                            size="sm"
                            variant="ghost"
                            className="h-6 w-6 text-muted-foreground/70 hover:text-foreground"
                          />
                        </div>

                        <div className="min-h-0 flex-1 overflow-auto px-2 pb-4 font-mono text-[12px] leading-[1.65]">
                          {rawLines.map((line, idx) => {
                            const isHighlighted = matchedSourceLines.has(idx);
                            const linkedNode = findNodeForSourceLine(line, graph.nodes);
                            return (
                              <button
                                key={idx}
                                ref={(el) => {
                                  if (el) sourceLineRefs.current.set(idx, el);
                                  else sourceLineRefs.current.delete(idx);
                                }}
                                type="button"
                                onClick={() => {
                                  if (linkedNode) {
                                    setSimulating(false);
                                    setSelectedId(linkedNode.id);
                                  }
                                }}
                                className={cn(
                                  "flex w-full items-start gap-3 border-l-[1.5px] py-1 pr-3 pl-2.5 text-left transition-colors duration-150",
                                  isHighlighted
                                    ? "border-foreground/75 bg-foreground/[0.055] text-foreground"
                                    : "border-transparent text-muted-foreground/70 hover:bg-foreground/[0.025] hover:text-foreground/90",
                                  linkedNode ? "cursor-pointer" : "cursor-default"
                                )}
                              >
                                <span
                                  className={cn(
                                    "w-4 shrink-0 select-none text-right text-[10.5px] tabular-nums transition-opacity",
                                    isHighlighted ? "opacity-65" : "opacity-25"
                                  )}
                                >
                                  {idx + 1}
                                </span>
                                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                  {line || " "}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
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
      {/* 08 · Minimalist Chat Trigger Card — keeps chat crisp & opens Dual-Pane Studio on click */}
      <div className="my-3 flex items-center justify-between gap-3 rounded-xl border border-border/90 bg-card/60 px-3.5 py-2.5 transition-colors hover:border-foreground/20">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-secondary/55 text-foreground/80">
            <GitBranch className="size-3.5 stroke-[1.75]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13px] font-medium text-foreground">
                {graph.title}
              </span>
              <span className="shrink-0 rounded border border-border/80 bg-secondary/50 px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                {sourceBadge}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                · {graph.nodes.length} nodes
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80">
              {previewTrail}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <CopyButton
            value={rawCode}
            copyLabel="Copy source"
            copiedLabel="Copied"
            size="sm"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground"
          />
          <button
            type="button"
            onClick={() => setStudioOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-2.5 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90"
          >
            <Maximize2 className="size-3" />
            <span>Open Graph</span>
          </button>
        </div>
      </div>

      {studioOverlay}
    </>
  );
});
