/**
 * Deterministic parser & layout engine for Bitter AI's Interactive SVG Node-Graph Canvas.
 *
 * Converts:
 *  1. Structured JSON ```flow``` specs
 *  2. Mermaid `flowchart` / `graph` / `sequenceDiagram` blocks
 *  3. ASCII architecture trees & layered flow blueprints (`├──`, `└──`, `▼`, `→`)
 *  4. Multi-step arrow pipelines (`A -> B -> C`)
 *
 * Strictly ignores ordinary source code, logs, and plain directory listings so
 * standard code blocks remain untouched.
 */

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

const EXPLICIT_DIAGRAM_LANGS = new Set([
  "flow",
  "diagram",
  "architecture",
  "arch",
  "mermaid",
  "flowchart",
  "graph",
  "nodegraph",
]);

const CODE_LANG_BLOCKLIST = new Set([
  "ts",
  "tsx",
  "typescript",
  "js",
  "jsx",
  "javascript",
  "mjs",
  "cjs",
  "py",
  "python",
  "rs",
  "rust",
  "go",
  "java",
  "kotlin",
  "kt",
  "swift",
  "c",
  "cpp",
  "cc",
  "cxx",
  "cs",
  "csharp",
  "php",
  "rb",
  "ruby",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "powershell",
  "bat",
  "cmd",
  "sql",
  "html",
  "xml",
  "css",
  "scss",
  "less",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "ini",
  "env",
  "dockerfile",
  "diff",
  "patch",
  "markdown",
  "md",
  "graphql",
  "prisma",
]);

