"use client";

import * as React from "react";
import type { computeVisualFlowLayout, LayoutEdge, VisualFlowGraph } from "@/lib/visual-flow-parser";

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
      if (e.to !== cur) continue;
      activeEdgeIds.add(e.id);
      relatedNodes.add(e.from);
      if (!visitedUp.has(e.from)) {
        visitedUp.add(e.from);
        upQueue.push(e.from);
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

function useFlowBeadAnimation(params: {
  edges: LayoutEdge[];
  simulating: boolean;
  activeEdgeIds: Set<string>;
  pathRefs: React.RefObject<Map<string, SVGPathElement>>;
  beadRefs: React.RefObject<Map<string, SVGCircleElement>>;
}) {
  const { edges, simulating, activeEdgeIds, pathRefs, beadRefs } = params;
  const phasesRef = React.useRef<Map<string, number>>(new Map());
  const simulatingRef = React.useRef(simulating);
  const activeEdgesRef = React.useRef(activeEdgeIds);
  simulatingRef.current = simulating;
  activeEdgesRef.current = activeEdgeIds;

  React.useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    edges.forEach((edge, idx) => {
      if (!phasesRef.current.has(edge.id)) phasesRef.current.set(edge.id, (idx * 0.17) % 1);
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

      for (const edge of edges) {
        const pathEl = pathRefs.current.get(edge.id);
        const beadEl = beadRefs.current.get(edge.id);
        if (!pathEl || !beadEl) continue;

        let len = 0;
        try { len = pathEl.getTotalLength(); } catch { len = 0; }
        if (len <= 0) continue;

        const nextPhase = ((phasesRef.current.get(edge.id) ?? 0) + dt * 0.24 * mult) % 1;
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

    if (!document.hidden) rafId = window.requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [edges, pathRefs, beadRefs]);
}

function FlowEdgeItem({
  edge,
  isActive,
  filterId,
  pathRefs,
  beadRefs,
}: {
  edge: LayoutEdge;
  isActive: boolean;
  filterId: string;
  pathRefs: React.RefObject<Map<string, SVGPathElement>>;
  beadRefs: React.RefObject<Map<string, SVGCircleElement>>;
}) {
  const trimmedLabel = edge.label ? (edge.label.length > 26 ? `${edge.label.slice(0, 25)}…` : edge.label) : "";
  const pillW = trimmedLabel ? Math.max(36, trimmedLabel.length * 6.1 + 14) : 0;

  return (
    <g>
      <path
        ref={(el) => { if (el) pathRefs.current.set(edge.id, el); else pathRefs.current.delete(edge.id); }}
        d={edge.pathD}
        fill="none"
        stroke="currentColor"
        strokeOpacity={isActive ? 0.64 : 0.26}
        strokeWidth={isActive ? 1.5 : 1.15}
        strokeDasharray={edge.isFeedback ? "4 3" : undefined}
        markerEnd={`url(#${isActive ? `bitter-arrow-active-${filterId}` : `bitter-arrow-dim-${filterId}`})`}
        className="transition-[stroke-opacity,stroke-width] duration-200"
      />
      <circle
        ref={(el) => { if (el) beadRefs.current.set(edge.id, el); else beadRefs.current.delete(edge.id); }}
        cx={edge.startX}
        cy={edge.startY}
        r={isActive ? 2.4 : 1.95}
        fill="currentColor"
        filter={`url(#bitter-bead-${filterId})`}
        opacity={isActive ? 0.94 : 0.36}
      />
      {trimmedLabel && (
        <g>
          <rect
            data-flow-pill-bg="true"
            x={edge.labelX - pillW / 2}
            y={edge.labelY - 10}
            width={pillW}
            height={17}
            rx={5}
            className="fill-[#f7f7f9] dark:fill-[#0b0b0e]"
            fillOpacity={0.96}
            stroke="currentColor"
            strokeOpacity={isActive ? 0.28 : 0.14}
            strokeWidth={0.85}
          />
          <text
            x={edge.labelX}
            y={edge.labelY + 1.5}
            textAnchor="middle"
            fill="currentColor"
            fillOpacity={isActive ? 0.92 : 0.68}
            fontSize="9.5"
            className="font-mono"
          >
            {trimmedLabel}
          </text>
        </g>
      )}
    </g>
  );
}

export function StudioFlowSvg({
  graph,
  layout,
  selectedId,
  simulating,
  onSelectNode,
  svgRef,
}: {
  graph: VisualFlowGraph;
  layout: ReturnType<typeof computeVisualFlowLayout>;
  selectedId: string;
  simulating: boolean;
  onSelectNode: (id: string) => void;
  svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const filterId = React.useId().replace(/:/g, "");
  const pathRefs = React.useRef<Map<string, SVGPathElement>>(new Map());
  const beadRefs = React.useRef<Map<string, SVGCircleElement>>(new Map());
  const { relatedNodes, activeEdgeIds } = React.useMemo(
    () => collectRelatedNodeIds(selectedId, layout.edges),
    [selectedId, layout.edges]
  );

  useFlowBeadAnimation({ edges: layout.edges, simulating, activeEdgeIds, pathRefs, beadRefs });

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
        <filter id={`bitter-bead-${filterId}`} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="2.1" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <marker id={`bitter-arrow-active-${filterId}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" fillOpacity="0.72" />
        </marker>
        <marker id={`bitter-arrow-dim-${filterId}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" fillOpacity="0.24" />
        </marker>
      </defs>

      <g>
        {layout.edges.map((edge) => (
          <FlowEdgeItem
            key={edge.id}
            edge={edge}
            isActive={activeEdgeIds.has(edge.id)}
            filterId={filterId}
            pathRefs={pathRefs}
            beadRefs={beadRefs}
          />
        ))}
      </g>

      <g>
        {layout.nodes.map((node) => {
          const isSelected = node.id === selectedId;
          const lines = node.lines.length > 0 ? node.lines : [node.label];
          return (
            <g
              key={node.id}
              data-flow-node="true"
              role="button"
              tabIndex={0}
              aria-label={`${node.badge}: ${node.label}`}
              onClick={(e) => { e.stopPropagation(); onSelectNode(node.id); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectNode(node.id); } }}
              style={{ opacity: relatedNodes.has(node.id) ? 1 : 0.72 }}
              className="group/gnode cursor-pointer outline-none transition-opacity duration-200"
            >
              <rect data-flow-node-bg="true" x={node.x} y={node.y} width={node.width} height={node.height} rx={11} className="fill-[#ffffff] dark:fill-[#0e0e12]" fillOpacity={0.92} />
              <rect
                x={node.x} y={node.y} width={node.width} height={node.height} rx={11}
                fill="currentColor" fillOpacity={isSelected ? 0.09 : 0.02}
                stroke="currentColor" strokeOpacity={isSelected ? 0.78 : 0.22} strokeWidth={isSelected ? 1.35 : 1.05}
                className="transition-[fill-opacity,stroke-opacity] duration-150 group-hover/gnode:[fill-opacity:0.06] group-hover/gnode:[stroke-opacity:0.46]"
              />
              <circle cx={node.x + 15} cy={node.y + node.height / 2} r={isSelected ? 2.8 : 2.2} fill="currentColor" fillOpacity={isSelected ? 0.96 : 0.45} />
              {lines.length === 1 ? (
                <text x={node.x + 26} y={node.y + node.height / 2 + 4} fill="currentColor" fillOpacity={isSelected ? 0.98 : 0.9} fontSize="12" fontWeight={isSelected ? 600 : 500} letterSpacing="-0.012em">
                  {lines[0]}
                </text>
              ) : (
                <text x={node.x + 26} y={node.y + node.height / 2 - 3.5} fill="currentColor" fillOpacity={isSelected ? 0.98 : 0.9} fontSize="11.5" fontWeight={isSelected ? 600 : 500} letterSpacing="-0.012em">
                  <tspan x={node.x + 26} dy="0">{lines[0]}</tspan>
                  <tspan x={node.x + 26} dy="15">{lines[1]}</tspan>
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
