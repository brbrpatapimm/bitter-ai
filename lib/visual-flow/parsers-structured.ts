import {
  assignTopologicalTiers,
  buildSimulationSteps,
  deriveBadge,
  normalizeText,
  splitParenthetical,
  stripLayerPrefix,
  type FlowNodeRole,
  type VisualFlowEdge,
  type VisualFlowGraph,
  type VisualFlowNode,
} from "./types";

const EXPLICIT_FLOW_ROLES = new Set<FlowNodeRole>(["entry", "hub", "layer", "terminal"]);

function resolveFlowNodeRole(rawRole: unknown, index: number): FlowNodeRole {
  const lowered = String(rawRole ?? "process").toLowerCase() as FlowNodeRole;
  if (EXPLICIT_FLOW_ROLES.has(lowered)) return lowered;
  return index === 0 ? "entry" : "process";
}

function parseFlowJsonNode(raw: unknown, i: number, validIds: Set<string>): VisualFlowNode | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = String(rec.id ?? `n${i + 1}`).trim();
  const label = normalizeText(String(rec.label ?? rec.title ?? id));
  if (!id || !label || validIds.has(id)) return null;
  validIds.add(id);

  const role = resolveFlowNodeRole(rec.role, i);
  const details = Array.isArray(rec.details)
    ? rec.details.map((d) => normalizeText(String(d ?? ""))).filter(Boolean).slice(0, 8)
    : [];
  const rawSub = typeof rec.sublabel === "string" ? rec.sublabel.trim() : "";
  const sublabel = rawSub || (details.length > 0 ? `${details.length} ${details.length === 1 ? "item" : "items"}` : undefined);
  const rawBadge = typeof rec.badge === "string" ? rec.badge.trim() : "";
  const badge = rawBadge ? rawBadge.slice(0, 10).toUpperCase() : deriveBadge(label, i, role);
  const tier = typeof rec.tier === "number" && Number.isFinite(rec.tier) ? Math.max(0, Math.min(8, Math.floor(rec.tier))) : -1;
  return { id, badge, label, sublabel, details, role, tier };
}

function parseFlowJsonEdges(rawEdges: unknown, validIds: Set<string>): VisualFlowEdge[] {
  if (!Array.isArray(rawEdges)) return [];
  const edges: VisualFlowEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const raw = rawEdges[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object") continue;
    const from = String(raw.from ?? raw.source ?? "").trim();
    const to = String(raw.to ?? raw.target ?? "").trim();
    if (!validIds.has(from) || !validIds.has(to) || from === to) continue;
    const lbl = typeof raw.label === "string" ? raw.label.trim() : "";
    edges.push({
      id: `e${i + 1}`,
      from,
      to,
      label: lbl ? lbl.slice(0, 48) : undefined,
      kind: raw.kind === "feedback" ? "feedback" : "primary",
    });
  }
  return edges;
}

export function tryParseFlowJson(code: string): VisualFlowGraph | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as { title?: unknown; subtitle?: unknown; nodes?: unknown; edges?: unknown };
    if (!Array.isArray(parsed.nodes) || parsed.nodes.length < 2) return null;
    const nodes: VisualFlowNode[] = [];
    const validIds = new Set<string>();

    for (let i = 0; i < parsed.nodes.length && nodes.length < 18; i++) {
      const node = parseFlowJsonNode(parsed.nodes[i], i, validIds);
      if (node) nodes.push(node);
    }
    if (nodes.length < 2) return null;

    const edges = parseFlowJsonEdges(parsed.edges, validIds);
    assignTopologicalTiers(nodes, edges);
    const titleStr = typeof parsed.title === "string" ? parsed.title.trim() : "";
    const subStr = typeof parsed.subtitle === "string" ? parsed.subtitle.trim() : "";
    return {
      title: titleStr || nodes[0].label,
      subtitle: subStr || `${nodes.length} nodes · ${edges.length} flows`,
      sourceKind: "flow-json",
      nodes,
      edges,
      steps: buildSimulationSteps(nodes, edges),
    };
  } catch {
    return null;
  }
}

function parseMermaidNodeToken(raw: string): { id: string; label: string } {
  const trimmed = String(raw ?? "").trim();
  const shapeRe =
    /^([A-Za-z0-9_.-]+)\s*(?:\[\((.+?)\)\]|\(\[(.+?)\]\)|\(\((.+?)\)\)|\[\[(.+?)\]\]|\[(.+?)\]|\((.+?)\)|\{(.+?)\})$/;
  const m = shapeRe.exec(trimmed);
  if (m) {
    const id = m[1].trim();
    const rawLabel = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7] ?? m[8] ?? id)
      .replace(/^["'`]|["'`]$/g, "")
      .replace(/<br\s*\/?>/gi, " · ")
      .trim();
    return { id, label: rawLabel || id };
  }
  const cleanId = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
  return { id: cleanId.replace(/[^A-Za-z0-9_.-]+/g, "_") || "node", label: cleanId };
}

interface MermaidAccum {
  nodeOrder: string[];
  nodeLabelMap: Map<string, string>;
  nodeGroupMap: Map<string, string>;
  nodeDetailsMap: Map<string, string[]>;
  edges: VisualFlowEdge[];
}

function ensureMermaidNode(acc: MermaidAccum, id: string, label?: string, group?: string): void {
  if (!acc.nodeLabelMap.has(id)) {
    acc.nodeOrder.push(id);
    acc.nodeLabelMap.set(id, label || id);
  } else if (label && label !== id && acc.nodeLabelMap.get(id) === id) {
    acc.nodeLabelMap.set(id, label);
  }
  if (group && !acc.nodeGroupMap.has(id)) acc.nodeGroupMap.set(id, group);
}

