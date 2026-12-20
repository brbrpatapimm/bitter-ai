export type FlowNodeRole = "entry" | "hub" | "layer" | "process" | "terminal";

export interface VisualFlowNode {
  id: string;
  badge: string;
  label: string;
  sublabel?: string;
  details: string[];
  role: FlowNodeRole;
  tier: number;
}

export interface VisualFlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  kind?: "primary" | "branch" | "feedback";
}

export interface VisualFlowStep {
  nodeId: string;
  edgeIds: string[];
  caption: string;
}

export interface VisualFlowGraph {
  title: string;
  subtitle?: string;
  sourceKind: "flow-json" | "mermaid" | "ascii-architecture" | "arrow-pipeline";
  nodes: VisualFlowNode[];
  edges: VisualFlowEdge[];
  steps: VisualFlowStep[];
}

export interface LayoutNode extends VisualFlowNode {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

export interface LayoutEdge extends VisualFlowEdge {
  pathD: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  labelX: number;
  labelY: number;
  isFeedback?: boolean;
}

export type FlowLayoutDirection = "auto" | "horizontal" | "vertical";

export interface VisualFlowLayout {
  width: number;
  height: number;
  direction: "horizontal" | "vertical";
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

export const EXPLICIT_DIAGRAM_LANGS = new Set([
  "flow", "diagram", "architecture", "arch", "mermaid", "flowchart", "graph", "nodegraph",
]);

export const CODE_LANG_BLOCKLIST = new Set([
  "ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs",
  "py", "python", "rs", "rust", "go", "java", "kotlin", "kt", "swift",
  "c", "cpp", "cc", "cxx", "cs", "csharp", "php", "rb", "ruby",
  "sh", "bash", "zsh", "ps1", "powershell", "bat", "cmd", "sql",
  "html", "xml", "css", "scss", "less", "json", "jsonc", "yaml", "yml",
  "toml", "ini", "env", "dockerfile", "diff", "patch", "markdown", "md", "graphql", "prisma",
]);

export const CODE_SYNTAX_HEURISTIC_RE =
  /^\s*(?:import\s+[\w{*]|\bexport\s+(?:default|const|function|class|interface|type)\b|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[{:(]|\bdef\s+\w+\s*\(|\bpub\s+fn\s+\w+|\bfn\s+\w+\s*\(|\bpackage\s+[\w.]+;|\bSELECT\s+.+\s+FROM\b|<\/?(?:div|span|html|head|body|script|style|section)\b)/im;

export const FILE_EXT_RE =
  /\.(?:tsx?|jsx?|mjs|cjs|py|rs|go|java|kt|swift|c|cpp|h|hpp|cs|rb|php|css|scss|html|json|ya?ml|toml|md|txt|lock|env|sh|ps1|bat|sql|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|jar|exe|dll|gradle|properties)$/i;

export function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function cleanBracketTitle(raw: string): string {
  const t = normalizeText(raw);
  const bracketed = /^\[(.+)\]$/.exec(t);
  return bracketed ? bracketed[1].trim() : t;
}

export function splitParenthetical(raw: string): { main: string; detail?: string } {
  const trimmed = normalizeText(raw);
  const m = /^(.+?)\s*\(([^()]{3,})\)\s*$/.exec(trimmed);
  if (!m) return { main: trimmed };
  return { main: m[1].trim(), detail: m[2].trim() };
}

export function deriveBadge(label: string, index: number, role: FlowNodeRole): string {
  const layerMatch = /\b(?:layer|stage|phase|tier|step)\s*([0-9]+|[A-Z])\b/i.exec(label);
  if (layerMatch) {
    const word = layerMatch[0];
    const prefix = /^stage/i.test(word) ? "S" : /^phase/i.test(word) ? "P" : /^tier/i.test(word) ? "T" : /^step/i.test(word) ? "0" : "L";
    return prefix === "0" ? `0${layerMatch[1]}` : `${prefix}${layerMatch[1]}`;
  }
  if (role === "entry") return /\b(?:client|user|ui|browser|ide|agent)\b/i.test(label) ? "CLIENT" : "INPUT";
  if (role === "hub") return /\b(?:jvm|mod|server|gateway|router|core|engine|hub|proxy|api)\b/i.test(label) ? "CORE" : "HUB";
  if (role === "terminal") return "OUTPUT";
  return `0${index + 1}`.slice(-2);
}

export function stripLayerPrefix(label: string): string {
  return label.replace(/^(?:layer|stage|phase|tier|step)\s*(?:[0-9]+|[A-Z])\s*[:\-–—]\s*/i, "").trim();
}

export function buildSimulationSteps(nodes: VisualFlowNode[], edges: VisualFlowEdge[]): VisualFlowStep[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const incomingByNode = new Map<string, string[]>();
  for (const e of edges) {
    const list = incomingByNode.get(e.to) ?? [];
    list.push(e.id);
    incomingByNode.set(e.to, list);
  }

  return [...nodes]
    .sort((a, b) => a.tier - b.tier)
    .map((node) => {
      const incoming = incomingByNode.get(node.id) ?? [];
      const firstDetail = node.details[0];
      const caption = firstDetail
        ? `${node.label} — ${firstDetail}`
        : node.sublabel
          ? `${node.label} · ${node.sublabel}`
          : nodeMap.get(node.id)?.label || node.label;
      return { nodeId: node.id, edgeIds: incoming, caption: caption.slice(0, 120) };
    });
}

function findCycleBackEdges(nodes: VisualFlowNode[], roots: string[], out: Map<string, string[]>): Set<string> {
  const backEdgeKeys = new Set<string>();
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const dfs = (u: string) => {
    visiting.add(u);
    visited.add(u);
    for (const v of out.get(u) ?? []) {
      if (visiting.has(v)) backEdgeKeys.add(`${u}->${v}`);
      else if (!visited.has(v)) dfs(v);
    }
    visiting.delete(u);
  };
  for (const r of roots) if (!visited.has(r)) dfs(r);
  for (const n of nodes) if (!visited.has(n.id)) dfs(n.id);
  return backEdgeKeys;
}

function buildDagAdjacency(nodes: VisualFlowNode[], edges: VisualFlowEdge[]) {
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const out = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    out.get(e.from)?.push(e.to);
  }
  const roots = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (roots.length === 0 && nodes.length > 0) roots.push(nodes[0].id);

  const backEdgeKeys = findCycleBackEdges(nodes, roots, out);
  const dagOut = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!backEdgeKeys.has(`${e.from}->${e.to}`)) dagOut.get(e.from)?.push(e.to);
  }
  return { roots, dagOut };
}

export function assignTopologicalTiers(nodes: VisualFlowNode[], edges: VisualFlowEdge[]): void {
  if (nodes.every((n) => n.tier >= 0)) return;
  const { roots, dagOut } = buildDagAdjacency(nodes, edges);

  const tierMap = new Map<string, number>(roots.map((r) => [r, 0]));
  const queue = [...roots];
  let guard = 0;
  while (queue.length > 0 && guard < 240) {
    guard++;
    const cur = queue.shift()!;
    const nextTier = Math.min(18, (tierMap.get(cur) ?? 0) + 1);
    for (const nxt of dagOut.get(cur) ?? []) {
      if ((tierMap.get(nxt) ?? -1) < nextTier) {
        tierMap.set(nxt, nextTier);
        queue.push(nxt);
      }
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].tier < 0) nodes[i].tier = tierMap.get(nodes[i].id) ?? Math.min(3, i);
  }
}
