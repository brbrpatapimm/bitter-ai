import type {
  FlowLayoutDirection,
  LayoutEdge,
  LayoutNode,
  VisualFlowEdge,
  VisualFlowGraph,
  VisualFlowLayout,
  VisualFlowNode,
} from "./types";

export function wrapNodeLabel(label: string, maxCharsPerLine = 22): string[] {
  const clean = label.replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(" ");
  if (words.length === 1) return [clean.slice(0, maxCharsPerLine - 1) + "…"];

  let line1 = "";
  let idx = 0;
  while (idx < words.length) {
    const candidate = line1 ? `${line1} ${words[idx]}` : words[idx];
    if (candidate.length > maxCharsPerLine && line1) break;
    line1 = candidate;
    idx += 1;
  }

  const rest = words.slice(idx).join(" ").trim();
  if (!rest) return [line1];
  const line2 = rest.length <= maxCharsPerLine + 2 ? rest : `${rest.slice(0, maxCharsPerLine)}…`;
  return [line1, line2];
}

function buildVerticalFeedbackEdge(params: {
  edge: VisualFlowEdge;
  src: LayoutNode;
  dst: LayoutNode;
  layoutNodes: LayoutNode[];
  contentRightEdge: number;
  laneIdx: number;
}): LayoutEdge {
  const { edge, src, dst, layoutNodes, contentRightEdge, laneIdx } = params;
  const laneX = contentRightEdge + 26 + laneIdx * 28;
  const hasRightSibling = layoutNodes.some(
    (other) => other.id !== src.id && Math.abs(other.y - src.y) < 18 && other.x > src.x + src.width - 4
  );
  const endX = dst.x + dst.width;
  const endY = dst.y + dst.height / 2 + Math.min(12, laneIdx * 5);
  const r = 12;

  if (hasRightSibling) {
    const startX = src.x + src.width / 2;
    const startY = src.y + src.height;
    const underY = src.y + src.height + 14 + laneIdx * 8;
    const pathD = [
      `M ${startX} ${startY}`,
      `L ${startX} ${underY - r / 2}`,
      `Q ${startX} ${underY} ${startX + r} ${underY}`,
      `L ${laneX - r} ${underY}`,
      `Q ${laneX} ${underY} ${laneX} ${underY - r}`,
      `L ${laneX} ${endY + r}`,
      `Q ${laneX} ${endY} ${laneX - r} ${endY}`,
      `L ${endX} ${endY}`,
    ].join(" ");
    return { ...edge, pathD, startX, startY, endX, endY, labelX: laneX - 6, labelY: (startY + endY) / 2, isFeedback: true };
  }

  const startX = src.x + src.width;
  const startY = src.y + src.height / 2;
  const pathD = [
    `M ${startX} ${startY}`,
    `L ${laneX - r} ${startY}`,
    `Q ${laneX} ${startY} ${laneX} ${startY - r}`,
    `L ${laneX} ${endY + r}`,
    `Q ${laneX} ${endY} ${laneX - r} ${endY}`,
    `L ${endX} ${endY}`,
  ].join(" ");
  return { ...edge, pathD, startX, startY, endX, endY, labelX: laneX - 6, labelY: (startY + endY) / 2, isFeedback: true };
}