function parseMermaidSequenceLines(lines: string[], acc: MermaidAccum): void {
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const partMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partMatch) {
      ensureMermaidNode(acc, partMatch[1], partMatch[2]?.trim() || partMatch[1]);
      continue;
    }
    const msgMatch = /^([A-Za-z0-9_.-]+)\s*(?:->>|-->>|->|-->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
    if (!msgMatch) continue;
    const [, from, to, msg] = msgMatch;
    ensureMermaidNode(acc, from);
    ensureMermaidNode(acc, to);
    acc.edges.push({ id: `e${acc.edges.length + 1}`, from, to, label: msg.trim().slice(0, 44) });
    const details = acc.nodeDetailsMap.get(to) ?? [];
    if (details.length < 6) details.push(`${from} → ${msg.trim()}`);
    acc.nodeDetailsMap.set(to, details);
  }
}

function parseMermaidFlowchartLines(lines: string[], acc: MermaidAccum): void {
  const edgeRe =
    /^(.+?)\s*(?:--+>\s*\|([^|]+)\||==+>\s*\|([^|]+)\||-\.+->\s*\|([^|]+)\||--\s+([^->]+?)\s+--+>|--+>|==+>|-\.+->|-->|->)\s*(.+)$/;
  let activeSubgraph: string | undefined;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].replace(/;$/, "").trim();
    if (!line || /^(?:classDef|class|style|linkStyle|click)\b/i.test(line)) continue;

    const subMatch = /^subgraph\s+(?:[A-Za-z0-9_.-]+\s*\[(.+?)\]|(.+))$/i.exec(line);
    if (subMatch) {
      activeSubgraph = (subMatch[1] || subMatch[2] || "").replace(/^["']|["']$/g, "").trim();
      continue;
    }
    if (/^end$/i.test(line)) {
      activeSubgraph = undefined;
      continue;
    }

    const em = edgeRe.exec(line);
    if (em) {
      const leftTok = parseMermaidNodeToken(em[1]);
      const rightTok = parseMermaidNodeToken(em[6]);
      const edgeLabel = (em[2] || em[3] || em[4] || em[5] || "").trim().replace(/^["'`]|["'`]$/g, "").trim();
      ensureMermaidNode(acc, leftTok.id, leftTok.label, activeSubgraph);
      ensureMermaidNode(acc, rightTok.id, rightTok.label, activeSubgraph);
      if (leftTok.id !== rightTok.id) {
        acc.edges.push({ id: `e${acc.edges.length + 1}`, from: leftTok.id, to: rightTok.id, label: edgeLabel ? edgeLabel.slice(0, 44) : undefined });
      }
      continue;
    }

    const solo = parseMermaidNodeToken(line);
    if (solo.id && solo.label !== solo.id) ensureMermaidNode(acc, solo.id, solo.label, activeSubgraph);
  }
}

export function tryParseMermaid(code: string): VisualFlowGraph | null {
  const lines = code.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  if (lines.length < 2) return null;

  const isFlow = /^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b/i.test(lines[0]);
  const isSeq = /^sequenceDiagram\b/i.test(lines[0]);
  if (!isFlow && !isSeq) return null;

  const acc: MermaidAccum = {
    nodeOrder: [], nodeLabelMap: new Map(), nodeGroupMap: new Map(), nodeDetailsMap: new Map(), edges: [],
  };
  if (isSeq) parseMermaidSequenceLines(lines, acc);
  else parseMermaidFlowchartLines(lines, acc);

  if (acc.nodeOrder.length < 2 || acc.edges.length === 0) return null;

  const limitedIds = acc.nodeOrder.slice(0, 16);
  const allowedSet = new Set(limitedIds);
  const filteredEdges = acc.edges.filter((e) => allowedSet.has(e.from) && allowedSet.has(e.to));

  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  for (const e of filteredEdges) {
    outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  }

  const nodes: VisualFlowNode[] = limitedIds.map((id, idx) => {
    const { main, detail } = splitParenthetical(acc.nodeLabelMap.get(id) || id);
    const group = acc.nodeGroupMap.get(id);
    const inc = inCount.get(id) ?? 0;
    const outc = outCount.get(id) ?? 0;
    const role: FlowNodeRole = inc === 0 ? "entry" : outc >= 3 ? "hub" : outc === 0 ? "terminal" : "process";
    const details = [...(acc.nodeDetailsMap.get(id) ?? [])];
    if (detail) details.unshift(detail);
    if (group && !details.includes(`Group: ${group}`)) details.push(`Group: ${group}`);
    return {
      id,
      badge: group ? group.slice(0, 8).toUpperCase() : deriveBadge(main, idx, role),
      label: stripLayerPrefix(main) || main,
      sublabel: detail || group || (outc > 1 ? `${outc} branches` : undefined),
      details,
      role,
      tier: -1,
    };
  });

  assignTopologicalTiers(nodes, filteredEdges);
  return {
    title: isSeq ? "Sequence Flow" : "Architecture Flow",
    subtitle: `${nodes.length} nodes · ${filteredEdges.length} connections`,
    sourceKind: "mermaid",
    nodes,
    edges: filteredEdges,
    steps: buildSimulationSteps(nodes, filteredEdges),
  };
}
