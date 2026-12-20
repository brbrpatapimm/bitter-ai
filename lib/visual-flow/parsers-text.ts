import {
  assignTopologicalTiers,
  buildSimulationSteps,
  cleanBracketTitle,
  deriveBadge,
  FILE_EXT_RE,
  normalizeText,
  splitParenthetical,
  stripLayerPrefix,
  type VisualFlowEdge,
  type VisualFlowGraph,
  type VisualFlowNode,
} from "./types";

function looksLikePlainFileTree(lines: string[]): boolean {
  const leafLabels: string[] = [];
  for (const l of lines) {
    const m = /[├└]──\s*(.+)$/.exec(l);
    if (m) leafLabels.push(m[1].trim());
  }
  if (leafLabels.length === 0) return false;
  let fileLikeCount = 0;
  for (const leaf of leafLabels) {
    const firstToken = leaf.split(/\s+/)[0] || "";
    if (FILE_EXT_RE.test(firstToken) || /^[a-z0-9_.-]+\/$/.test(firstToken)) fileLikeCount++;
  }
  return fileLikeCount / leafLabels.length >= 0.55;
}

function parseAsciiHeader(headerSlice: string[]) {
  const hubSplit = splitParenthetical(cleanBracketTitle(headerSlice[headerSlice.length - 1]));
  let entryLabel: string | null = null;
  let entryDetail: string | undefined;
  const pipeAnnotations: string[] = [];

  if (headerSlice.length >= 2) {
    const firstHeader = headerSlice[0].trim();
    if (!/^[│|▼↓\s]+$/.test(firstHeader)) {
      const sp = splitParenthetical(cleanBracketTitle(firstHeader));
      entryLabel = sp.main;
      entryDetail = sp.detail;
    }
    for (let i = 1; i < headerSlice.length - 1; i++) {
      const cleaned = headerSlice[i].replace(/^[│|▼↓\s]+/, "").replace(/[│|▼↓]+$/, "").trim();
      if (cleaned) pipeAnnotations.push(cleaned);
    }
  }
  return { hubSplit, entryLabel, entryDetail, pipeAnnotations };
}

function extractPipeProtocolLabel(pipeAnnotations: string[]): string | undefined {
  if (pipeAnnotations.length === 0) return undefined;
  const primary = pipeAnnotations[0];
  const protoMatch =
    /(Streamable HTTP|HTTP\/2|HTTPS|WebSocket|gRPC|JSON-RPC(?:\s*2\.0)?|IPC|stdio|REST|GraphQL|TCP|UDP)/i.exec(primary);
  if (!protoMatch) return primary.slice(0, 32);
  if (primary.length <= 34) return primary;
  const extra = /JSON-RPC/i.test(primary) && !/JSON-RPC/i.test(protoMatch[1]) ? " · JSON-RPC" : "";
  return `${protoMatch[1]}${extra}`;
}

function extractAsciiTopBranches(lines: string[]): Array<{ title: string; children: string[] }> | null {
  const entries: Array<{ indent: number; text: string }> = [];
  for (const line of lines) {
    const m = /^([^├└]*)[├└]─+\s*(.+)$/.exec(line);
    if (m) entries.push({ indent: m[1].length, text: normalizeText(m[2]) });
  }
  if (entries.length < 2) return null;
  const minIndent = Math.min(...entries.map((b) => b.indent));
  const topBranches: Array<{ title: string; children: string[] }> = [];
  for (const entry of entries) {
    if (entry.indent <= minIndent + 1) topBranches.push({ title: entry.text, children: [] });
    else if (topBranches.length > 0) topBranches[topBranches.length - 1].children.push(entry.text);
  }
  return topBranches.length >= 2 ? topBranches : null;
}

function appendAsciiLayerNodes(
  cappedBranches: Array<{ title: string; children: string[] }>,
  hubId: string,
  layerTier: number,
  nodes: VisualFlowNode[],
  edges: VisualFlowEdge[]
): void {
  cappedBranches.forEach((branch, idx) => {
    const nodeId = `layer_${idx + 1}`;
    const sp = splitParenthetical(branch.title);
    const sublabel =
      branch.children.length > 0
        ? `${branch.children.length} ${branch.children.length === 1 ? "module" : "modules"}`
        : sp.detail;
    nodes.push({
      id: nodeId,
      badge: deriveBadge(branch.title, idx, "layer"),
      label: stripLayerPrefix(sp.main) || sp.main,
      sublabel,
      details: [...(sp.detail ? [sp.detail] : []), ...branch.children],
      role: "layer",
      tier: layerTier,
    });
    edges.push({ id: `e_hub_${idx + 1}`, from: hubId, to: nodeId, kind: "branch" });
  });
}

