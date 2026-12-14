"use client";

import * as React from "react";
import { Maximize2, Pause, Play, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import { springs } from "@/lib/motion";
import {
  computeVisualFlowLayout,
  type LayoutEdge,
  type VisualFlowGraph,
} from "@/lib/visual-flow-parser";

interface VisualFlowCanvasProps {
  graph: VisualFlowGraph;
  rawCode: string;
  lang?: string;
  onAskAboutNode?: (snippet: string) => void;
}

function truncateLabel(text: string, maxWidthPx: number): string {
  const approxChars = Math.max(10, Math.floor((maxWidthPx - 36) / 6.7));
  if (text.length <= approxChars) return text;
  return `${text.slice(0, approxChars - 1)}…`;
}

function collectRelatedNodeIds(
  selectedId: string,
  edges: LayoutEdge[]
): { relatedNodes: Set<string>; activeEdgeIds: Set<string> } {
  const relatedNodes = new Set<string>([selectedId]);
  const activeEdgeIds = new Set<string>();

  // Walk upstream ancestors (so clicking Layer 1 also illuminates Hub <- Client)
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

  // Include immediate outgoing branches from selected node
  for (const e of edges) {
    if (e.from === selectedId) {
      activeEdgeIds.add(e.id);
      relatedNodes.add(e.to);
    }
  }

  return { relatedNodes, activeEdgeIds };
}

interface FlowSvgProps {
  graph: VisualFlowGraph;
  selectedId: string;
  simulating: boolean;
  onSelectNode: (id: string) => void;
  expanded?: boolean;
}

function GhostOutlineFlowSvg({
  graph,
  selectedId,
  simulating,
  onSelectNode,
  expanded = false,
}: FlowSvgProps) {
  const layout = React.useMemo(() => computeVisualFlowLayout(graph), [graph]);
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

  // Silky 60fps requestAnimationFrame signal bead loop along real SVG Bézier paths
  // (immune to Windows prefers-reduced-motion: reduce CSS overrides; pauses when tab is hidden)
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
      const mult = simulatingRef.current ? 1.85 : 1.0;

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
        const nextPhase = (prevPhase + dt * 0.28 * mult) % 1;
        phasesRef.current.set(edge.id, nextPhase);

        const pt = pathEl.getPointAtLength(nextPhase * len);
        beadEl.setAttribute("cx", pt.x.toFixed(1));
        beadEl.setAttribute("cy", pt.y.toFixed(1));

        const isActive = simulatingRef.current || activeEdgesRef.current.has(edge.id);
        beadEl.setAttribute("opacity", isActive ? "0.9" : "0.28");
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
    <div
      className={cn(
        "w-full overflow-x-auto no-scrollbar",
        expanded ? "py-2" : "py-0.5"
      )}
    >
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label={graph.title}
        className={cn(
          "block h-auto w-full select-none text-foreground",
          !expanded && layout.width > 740 && "min-w-[660px]"
        )}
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
        </defs>

        {/* Cubic Bézier Paths + Flowing Signal Beads */}
        <g>
          {layout.edges.map((edge) => {
            const isActive = activeEdgeIds.has(edge.id);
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
                  strokeOpacity={isActive ? 0.52 : 0.13}
                  strokeWidth={isActive ? 1.45 : 1.05}
                  className="transition-[stroke-opacity,stroke-width] duration-200"
                />
                <circle
                  ref={(el) => {
                    if (el) beadRefs.current.set(edge.id, el);
                    else beadRefs.current.delete(edge.id);
                  }}
                  cx={edge.startX}
                  cy={edge.startY}
                  r={isActive ? 2.25 : 1.85}
                  fill="currentColor"
                  filter={`url(#bitter-bead-${filterId})`}
                  opacity={isActive ? 0.9 : 0.28}
                />
                {edge.label && (
                  <text
                    x={edge.labelX}
                    y={edge.labelY}
                    textAnchor="middle"
                    fill="currentColor"
                    fillOpacity={isActive ? 0.68 : 0.42}
                    fontSize="9.5"
                    className="font-mono"
                  >
                    {edge.label.length > 26 ? `${edge.label.slice(0, 25)}…` : edge.label}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* Frameless Ghost Outline Nodes */}
        <g>
          {layout.nodes.map((node) => {
            const isSelected = node.id === selectedId;
            const isRelated = relatedNodes.has(node.id);
            const isDimmed = !isRelated;

            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`${node.badge}: ${node.label}`}
                onClick={() => onSelectNode(node.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
                style={{ opacity: isDimmed ? 0.36 : 1 }}
                className="group/gnode cursor-pointer outline-none transition-opacity duration-200"
              >
                {/* Ghost translucent outline card */}
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.width}
                  height={node.height}
                  rx={11}
                  fill="currentColor"
                  fillOpacity={isSelected ? 0.085 : 0.018}
                  stroke="currentColor"
                  strokeOpacity={isSelected ? 0.78 : 0.14}
                  strokeWidth={isSelected ? 1.2 : 1}
                  className="transition-[fill-opacity,stroke-opacity] duration-150 group-hover/gnode:[fill-opacity:0.055] group-hover/gnode:[stroke-opacity:0.38]"
                />

                {/* Subtle status dot */}
                <circle
                  cx={node.x + 14}
                  cy={node.y + node.height / 2}
                  r={isSelected ? 2.5 : 2.1}
                  fill="currentColor"
                  fillOpacity={isSelected ? 0.95 : 0.42}
                />

                {/* Crisp Cupertino label */}
                <text
                  x={node.x + 24}
                  y={node.y + node.height / 2 + 4}
                  fill="currentColor"
                  fillOpacity={isSelected ? 0.98 : 0.88}
                  fontSize="11.5"
                  fontWeight={isSelected ? 550 : 500}
                  letterSpacing="-0.012em"
                >
                  {truncateLabel(node.label, node.width)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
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

  const [selectedId, setSelectedId] = React.useState<string>(defaultNodeId);
  const [viewMode, setViewMode] = React.useState<"visual" | "raw">("visual");
  const [simulating, setSimulating] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [detailsOpen, setDetailsOpen] = React.useState(false);

  React.useEffect(() => {
    if (!graph.nodes.some((n) => n.id === selectedId)) {
      setSelectedId(defaultNodeId);
    }
  }, [graph.nodes, selectedId, defaultNodeId]);

  React.useEffect(() => {
    if (!simulating || graph.steps.length === 0) return;
    let stepIdx = Math.max(
      0,
      graph.steps.findIndex((s) => s.nodeId === selectedId)
    );
    const timer = window.setInterval(() => {
      stepIdx = (stepIdx + 1) % graph.steps.length;
      setSelectedId(graph.steps[stepIdx].nodeId);
    }, 1080);
    return () => window.clearInterval(timer);
  }, [simulating, graph.steps, selectedId]);

  React.useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const selectedNode =
    graph.nodes.find((n) => n.id === selectedId) ?? graph.nodes[0];

  const handleAskSelected = () => {
    if (!selectedNode || !onAskAboutNode) return;
    const summary =
      selectedNode.details.length > 0
        ? `${selectedNode.badge} · ${selectedNode.label}: ${selectedNode.details.join("; ")}`
        : `${selectedNode.badge} · ${selectedNode.label}${selectedNode.sublabel ? ` (${selectedNode.sublabel})` : ""}`;
    onAskAboutNode(summary);
  };

  const detailLine =
    selectedNode?.details.length > 0
      ? selectedNode.details.join(" · ")
      : selectedNode?.sublabel || `${graph.nodes.length} nodes · ${graph.edges.length} flows`;

  return (
    <>
      {/* 05 · Frameless Ghost Outline: blends seamlessly into the chat stream */}
      <div className="my-3.5 max-w-full py-1">
        {/* Whisper top controls */}
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="truncate text-[11.5px] font-normal text-muted-foreground">
            {graph.title}
            <span className="ml-1.5 opacity-65">· klik node</span>
          </span>

          <div className="flex shrink-0 items-center gap-1.5">
            {viewMode === "visual" && (
              <button
                type="button"
                onClick={() => setSimulating((v) => !v)}
                className={cn(
                  "inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors duration-150",
                  simulating
                    ? "border-foreground/20 bg-foreground/10 text-foreground"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                )}
              >
                {simulating ? (
                  <Pause className="size-2.5 fill-current" />
                ) : (
                  <Play className="size-2.5 fill-current" />
                )}
                <span>{simulating ? "Pause" : "Simulate"}</span>
              </button>
            )}

            <div className="inline-flex items-center rounded-[7px] border border-border/80 bg-secondary/40 p-[2px]">
              <button
                type="button"
                onClick={() => setViewMode("visual")}
                className={cn(
                  "rounded-[5px] px-2 py-[2px] text-[11px] font-medium transition-colors duration-150",
                  viewMode === "visual"
                    ? "bg-foreground/12 text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Visual
              </button>
              <button
                type="button"
                onClick={() => {
                  setSimulating(false);
                  setViewMode("raw");
                }}
                className={cn(
                  "rounded-[5px] px-2 py-[2px] text-[11px] font-medium transition-colors duration-150",
                  viewMode === "raw"
                    ? "bg-foreground/12 text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Raw
              </button>
            </div>

            {viewMode === "visual" && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                aria-label="Expand flow diagram"
                title="Expand full view"
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground"
              >
                <Maximize2 className="size-3" />
              </button>
            )}
          </div>
        </div>

        {viewMode === "visual" ? (
          <>
            <GhostOutlineFlowSvg
              graph={graph}
              selectedId={selectedId}
              simulating={simulating}
              onSelectNode={(id) => {
                setSimulating(false);
                if (id === selectedId) {
                  setDetailsOpen((v) => !v);
                } else {
                  setSelectedId(id);
                }
              }}
            />

            {/* Minimalist hairline left-border caption */}
            {selectedNode && (
              <div className="mt-2 border-l-[1.5px] border-foreground/25 pl-2.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailsOpen((v) => !v)}
                    title="Klik untuk melihat daftar detail lengkap"
                    className="min-w-0 flex-1 truncate text-left text-[12px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span className="font-medium text-foreground">
                      {selectedNode.label}
                    </span>
                    <span className="mx-1.5 opacity-50">·</span>
                    <span>{detailLine}</span>
                  </button>

                  {onAskAboutNode && (
                    <button
                      type="button"
                      onClick={handleAskSelected}
                      title="Tanya Bitter AI tentang node ini"
                      className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
                    >
                      Ask
                    </button>
                  )}
                </div>

                <AnimatePresence initial={false}>
                  {detailsOpen && selectedNode.details.length > 1 && (
                    <motion.ul
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      className="mt-1.5 space-y-1 overflow-hidden text-[11.5px] text-muted-foreground"
                    >
                      {selectedNode.details.map((d, i) => (
                        <li key={i} className="leading-snug">
                          • {d}
                        </li>
                      ))}
                    </motion.ul>
                  )}
                </AnimatePresence>
              </div>
            )}
          </>
        ) : (
          <div className="mt-1.5 max-w-full overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex h-8 items-center justify-between border-b border-border bg-secondary/40 px-3 text-xs text-muted-foreground">
              <span className="truncate font-mono">{lang || "diagram"}</span>
              <CopyButton
                value={rawCode}
                variant="ghost"
                size="sm"
                copyLabel="Copy diagram"
                copiedLabel="Copied"
                successTone="neutral"
                className="h-6 px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                Copy
              </CopyButton>
            </div>
            <pre className="max-w-full overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-foreground">
              <code>{rawCode}</code>
            </pre>
          </div>
        )}
      </div>

      {/* Expanded Fullscreen Modal for Complex Wide Diagrams */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setExpanded(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={springs.snappy}
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[88vh] w-full max-w-[960px] flex-col overflow-hidden rounded-2xl border border-border bg-background p-5 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-foreground">
                    {graph.title}
                  </div>
                  {graph.subtitle && (
                    <div className="truncate text-xs text-muted-foreground">
                      {graph.subtitle}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSimulating((v) => !v)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                      simulating
                        ? "border-foreground/25 bg-foreground/10 text-foreground"
                        : "border-border bg-transparent text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {simulating ? (
                      <Pause className="size-3 fill-current" />
                    ) : (
                      <Play className="size-3 fill-current" />
                    )}
                    <span>{simulating ? "Pause" : "Simulate"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpanded(false)}
                    aria-label="Close expanded diagram"
                    className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              </div>

              <div className="overflow-auto py-2">
                <GhostOutlineFlowSvg
                  graph={graph}
                  selectedId={selectedId}
                  simulating={simulating}
                  onSelectNode={(id) => {
                    setSimulating(false);
                    setSelectedId(id);
                  }}
                  expanded
                />
              </div>

              {selectedNode && (
                <div className="mt-3 border-l-[1.5px] border-foreground/25 pl-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-xs font-medium text-foreground">
                      {selectedNode.badge} · {selectedNode.label}
                    </div>
                    {onAskAboutNode && (
                      <button
                        type="button"
                        onClick={() => {
                          handleAskSelected();
                          setExpanded(false);
                        }}
                        className="rounded-md border border-border px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-secondary"
                      >
                        Ask Bitter AI
                      </button>
                    )}
                  </div>
                  {selectedNode.details.length > 0 && (
                    <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">
                      {selectedNode.details.map((d, i) => (
                        <li key={i}>• {d}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
});