const CODE_SYNTAX_HEURISTIC_RE =
  /^\s*(?:import\s+[\w{*]|\bexport\s+(?:default|const|function|class|interface|type)\b|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[{:(]|\bdef\s+\w+\s*\(|\bpub\s+fn\s+\w+|\bfn\s+\w+\s*\(|\bpackage\s+[\w.]+;|\bSELECT\s+.+\s+FROM\b|<\/?(?:div|span|html|head|body|script|style|section)\b)/im;

const FILE_EXT_RE =
  /\.(?:tsx?|jsx?|mjs|cjs|py|rs|go|java|kt|swift|c|cpp|h|hpp|cs|rb|php|css|scss|html|json|ya?ml|toml|md|txt|lock|env|sh|ps1|bat|sql|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|jar|exe|dll|gradle|properties)$/i;

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function cleanBracketTitle(raw: string): string {
  const t = normalizeText(raw);
  const bracketed = /^\[(.+)\]$/.exec(t);
  return bracketed ? bracketed[1].trim() : t;
}

function splitParenthetical(raw: string): { main: string; detail?: string } {
  const trimmed = normalizeText(raw);
  const m = /^(.+?)\s*\(([^()]{3,})\)\s*$/.exec(trimmed);
  if (!m) return { main: trimmed };
  return { main: m[1].trim(), detail: m[2].trim() };
}

function deriveBadge(label: string, index: number, role: FlowNodeRole): string {
  const layerMatch = /\b(?:layer|stage|phase|tier|step)\s*([0-9]+|[A-Z])\b/i.exec(label);
  if (layerMatch) {
    const prefix = /^stage/i.test(layerMatch[0])
      ? "S"
      : /^phase/i.test(layerMatch[0])
        ? "P"
        : /^tier/i.test(layerMatch[0])
          ? "T"
          : /^step/i.test(layerMatch[0])
            ? "0"
            : "L";
    return prefix === "0" ? `0${layerMatch[1]}` : `${prefix}${layerMatch[1]}`;
  }
  if (role === "entry") {
    if (/\b(?:client|user|ui|browser|ide|agent)\b/i.test(label)) return "CLIENT";
    return "INPUT";
  }
  if (role === "hub") {
    if (/\b(?:jvm|mod|server|gateway|router|core|engine|hub|proxy|api)\b/i.test(label)) {
      return "CORE";
    }
    return "HUB";
  }
  if (role === "terminal") return "OUTPUT";
  return `0${index + 1}`.slice(-2);
}

function stripLayerPrefix(label: string): string {
  return label
    .replace(/^(?:layer|stage|phase|tier|step)\s*(?:[0-9]+|[A-Z])\s*[:\-–—]\s*/i, "")
    .trim();
}

function buildSimulationSteps(
  nodes: VisualFlowNode[],
  edges: VisualFlowEdge[]
): VisualFlowStep[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const incomingByNode = new Map<string, string[]>();
  for (const e of edges) {
    const list = incomingByNode.get(e.to) ?? [];
    list.push(e.id);
    incomingByNode.set(e.to, list);
  }

  // Order nodes by tier then original order
  const ordered = [...nodes].sort((a, b) => a.tier - b.tier);
  return ordered.map((node) => {
    const incoming = incomingByNode.get(node.id) ?? [];
    const firstDetail = node.details[0];
    const caption = firstDetail
      ? `${node.label} — ${firstDetail}`
      : node.sublabel
        ? `${node.label} · ${node.sublabel}`
        : nodeMap.get(node.id)?.label || node.label;
    return {
      nodeId: node.id,
      edgeIds: incoming,
      caption: caption.slice(0, 120),
    };
  });
}

function tryParseFlowJson(code: string): VisualFlowGraph | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      title?: unknown;
      subtitle?: unknown;
      nodes?: unknown;
      edges?: unknown;
    };
    if (!Array.isArray(parsed.nodes) || parsed.nodes.length < 2) return null;
    const nodes: VisualFlowNode[] = [];
    const validIds = new Set<string>();

    for (let i = 0; i < parsed.nodes.length && nodes.length < 18; i++) {
      const raw = parsed.nodes[i] as Record<string, unknown>;
      if (!raw || typeof raw !== "object") continue;
      const id = String(raw.id ?? `n${i + 1}`).trim();
      const label = normalizeText(String(raw.label ?? raw.title ?? id));
      if (!id || !label || validIds.has(id)) continue;
      validIds.add(id);
      const rawRole = String(raw.role ?? "process").toLowerCase();
      const role: FlowNodeRole =
        rawRole === "entry" ||
        rawRole === "hub" ||
        rawRole === "layer" ||
        rawRole === "terminal"
          ? rawRole
          : i === 0
            ? "entry"
            : "process";
      const details = Array.isArray(raw.details)
        ? raw.details
            .map((d) => normalizeText(String(d ?? "")))
            .filter(Boolean)
            .slice(0, 8)
        : [];
      const sublabel =
        typeof raw.sublabel === "string" && raw.sublabel.trim()
          ? raw.sublabel.trim()
          : details.length > 0
            ? `${details.length} ${details.length === 1 ? "item" : "items"}`
            : undefined;
      const badge =
        typeof raw.badge === "string" && raw.badge.trim()
          ? raw.badge.trim().slice(0, 10).toUpperCase()
          : deriveBadge(label, i, role);
      const tier =
        typeof raw.tier === "number" && Number.isFinite(raw.tier)
          ? Math.max(0, Math.min(8, Math.floor(raw.tier)))
          : -1;
      nodes.push({ id, badge, label, sublabel, details, role, tier });
    }

    if (nodes.length < 2) return null;

    const edges: VisualFlowEdge[] = [];
    if (Array.isArray(parsed.edges)) {
      for (let i = 0; i < parsed.edges.length; i++) {
        const raw = parsed.edges[i] as Record<string, unknown>;
        if (!raw || typeof raw !== "object") continue;
        const from = String(raw.from ?? raw.source ?? "").trim();
        const to = String(raw.to ?? raw.target ?? "").trim();
        if (!validIds.has(from) || !validIds.has(to) || from === to) continue;
        edges.push({
          id: `e${i + 1}`,
          from,
          to,
          label:
            typeof raw.label === "string" && raw.label.trim()
              ? raw.label.trim().slice(0, 48)
              : undefined,
          kind: raw.kind === "feedback" ? "feedback" : "primary",
        });
      }
    }

    assignTopologicalTiers(nodes, edges);
    return {
      title:
        typeof parsed.title === "string" && parsed.title.trim()
          ? parsed.title.trim()
          : nodes[0].label,
      subtitle:
        typeof parsed.subtitle === "string" && parsed.subtitle.trim()
          ? parsed.subtitle.trim()
          : `${nodes.length} nodes · ${edges.length} flows`,
      sourceKind: "flow-json",
      nodes,
      edges,
      steps: buildSimulationSteps(nodes, edges),
    };
  } catch {
    return null;
  }
}

function assignTopologicalTiers(nodes: VisualFlowNode[], edges: VisualFlowEdge[]): void {
  const hasExplicitTiers = nodes.every((n) => n.tier >= 0);
  if (hasExplicitTiers) return;

  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    out.set(n.id, []);
  }
  for (const e of edges) {
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    out.get(e.from)?.push(e.to);
  }

  // Detect true cycle back-edges via DFS from roots so feedback loops (e.g. E/F/G -> C)
  // never inflate tiers to the cap and crush cyclic nodes onto a single flat row.
  const roots = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (roots.length === 0 && nodes.length > 0) {
    roots.push(nodes[0].id);
  }

  const backEdgeKeys = new Set<string>();
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const dfs = (u: string) => {
    visiting.add(u);
    visited.add(u);
    for (const v of out.get(u) ?? []) {
      if (visiting.has(v)) {
        backEdgeKeys.add(`${u}->${v}`);
      } else if (!visited.has(v)) {
        dfs(v);
      }
    }
    visiting.delete(u);
  };
  for (const r of roots) {
    if (!visited.has(r)) dfs(r);
  }
  for (const n of nodes) {
    if (!visited.has(n.id)) dfs(n.id);
  }

  // Compute clean longest-path tiers on the acyclic forward DAG (ignoring back-edges)
  const dagOut = new Map<string, string[]>();
  for (const n of nodes) dagOut.set(n.id, []);
  for (const e of edges) {
    if (backEdgeKeys.has(`${e.from}->${e.to}`)) continue;
    dagOut.get(e.from)?.push(e.to);
  }

  const tierMap = new Map<string, number>();
  const queue: string[] = [];
  for (const r of roots) {
    tierMap.set(r, 0);
    queue.push(r);
  }

  let guard = 0;
  while (queue.length > 0 && guard < 240) {
    guard++;
    const cur = queue.shift()!;
    const curTier = tierMap.get(cur) ?? 0;
    for (const nxt of dagOut.get(cur) ?? []) {
      const nextTier = Math.min(18, curTier + 1);
      if ((tierMap.get(nxt) ?? -1) < nextTier) {
        tierMap.set(nxt, nextTier);
        queue.push(nxt);
      }
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.tier < 0) {
      n.tier = tierMap.get(n.id) ?? Math.min(3, i);
    }
  }
}

function parseMermaidNodeToken(raw: string): { id: string; label: string } {
  const trimmed = String(raw ?? "").trim();
  // Match ID[Label], ID("Label"), ID((Label)), ID{Label}, ID([Label]), ID[(Label)]
  const shapeRe =
    /^([A-Za-z0-9_.-]+)\s*(?:\[\((.+?)\)\]|\(\[(.+?)\]\)|\(\((.+?)\)\)|\[\[(.+?)\]\]|\[(.+?)\]|\((.+?)\)|\{(.+?)\})$/;
  const m = shapeRe.exec(trimmed);
  if (m) {
    const id = m[1].trim();
    const rawLabel = (
      m[2] ??
      m[3] ??
      m[4] ??
      m[5] ??
      m[6] ??
      m[7] ??
      m[8] ??
      id
    )
      .replace(/^["'`]|["'`]$/g, "")
      .replace(/<br\s*\/?>/gi, " · ")
      .trim();
    return { id, label: rawLabel || id };
  }
  const cleanId = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
  return { id: cleanId.replace(/[^A-Za-z0-9_.-]+/g, "_") || "node", label: cleanId };
}

function tryParseMermaid(code: string): VisualFlowGraph | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("%%"));
  if (lines.length < 2) return null;

  const first = lines[0];
  const isFlow = /^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b/i.test(first);
  const isSeq = /^sequenceDiagram\b/i.test(first);
  if (!isFlow && !isSeq) return null;

  const nodeOrder: string[] = [];
  const nodeLabelMap = new Map<string, string>();
  const nodeGroupMap = new Map<string, string>();
  const nodeDetailsMap = new Map<string, string[]>();
  const edges: VisualFlowEdge[] = [];

  const ensureNode = (id: string, label?: string, group?: string) => {
    if (!nodeLabelMap.has(id)) {
      nodeOrder.push(id);
      nodeLabelMap.set(id, label || id);
    } else if (label && label !== id && nodeLabelMap.get(id) === id) {
      nodeLabelMap.set(id, label);
    }
    if (group && !nodeGroupMap.has(id)) {
      nodeGroupMap.set(id, group);
    }
  };

  if (isSeq) {
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const partMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
      if (partMatch) {
        ensureNode(partMatch[1], partMatch[2]?.trim() || partMatch[1]);
        continue;
      }
      const msgMatch =
        /^([A-Za-z0-9_.-]+)\s*(?:->>|-->>|->|-->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(
          line
        );
      if (msgMatch) {
        const [, from, to, msg] = msgMatch;
        ensureNode(from);
        ensureNode(to);
        edges.push({
          id: `e${edges.length + 1}`,
          from,
          to,
          label: msg.trim().slice(0, 44),
        });
        const details = nodeDetailsMap.get(to) ?? [];
        if (details.length < 6) details.push(`${from} → ${msg.trim()}`);
        nodeDetailsMap.set(to, details);
      }
    }
  } else {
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

      // Edge patterns: A -->|label| B, A -- label --> B, A --> B, A ==> B, A -.-> B
      const edgeRe =
        /^(.+?)\s*(?:--+>\s*\|([^|]+)\||==+>\s*\|([^|]+)\||-\.+->\s*\|([^|]+)\||--\s+([^->]+?)\s+--+>|--+>|==+>|-\.+->|-->|->)\s*(.+)$/;
      const em = edgeRe.exec(line);
      if (em) {
        const leftTok = parseMermaidNodeToken(em[1]);
        const rightTok = parseMermaidNodeToken(em[6]);
        const edgeLabel = (em[2] || em[3] || em[4] || em[5] || "")
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim();
        ensureNode(leftTok.id, leftTok.label, activeSubgraph);
        ensureNode(rightTok.id, rightTok.label, activeSubgraph);
        if (leftTok.id !== rightTok.id) {
          edges.push({
            id: `e${edges.length + 1}`,
            from: leftTok.id,
            to: rightTok.id,
            label: edgeLabel ? edgeLabel.slice(0, 44) : undefined,
          });
        }
        continue;
      }

      // Standalone node declaration inside subgraph
      const solo = parseMermaidNodeToken(line);
      if (solo.id && solo.label !== solo.id) {
        ensureNode(solo.id, solo.label, activeSubgraph);
      }
    }
  }

  if (nodeOrder.length < 2 || edges.length === 0) return null;

  const limitedIds = nodeOrder.slice(0, 16);
  const allowedSet = new Set(limitedIds);
  const filteredEdges = edges.filter((e) => allowedSet.has(e.from) && allowedSet.has(e.to));

  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  for (const e of filteredEdges) {
    outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  }

  const nodes: VisualFlowNode[] = limitedIds.map((id, idx) => {
    const rawLabel = nodeLabelMap.get(id) || id;
    const { main, detail } = splitParenthetical(rawLabel);
    const group = nodeGroupMap.get(id);
    const inc = inCount.get(id) ?? 0;
    const outc = outCount.get(id) ?? 0;
    const role: FlowNodeRole =
      inc === 0
        ? "entry"
        : outc >= 3
          ? "hub"
          : outc === 0
            ? "terminal"
            : "process";
    const details = [...(nodeDetailsMap.get(id) ?? [])];
    if (detail) details.unshift(detail);
    if (group && !details.includes(`Group: ${group}`)) {
      details.push(`Group: ${group}`);
    }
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

/**
 * Checks whether an ASCII tree looks like a plain project folder/file listing
 * (e.g., `src/ ├── index.ts ├── app.tsx`) rather than an architecture/flow blueprint.
 */
function looksLikePlainFileTree(lines: string[]): boolean {
  const leafLabels: string[] = [];
  for (const l of lines) {
    const m = /[├└]──\s*(.+)$/.exec(l);
    if (!m) continue;
    leafLabels.push(m[1].trim());
  }
  if (leafLabels.length === 0) return false;
  let fileLikeCount = 0;
  for (const leaf of leafLabels) {
    const firstToken = leaf.split(/\s+/)[0] || "";
    if (FILE_EXT_RE.test(firstToken) || /^[a-z0-9_.-]+\/$/.test(firstToken)) {
      fileLikeCount++;
    }
  }
  return fileLikeCount / leafLabels.length >= 0.55;
}

/**
 * Parses hierarchical ASCII architecture diagrams like:
 *
 *   AI / MCP Client (Bitter AI / IDE / Agent)
 *      │  Streamable HTTP: http://127.0.0.1:25580/mcp (JSON-RPC 2.0 + Bearer Token)
 *      ▼
 *   [Minecraft Client Mod — JVM Process]
 *   ├── Layer 1: MCP Core & Safety
 *   │   ├── Embedded HTTP MCP Server (...)
 *   │   └── ...
 */
function tryParseAsciiArchitecture(code: string): VisualFlowGraph | null {
  const rawLines = code.split(/\r?\n/);
  const nonEmpty = rawLines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 4) return null;

  const branchLines = nonEmpty.filter((l) => /[├└]─/.test(l));
  const hasFlowArrow = nonEmpty.some((l) => /[▼↓]/.test(l));

  // Require either a clear branch tree (>= 3 branches) or flow arrows + branches
  if (branchLines.length < 3 && !(hasFlowArrow && branchLines.length >= 2)) {
    return null;
  }

  // Never hijack ordinary file trees unless they also contain vertical flow arrows (`▼`/`↓`)
  if (!hasFlowArrow && looksLikePlainFileTree(nonEmpty)) {
    return null;
  }

  // Find index of first branch line (`├──` or `└──`)
  const firstBranchIdx = nonEmpty.findIndex((l) => /[├└]─/.test(l));
  if (firstBranchIdx < 1) return null;

  const headerSlice = nonEmpty.slice(0, firstBranchIdx);
  const treeSlice = nonEmpty.slice(firstBranchIdx);

  // Extract header chain (e.g. Client -> pipe annotations -> [Hub])
  const hubRaw = cleanBracketTitle(headerSlice[headerSlice.length - 1]);
  const hubSplit = splitParenthetical(hubRaw);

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
      const cleaned = headerSlice[i]
        .replace(/^[│|▼↓\s]+/, "")
        .replace(/[│|▼↓]+$/, "")
        .trim();
      if (cleaned) pipeAnnotations.push(cleaned);
    }
  }

  // Parse tree levels by column offset of `├` / `└`
  const branchEntries: Array<{ indent: number; text: string }> = [];
  for (const line of treeSlice) {
    const m = /^([^├└]*)[├└]─+\s*(.+)$/.exec(line);
    if (!m) continue;
    branchEntries.push({
      indent: m[1].length,
      text: normalizeText(m[2]),
    });
  }
  if (branchEntries.length < 2) return null;

  const minIndent = Math.min(...branchEntries.map((b) => b.indent));

  // Group top-level branches (`indent === minIndent`) with their nested child lines
  interface TopBranch {
    title: string;
    children: string[];
  }
  const topBranches: TopBranch[] = [];
  for (const entry of branchEntries) {
    if (entry.indent <= minIndent + 1) {
      topBranches.push({ title: entry.text, children: [] });
    } else if (topBranches.length > 0) {
      topBranches[topBranches.length - 1].children.push(entry.text);
    }
  }

  if (topBranches.length < 2) return null;

  const nodes: VisualFlowNode[] = [];
  const edges: VisualFlowEdge[] = [];

  let hubId = "hub";
  let nextTier = 0;

  if (entryLabel && entryLabel.toLowerCase() !== hubSplit.main.toLowerCase()) {
    const entryId = "entry";
    nodes.push({
      id: entryId,
      badge: deriveBadge(entryLabel, 0, "entry"),
      label: entryLabel,
      sublabel: entryDetail || "Initiator",
      details: [
        ...(entryDetail ? [entryDetail] : []),
        ...pipeAnnotations,
      ],
      role: "entry",
      tier: 0,
    });
    nextTier = 1;

    // Extract concise protocol label for the edge from entry -> hub
    let edgeLabel: string | undefined;
    if (pipeAnnotations.length > 0) {
      const primary = pipeAnnotations[0];
      const protoMatch =
        /(Streamable HTTP|HTTP\/2|HTTPS|WebSocket|gRPC|JSON-RPC(?:\s*2\.0)?|IPC|stdio|REST|GraphQL|TCP|UDP)/i.exec(
          primary
        );
      edgeLabel = protoMatch
        ? primary.length <= 34
          ? primary
          : `${protoMatch[1]}${/JSON-RPC/i.test(primary) && !/JSON-RPC/i.test(protoMatch[1]) ? " · JSON-RPC" : ""}`
        : primary.slice(0, 32);
    }

    edges.push({
      id: "e_entry_hub",
      from: entryId,
      to: hubId,
      label: edgeLabel,
      kind: "primary",
    });
  } else {
    hubId = "entry";
  }

  nodes.push({
    id: hubId,
    badge: deriveBadge(hubSplit.main, nodes.length, nextTier === 0 ? "entry" : "hub"),
    label: hubSplit.main,
    sublabel:
      hubSplit.detail ||
      `${topBranches.length} ${topBranches.length === 1 ? "layer" : "layers"}`,
    details: [
      ...(hubSplit.detail ? [hubSplit.detail] : []),
      ...topBranches.map((b) => b.title),
    ],
    role: nextTier === 0 ? "entry" : "hub",
    tier: nextTier,
  });

  const layerTier = nextTier + 1;
  const cappedBranches = topBranches.slice(0, 10);

  cappedBranches.forEach((branch, idx) => {
    const nodeId = `layer_${idx + 1}`;
    const sp = splitParenthetical(branch.title);
    const cleanTitle = stripLayerPrefix(sp.main) || sp.main;
    const badge = deriveBadge(branch.title, idx, "layer");
    const details = [
      ...(sp.detail ? [sp.detail] : []),
      ...branch.children,
    ];
    const sublabel =
      branch.children.length > 0
        ? `${branch.children.length} ${branch.children.length === 1 ? "module" : "modules"}`
        : sp.detail;

    nodes.push({
      id: nodeId,
      badge,
      label: cleanTitle,
      sublabel,
      details,
      role: "layer",
      tier: layerTier,
    });

    edges.push({
      id: `e_hub_${idx + 1}`,
      from: hubId,
      to: nodeId,
      kind: "branch",
    });
  });

  return {
    title: hubSplit.main,
    subtitle:
      pipeAnnotations[0]
        ? pipeAnnotations[0].slice(0, 72)
        : `${nodes.length} nodes · ${cappedBranches.length} layers`,
    sourceKind: "ascii-architecture",
    nodes,
    edges,
    steps: buildSimulationSteps(nodes, edges),
  };
}