function computeVerticalLayout(
  graph: VisualFlowGraph,
  tiers: Map<number, VisualFlowNode[]>,
  sortedTierKeys: number[]
): VisualFlowLayout {
  const padX = 28;
  const padY = 24;
  const colGap = 24;
  const rowGap = 54;

  const tierIndexById = new Map<string, number>();
  sortedTierKeys.forEach((k, idx) => {
    for (const n of tiers.get(k) ?? []) tierIndexById.set(n.id, idx);
  });
  const upwardFeedbackCount = graph.edges.filter(
    (e) => (tierIndexById.get(e.from) ?? 0) > (tierIndexById.get(e.to) ?? 0)
  ).length;
  const rightFeedbackReserve = upwardFeedbackCount > 0 ? 34 + upwardFeedbackCount * 28 : 0;

  const rowSpecs = sortedTierKeys.map((key) => {
    const list = tiers.get(key) ?? [];
    const items = list.map((node) => {
      const lines = wrapNodeLabel(node.label, list.length >= 3 ? 21 : 28);
      const longest = Math.max(...lines.map((l) => l.length));
      const width = Math.max(156, Math.min(256, Math.round(longest * 7.2 + 46)));
      return { node, lines, width, height: lines.length > 1 ? 54 : 42 };
    });
    const rowWidth = items.reduce((s, it) => s + it.width, 0) + Math.max(0, items.length - 1) * colGap;
    const rowHeight = Math.max(42, ...items.map((it) => it.height));
    return { items, rowWidth, rowHeight };
  });

  const contentWidth = Math.max(560, ...rowSpecs.map((r) => r.rowWidth));
  const canvasWidth = contentWidth + padX * 2 + rightFeedbackReserve;
  const layoutNodes: LayoutNode[] = [];
  const nodePosMap = new Map<string, LayoutNode>();

  let cursorY = padY;
  for (const row of rowSpecs) {
    let cursorX = padX + Math.round((contentWidth - row.rowWidth) / 2);
    for (const item of row.items) {
      const ln: LayoutNode = {
        ...item.node, x: cursorX, y: cursorY + Math.round((row.rowHeight - item.height) / 2),
        width: item.width, height: item.height, lines: item.lines,
      };
      layoutNodes.push(ln);
      nodePosMap.set(ln.id, ln);
      cursorX += item.width + colGap;
    }
    cursorY += row.rowHeight + rowGap;
  }

  const totalHeight = cursorY - rowGap + padY;
  const layoutEdges: LayoutEdge[] = [];
  const contentRightEdge = padX + contentWidth;
  let feedbackLaneIdx = 0;

  for (const edge of graph.edges) {
    const src = nodePosMap.get(edge.from);
    const dst = nodePosMap.get(edge.to);
    if (!src || !dst) continue;

    if (dst.y >= src.y + src.height - 4) {
      const startX = src.x + src.width / 2;
      const startY = src.y + src.height;
      const endX = dst.x + dst.width / 2;
      const endY = dst.y;
      const dy = Math.max(22, (endY - startY) * 0.5);
      layoutEdges.push({
        ...edge,
        pathD: `M ${startX} ${startY} C ${startX} ${startY + dy}, ${endX} ${endY - dy}, ${endX} ${endY}`,
        startX, startY, endX, endY,
        labelX: startX + (endX - startX) * 0.52,
        labelY: startY + (endY - startY) * 0.48,
        isFeedback: false,
      });
    } else if (src.y >= dst.y + dst.height - 4) {
      layoutEdges.push(
        buildVerticalFeedbackEdge({ edge, src, dst, layoutNodes, contentRightEdge, laneIdx: feedbackLaneIdx++ })
      );
    } else {
      const goingRight = dst.x >= src.x;
      const startX = goingRight ? src.x + src.width : src.x;
      const startY = src.y + src.height / 2;
      const endX = goingRight ? dst.x : dst.x + dst.width;
      const endY = dst.y + dst.height / 2;
      const midX = (startX + endX) / 2;
      layoutEdges.push({
        ...edge,
        pathD: `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`,
        startX, startY, endX, endY, labelX: midX, labelY: Math.min(startY, endY) - 10, isFeedback: false,
      });
    }
  }

  return { width: canvasWidth, height: totalHeight, direction: "vertical", nodes: layoutNodes, edges: layoutEdges };
}

function buildHorizontalEdge(
  edge: VisualFlowEdge,
  src: LayoutNode,
  dst: LayoutNode,
  contentBottomEdge: number,
  nextBackwardLane: () => number
): LayoutEdge {
  if (dst.x >= src.x + src.width - 8) {
    const startX = src.x + src.width;
    const startY = src.y + src.height / 2;
    const endX = dst.x;
    const endY = dst.y + dst.height / 2;
    const dx = Math.max(36, (endX - startX) * 0.5);
    return {
      ...edge,
      pathD: `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`,
      startX, startY, endX, endY, labelX: (startX + endX) / 2, labelY: (startY + endY) / 2 - 11, isFeedback: false,
    };
  }
  if (src.x >= dst.x + dst.width - 8) {
    const laneIdx = nextBackwardLane();
    const laneY = contentBottomEdge + 24 + laneIdx * 28;
    const startX = src.x + src.width / 2;
    const startY = src.y + src.height;
    const endX = dst.x + dst.width / 2 + Math.min(18, laneIdx * 8);
    const endY = dst.y + dst.height;
    const r = 14;
    const pathD = [
      `M ${startX} ${startY}`,
      `L ${startX} ${laneY - r}`,
      `Q ${startX} ${laneY} ${startX - r} ${laneY}`,
      `L ${endX + r} ${laneY}`,
      `Q ${endX} ${laneY} ${endX} ${laneY - r}`,
      `L ${endX} ${endY}`,
    ].join(" ");
    return { ...edge, pathD, startX, startY, endX, endY, labelX: (startX + endX) / 2, labelY: laneY - 7, isFeedback: true };
  }
  const goingDown = dst.y >= src.y;
  const startX = src.x + src.width / 2;
  const startY = goingDown ? src.y + src.height : src.y;
  const endX = dst.x + dst.width / 2;
  const endY = goingDown ? dst.y : dst.y + dst.height;
  const midY = (startY + endY) / 2;
  return {
    ...edge,
    pathD: `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`,
    startX, startY, endX, endY, labelX: (startX + endX) / 2 + 12, labelY: midY, isFeedback: false,
  };
}

