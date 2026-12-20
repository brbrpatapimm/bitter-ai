"use client";

import * as React from "react";
import { toast } from "sonner";
import type { VisualFlowGraph, VisualFlowNode } from "@/lib/visual-flow-parser";

export async function serializeAndExportSvg(
  svgEl: SVGSVGElement,
  title: string,
  width: number,
  height: number
): Promise<boolean> {
  const isDark = document.documentElement.classList.contains("dark");
  const fg = isDark ? "#f2f2f5" : "#141418";
  const bg = isDark ? "#0b0b0e" : "#fafafa";
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.querySelectorAll<SVGRectElement>("[data-flow-pill-bg='true']").forEach((r) =>
    r.setAttribute("fill", isDark ? "#0b0b0e" : "#f7f7f9")
  );
  clone.querySelectorAll<SVGRectElement>("[data-flow-node-bg='true']").forEach((r) =>
    r.setAttribute("fill", isDark ? "#0e0e12" : "#ffffff")
  );
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("style", `color:${fg};background:${bg};font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;`);

  const serialized = new XMLSerializer().serializeToString(clone).replace(/var\(--background\)/g, bg);
  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "bitter-flow";
  const fileName = `${safeName}.svg`;

  try {
    const res = await fetch("/api/local/export-svg", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName, svgContent: serialized }),
    });
    if (res.ok) {
      const data = (await res.json()) as { fileName?: string };
      toast.success("SVG disimpan ke Downloads", { description: data.fileName || fileName });
      return true;
    }
  } catch {
    // Fall through to standard browser blob download on web
  }

  const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
  toast.success("SVG diunduh", { description: fileName });
  return true;
}

export function useNodeNeighbors(graph: VisualFlowGraph, selectedNode: VisualFlowNode | undefined) {
  return React.useMemo(() => {
    if (!selectedNode) return { incoming: [] as VisualFlowNode[], outgoing: [] as VisualFlowNode[] };
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const inIds = new Set<string>();
    const outIds = new Set<string>();
    for (const e of graph.edges) {
      if (e.to === selectedNode.id && e.from !== selectedNode.id) inIds.add(e.from);
      if (e.from === selectedNode.id && e.to !== selectedNode.id) outIds.add(e.to);
    }
    return {
      incoming: Array.from(inIds).map((id) => nodeById.get(id)).filter((n): n is VisualFlowNode => Boolean(n)),
      outgoing: Array.from(outIds).map((id) => nodeById.get(id)).filter((n): n is VisualFlowNode => Boolean(n)),
    };
  }, [graph.edges, graph.nodes, selectedNode]);
}