/**
 * Parses clean arrow pipelines such as:
 *   User Prompt -> Intent Router -> Tool Runner -> Verification -> Response
 * or multi-line:
 *   [Client] --> [API Gateway]
 *   [API Gateway] --> [Auth Service]
 *   [API Gateway] --> [Worker Queue]
 */
function tryParseArrowPipeline(code: string): VisualFlowGraph | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 24) return null;

  const arrowRe = /\s*(?:-->|==>|──▶|->|→|⇒)\s*/;
  const arrowLines = lines.filter((l) => arrowRe.test(l));
  if (arrowLines.length === 0) return null;
  if (arrowLines.length / lines.length < 0.6) return null;

  const nodeByNorm = new Map<string, VisualFlowNode>();
  const nodes: VisualFlowNode[] = [];
  const edges: VisualFlowEdge[] = [];

  const getOrCreate = (rawPart: string): VisualFlowNode => {
    const cleaned = cleanBracketTitle(rawPart);
    const sp = splitParenthetical(cleaned);
    const key = sp.main.toLowerCase();
    const existing = nodeByNorm.get(key);
    if (existing) return existing;
    const id = `p${nodes.length + 1}`;
    const node: VisualFlowNode = {
      id,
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
    const parts = line
      .split(arrowRe)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p.length <= 72);
    if (parts.length < 2) continue;
    for (let i = 0; i < parts.length - 1; i++) {
      const a = getOrCreate(parts[i]);
      const b = getOrCreate(parts[i + 1]);
      if (a.id !== b.id && !edges.some((e) => e.from === a.id && e.to === b.id)) {
        edges.push({
          id: `pe${edges.length + 1}`,
          from: a.id,
          to: b.id,
          kind: "primary",
        });
      }
    }
  }

  if (nodes.length < 3 || nodes.length > 14 || edges.length < 2) return null;

  // Assign entry/terminal roles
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