function computeHorizontalLayout(
  graph: VisualFlowGraph,
  tiers: Map<number, VisualFlowNode[]>,
  sortedTierKeys: number[]
): VisualFlowLayout {
  const colGap = sortedTierKeys.length <= 3 ? 92 : 82;
  const rowGap = 20;
  const padX = 24;
  const padY = 26;

  const tierIndexById = new Map<string, number>();
  sortedTierKeys.forEach((k, idx) => {
    for (const n of tiers.get(k) ?? []) tierIndexById.set(n.id, idx);
  });
  const backwardFeedbackCount = graph.edges.filter(
    (e) => (tierIndexById.get(e.from) ?? 0) > (tierIndexById.get(e.to) ?? 0)
  ).length;
  const bottomFeedbackReserve = backwardFeedbackCount > 0 ? 32 + backwardFeedbackCount * 28 : 0;

  const colSpecs = sortedTierKeys.map((key) => {
    const items = (tiers.get(key) ?? []).map((node) => {
      const lines = wrapNodeLabel(node.label, node.role === "layer" ? 26 : 22);
      const longest = Math.max(...lines.map((l) => l.length));
      const width = Math.max(154, Math.min(246, Math.round(longest * 7.2 + 44)));
      return { node, lines, width, height: lines.length > 1 ? 54 : 42 };
    });
    const colW = Math.max(154, ...items.map((it) => it.width));
    const colH = items.reduce((s, it) => s + it.height, 0) + Math.max(0, items.length - 1) * rowGap;
    return { items, colW, colH };
  });

  const contentHeight = Math.max(176, ...colSpecs.map((c) => c.colH));
  const totalHeight = contentHeight + padY * 2 + bottomFeedbackReserve;
  const totalWidth =
    padX * 2 + colSpecs.reduce((sum, c) => sum + c.colW, 0) + Math.max(0, colSpecs.length - 1) * colGap;

  const layoutNodes: LayoutNode[] = [];
  const nodePosMap = new Map<string, LayoutNode>();
  let cursorX = padX;
  for (const col of colSpecs) {
    let cursorY = padY + Math.round((contentHeight - col.colH) / 2);
    for (const item of col.items) {
      const ln: LayoutNode = {
        ...item.node, x: cursorX + Math.round((col.colW - item.width) / 2), y: cursorY,
        width: item.width, height: item.height, lines: item.lines,
      };
      layoutNodes.push(ln);
      nodePosMap.set(ln.id, ln);
      cursorY += item.height + rowGap;
    }
    cursorX += col.colW + colGap;
  }

  const layoutEdges: LayoutEdge[] = [];
  const contentBottomEdge = padY + contentHeight;
  let backwardLaneIdx = 0;
  for (const edge of graph.edges) {
    const src = nodePosMap.get(edge.from);
    const dst = nodePosMap.get(edge.to);
    if (!src || !dst) continue;
    layoutEdges.push(buildHorizontalEdge(edge, src, dst, contentBottomEdge, () => backwardLaneIdx++));
  }

  return { width: totalWidth, height: totalHeight, direction: "horizontal", nodes: layoutNodes, edges: layoutEdges };
}

export function computeVisualFlowLayout(
  graph: VisualFlowGraph,
  options?: { direction?: FlowLayoutDirection }
): VisualFlowLayout {
  const tiers = new Map<number, VisualFlowNode[]>();
  for (const node of graph.nodes) {
    const list = tiers.get(node.tier) ?? [];
    list.push(node);
    tiers.set(node.tier, list);
  }
  const sortedTierKeys = Array.from(tiers.keys()).sort((a, b) => a - b);
  const requestedDir = options?.direction ?? "auto";
  const useVertical =
    requestedDir === "vertical" ? true : requestedDir === "horizontal" ? false : sortedTierKeys.length >= 5;

  return useVertical
    ? computeVerticalLayout(graph, tiers, sortedTierKeys)
    : computeHorizontalLayout(graph, tiers, sortedTierKeys);
}