function buildAsciiRootNodes(
  header: ReturnType<typeof parseAsciiHeader>,
  topBranches: Array<{ title: string; children: string[] }>,
  nodes: VisualFlowNode[],
  edges: VisualFlowEdge[]
): { hubId: string; layerTier: number } {
  const { hubSplit, entryLabel, entryDetail, pipeAnnotations } = header;
  const hasDistinctEntry = Boolean(entryLabel && entryLabel.toLowerCase() !== hubSplit.main.toLowerCase());
  const hubId = hasDistinctEntry ? "hub" : "entry";
  const nextTier = hasDistinctEntry ? 1 : 0;

  if (hasDistinctEntry && entryLabel) {
    nodes.push({
      id: "entry",
      badge: deriveBadge(entryLabel, 0, "entry"),
      label: entryLabel,
      sublabel: entryDetail || "Initiator",
      details: [...(entryDetail ? [entryDetail] : []), ...pipeAnnotations],
      role: "entry",
      tier: 0,
    });
    edges.push({ id: "e_entry_hub", from: "entry", to: hubId, label: extractPipeProtocolLabel(pipeAnnotations), kind: "primary" });
  }

  const hubRole = nextTier === 0 ? "entry" : "hub";
  nodes.push({
    id: hubId,
    badge: deriveBadge(hubSplit.main, nodes.length, hubRole),
    label: hubSplit.main,
    sublabel: hubSplit.detail || `${topBranches.length} ${topBranches.length === 1 ? "layer" : "layers"}`,
    details: [...(hubSplit.detail ? [hubSplit.detail] : []), ...topBranches.map((b) => b.title)],
    role: hubRole,
    tier: nextTier,
  });
  return { hubId, layerTier: nextTier + 1 };
}

export function tryParseAsciiArchitecture(code: string): VisualFlowGraph | null {
  const nonEmpty = code.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 4) return null;

  const branchLines = nonEmpty.filter((l) => /[├└]─/.test(l));
  const hasFlowArrow = nonEmpty.some((l) => /[▼↓]/.test(l));
  if (branchLines.length < 3 && !(hasFlowArrow && branchLines.length >= 2)) return null;
  if (!hasFlowArrow && looksLikePlainFileTree(nonEmpty)) return null;

  const firstBranchIdx = nonEmpty.findIndex((l) => /[├└]─/.test(l));
  if (firstBranchIdx < 1) return null;

  const header = parseAsciiHeader(nonEmpty.slice(0, firstBranchIdx));
  const topBranches = extractAsciiTopBranches(nonEmpty.slice(firstBranchIdx));
  if (!topBranches) return null;

  const nodes: VisualFlowNode[] = [];
  const edges: VisualFlowEdge[] = [];
  const { hubId, layerTier } = buildAsciiRootNodes(header, topBranches, nodes, edges);
  const cappedBranches = topBranches.slice(0, 10);
  appendAsciiLayerNodes(cappedBranches, hubId, layerTier, nodes, edges);

  const firstPipe = header.pipeAnnotations[0];
  return {
    title: header.hubSplit.main,
    subtitle: firstPipe ? firstPipe.slice(0, 72) : `${nodes.length} nodes · ${cappedBranches.length} layers`,
    sourceKind: "ascii-architecture",
    nodes,
    edges,
    steps: buildSimulationSteps(nodes, edges),
  };
}

function assignPipelineRoles(nodes: VisualFlowNode[], edges: VisualFlowEdge[]): void {
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of edges) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  for (const n of nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) n.role = "entry";
    else if ((outDeg.get(n.id) ?? 0) >= 3) n.role = "hub";
    else if ((outDeg.get(n.id) ?? 0) === 0) n.role = "terminal";
  }
}

export function tryParseArrowPipeline(code: string): VisualFlowGraph | null {
  const lines = code.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > 24) return null;

  const arrowRe = /\s*(?:-->|==>|──▶|->|→|⇒)\s*/;
  const arrowLines = lines.filter((l) => arrowRe.test(l));
  if (arrowLines.length === 0 || arrowLines.length / lines.length < 0.6) return null;

  const nodeByNorm = new Map<string, VisualFlowNode>();
  const nodes: VisualFlowNode[] = [];
  const edges: VisualFlowEdge[] = [];

  const getOrCreate = (rawPart: string): VisualFlowNode => {
    const sp = splitParenthetical(cleanBracketTitle(rawPart));
    const key = sp.main.toLowerCase();
    const existing = nodeByNorm.get(key);
    if (existing) return existing;
    const node: VisualFlowNode = {
      id: `p${nodes.length + 1}`,
      badge: deriveBadge(sp.main, nodes.length, "process"),
      label: stripLayerPrefix(sp.main) || sp.main,
      sublabel: sp.detail,
      details: sp.detail ? [sp.detail] : [],
      role: "process",
      tier: -1,
    };
    nodeByNorm.set(key, node);
    nodes.push(node);
    return node;
  };

  for (const line of arrowLines) {
    const parts = line.split(arrowRe).map((p) => p.trim()).filter((p) => p.length > 0 && p.length <= 72);
    for (let i = 0; i < parts.length - 1; i++) {
      const a = getOrCreate(parts[i]);
      const b = getOrCreate(parts[i + 1]);
      if (a.id !== b.id && !edges.some((e) => e.from === a.id && e.to === b.id)) {
        edges.push({ id: `pe${edges.length + 1}`, from: a.id, to: b.id, kind: "primary" });
      }
    }
  }

  if (nodes.length < 3 || nodes.length > 14 || edges.length < 2) return null;
  assignPipelineRoles(nodes, edges);
  assignTopologicalTiers(nodes, edges);

  return {
    title: "Workflow Pipeline",
    subtitle: `${nodes.length} stages · ${edges.length} transitions`,
    sourceKind: "arrow-pipeline",
    nodes,
    edges,
    steps: buildSimulationSteps(nodes, edges),
  };
}