/**
 * Main entry point: returns a structured `VisualFlowGraph` if the fenced code block
 * represents a visual flow / architecture diagram, or `null` if it should render as
 * a normal syntax code block.
 */
export function parseVisualFlowBlock(
  code: string,
  lang?: string
): VisualFlowGraph | null {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 16_000) return null;

  const normalizedLang = (lang || "").trim().toLowerCase();
  const isExplicit = EXPLICIT_DIAGRAM_LANGS.has(normalizedLang);

  if (!isExplicit && normalizedLang && CODE_LANG_BLOCKLIST.has(normalizedLang)) {
    return null;
  }

  // Guard untagged blocks against accidentally capturing real source code
  if (!isExplicit && CODE_SYNTAX_HEURISTIC_RE.test(trimmed)) {
    return null;
  }

  if (normalizedLang === "flow" || normalizedLang === "diagram" || normalizedLang === "nodegraph") {
    const jsonGraph = tryParseFlowJson(trimmed);
    if (jsonGraph) return jsonGraph;
  }

  const mermaidGraph = tryParseMermaid(trimmed);
  if (mermaidGraph) return mermaidGraph;

  const asciiGraph = tryParseAsciiArchitecture(trimmed);
  if (asciiGraph) return asciiGraph;

  const arrowGraph = tryParseArrowPipeline(trimmed);
  if (arrowGraph) return arrowGraph;

  return null;
}

/**
 * Wraps a node label cleanly into 1 or 2 crisp lines on word boundaries so long
 * descriptions (e.g. "Smooth Aim + Human Delay + Break") remain fully legible
 * without harsh single-line truncation.
 */
export function wrapNodeLabel(label: string, maxCharsPerLine = 22): string[] {
  const clean = label.replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(" ");
  if (words.length === 1) {
    return [clean.slice(0, maxCharsPerLine - 1) + "…"];
  }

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
  const line2 =
    rest.length <= maxCharsPerLine + 2
      ? rest
      : `${rest.slice(0, maxCharsPerLine)}…`;
  return [line1, line2];
}

/**
 * Computes crisp, non-overlapping Apple-proportioned SVG coordinates & smooth
 * cubic Bézier edges for any `VisualFlowGraph`.
 *
 * Supports:
 *  - Auto orientation (Horizontal when tiers <= 4, Vertical when tiers >= 5)
 *  - Explicit Horizontal (`LR`) or Vertical (`TB`) direction override in Open Graph Studio
 *  - 2-line wrapped node labels so long titles never get cramped or cut off
 *  - Multi-lane staggered feedback loops so multiple return arrows never collide
 */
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
    requestedDir === "vertical"
      ? true
      : requestedDir === "horizontal"
        ? false
        : sortedTierKeys.length >= 5;

  if (useVertical) {
    const padX = 28;
    const padY = 24;
    const colGap = 24;
    const rowGap = 54;

    // Count upward feedback edges ahead of time to reserve clean staggered right lanes
    const tierIndexById = new Map<string, number>();
    sortedTierKeys.forEach((k, idx) => {
      for (const n of tiers.get(k) ?? []) tierIndexById.set(n.id, idx);
    });
    const upwardFeedbackCount = graph.edges.filter(
      (e) => (tierIndexById.get(e.from) ?? 0) > (tierIndexById.get(e.to) ?? 0)
    ).length;
    const rightFeedbackReserve = upwardFeedbackCount > 0 ? 34 + upwardFeedbackCount * 28 : 0;

    // Measure each row naturally (readable 1:1 scale, never crushed into 190px!)
    const rowSpecs = sortedTierKeys.map((key) => {
      const list = tiers.get(key) ?? [];
      const items = list.map((node) => {
        const lines = wrapNodeLabel(node.label, list.length >= 3 ? 21 : 28);
        const longest = Math.max(...lines.map((l) => l.length));
        const width = Math.max(156, Math.min(256, Math.round(longest * 7.2 + 46)));
        const height = lines.length > 1 ? 54 : 42;
        return { node, lines, width, height };
      });
      const rowWidth =
        items.reduce((s, it) => s + it.width, 0) + Math.max(0, items.length - 1) * colGap;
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
        const yOffset = Math.round((row.rowHeight - item.height) / 2);
        const ln: LayoutNode = {
          ...item.node,
          x: cursorX,
          y: cursorY + yOffset,
          width: item.width,
          height: item.height,
          lines: item.lines,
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

      let startX: number;
      let startY: number;
      let endX: number;
      let endY: number;
      let pathD: string;
      let labelX: number;
      let labelY: number;
      let isFeedback = false;

      if (dst.y >= src.y + src.height - 4) {
        // Standard top-to-bottom forward Bézier curve
        startX = src.x + src.width / 2;
        startY = src.y + src.height;
        endX = dst.x + dst.width / 2;
        endY = dst.y;
        const dy = Math.max(22, (endY - startY) * 0.5);
        pathD = `M ${startX} ${startY} C ${startX} ${startY + dy}, ${endX} ${endY - dy}, ${endX} ${endY}`;
        labelX = startX + (endX - startX) * 0.52;
        labelY = startY + (endY - startY) * 0.48;
      } else if (src.y >= dst.y + dst.height - 4) {
        // Staggered upward feedback loop curving cleanly along dedicated right-margin lanes.
        // If another sibling sits to the right of `src` on the same row, drop slightly under
        // the row first so the dashed path never cuts behind sibling nodes!
        isFeedback = true;
        const laneIdx = feedbackLaneIdx;
        const laneX = contentRightEdge + 26 + laneIdx * 28;
        feedbackLaneIdx += 1;
        const hasRightSibling = layoutNodes.some(
          (other) =>
            other.id !== src.id &&
            Math.abs(other.y - src.y) < 18 &&
            other.x > src.x + src.width - 4
        );
        endX = dst.x + dst.width;
        endY = dst.y + dst.height / 2 + Math.min(12, laneIdx * 5);
        const r = 12;
        if (hasRightSibling) {
          startX = src.x + src.width / 2;
          startY = src.y + src.height;
          const underY = src.y + src.height + 14 + laneIdx * 8;
          pathD = [
            `M ${startX} ${startY}`,
            `L ${startX} ${underY - r / 2}`,
            `Q ${startX} ${underY} ${startX + r} ${underY}`,
            `L ${laneX - r} ${underY}`,
            `Q ${laneX} ${underY} ${laneX} ${underY - r}`,
            `L ${laneX} ${endY + r}`,
            `Q ${laneX} ${endY} ${laneX - r} ${endY}`,
            `L ${endX} ${endY}`,
          ].join(" ");
        } else {
          startX = src.x + src.width;
          startY = src.y + src.height / 2;
          pathD = [
            `M ${startX} ${startY}`,
            `L ${laneX - r} ${startY}`,
            `Q ${laneX} ${startY} ${laneX} ${startY - r}`,
            `L ${laneX} ${endY + r}`,
            `Q ${laneX} ${endY} ${laneX - r} ${endY}`,
            `L ${endX} ${endY}`,
          ].join(" ");
        }
        labelX = laneX - 6;
        labelY = (startY + endY) / 2;
      } else {
        // Same-row horizontal connector
        const goingRight = dst.x >= src.x;
        startX = goingRight ? src.x + src.width : src.x;
        startY = src.y + src.height / 2;
        endX = goingRight ? dst.x : dst.x + dst.width;
        endY = dst.y + dst.height / 2;
        const midX = (startX + endX) / 2;
        pathD = `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`;
        labelX = midX;
        labelY = Math.min(startY, endY) - 10;
      }

      layoutEdges.push({
        ...edge,
        pathD,
        startX,
        startY,
        endX,
        endY,
        labelX,
        labelY,
        isFeedback,
      });
    }

    return {
      width: canvasWidth,
      height: totalHeight,
      direction: "vertical",
      nodes: layoutNodes,
      edges: layoutEdges,
    };
  }

  // Horizontal Left-to-Right layout (generous spacing + 2-line wrap + staggered bottom feedback lanes)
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

  const getNodeSpec = (node: VisualFlowNode) => {
    const lines = wrapNodeLabel(node.label, node.role === "layer" ? 26 : 22);
    const longest = Math.max(...lines.map((l) => l.length));
    const width = Math.max(154, Math.min(246, Math.round(longest * 7.2 + 44)));
    const height = lines.length > 1 ? 54 : 42;
    return { lines, width, height };
  };

  const colSpecs = sortedTierKeys.map((key) => {
    const list = tiers.get(key) ?? [];
    const items = list.map((node) => ({ node, ...getNodeSpec(node) }));
    const colW = Math.max(154, ...items.map((it) => it.width));
    const colH =
      items.reduce((s, it) => s + it.height, 0) + Math.max(0, items.length - 1) * rowGap;
    return { items, colW, colH };
  });

  const contentHeight = Math.max(176, ...colSpecs.map((c) => c.colH));
  const totalHeight = contentHeight + padY * 2 + bottomFeedbackReserve;
  const totalWidth =
    padX * 2 +
    colSpecs.reduce((sum, c) => sum + c.colW, 0) +
    Math.max(0, colSpecs.length - 1) * colGap;

  const layoutNodes: LayoutNode[] = [];
  const nodePosMap = new Map<string, LayoutNode>();

  let cursorX = padX;
  for (const col of colSpecs) {
    let cursorY = padY + Math.round((contentHeight - col.colH) / 2);
    for (const item of col.items) {
      const x = cursorX + Math.round((col.colW - item.width) / 2);
      const ln: LayoutNode = {
        ...item.node,
        x,
        y: cursorY,
        width: item.width,
        height: item.height,
        lines: item.lines,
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

    let startX: number;
    let startY: number;
    let endX: number;
    let endY: number;
    let pathD: string;
    let labelX: number;
    let labelY: number;
    let isFeedback = false;

    if (dst.x >= src.x + src.width - 8) {
      // Standard left-to-right forward Bézier curve
      startX = src.x + src.width;
      startY = src.y + src.height / 2;
      endX = dst.x;
      endY = dst.y + dst.height / 2;
      const dx = Math.max(36, (endX - startX) * 0.5);
      pathD = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = (startY + endY) / 2 - 11;
    } else if (src.x >= dst.x + dst.width - 8) {
      // Staggered right-to-left feedback loop routed cleanly along bottom lanes
      isFeedback = true;
      const laneY = contentBottomEdge + 24 + backwardLaneIdx * 28;
      backwardLaneIdx += 1;
      startX = src.x + src.width / 2;
      startY = src.y + src.height;
      endX = dst.x + dst.width / 2 + Math.min(18, (backwardLaneIdx - 1) * 8);
      endY = dst.y + dst.height;
      const r = 14;
      pathD = [
        `M ${startX} ${startY}`,
        `L ${startX} ${laneY - r}`,
        `Q ${startX} ${laneY} ${startX - r} ${laneY}`,
        `L ${endX + r} ${laneY}`,
        `Q ${endX} ${laneY} ${endX} ${laneY - r}`,
        `L ${endX} ${endY}`,
      ].join(" ");
      labelX = (startX + endX) / 2;
      labelY = laneY - 7;
    } else {
      // Same-column vertical connector
      const goingDown = dst.y >= src.y;
      startX = src.x + src.width / 2;
      startY = goingDown ? src.y + src.height : src.y;
      endX = dst.x + dst.width / 2;
      endY = goingDown ? dst.y : dst.y + dst.height;
      const midY = (startY + endY) / 2;
      pathD = `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2 + 12;
      labelY = midY;
    }

    layoutEdges.push({
      ...edge,
      pathD,
      startX,
      startY,
      endX,
      endY,
      labelX,
      labelY,
      isFeedback,
    });
  }

  return {
    width: totalWidth,
    height: totalHeight,
    direction: "horizontal",
    nodes: layoutNodes,
    edges: layoutEdges,
  };
}
