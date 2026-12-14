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
}

export interface LayoutEdge extends VisualFlowEdge {
  pathD: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  labelX: number;
  labelY: number;
}

export interface VisualFlowLayout {
  width: number;
  height: number;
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

  const tierMap = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((indeg.get(n.id) ?? 0) === 0) {
      tierMap.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0 && nodes.length > 0) {
    tierMap.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }

  let guard = 0;
  while (queue.length > 0 && guard < 200) {
    guard++;
    const cur = queue.shift()!;
    const curTier = tierMap.get(cur) ?? 0;
    for (const nxt of out.get(cur) ?? []) {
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
 * Computes crisp, non-overlapping Apple-proportioned SVG coordinates & smooth
 * cubic Bézier edges for any `VisualFlowGraph`.
 *
 * Automatically chooses:
 *  - Horizontal Left-to-Right when tiers <= 4 (ideal for 2-4 stage architectures)
 *  - Vertical Top-to-Bottom when tiers >= 5 (prevents 1500px+ horizontal stretching in 680px chat)
 */
export function computeVisualFlowLayout(graph: VisualFlowGraph): VisualFlowLayout {
  const tiers = new Map<number, VisualFlowNode[]>();
  for (const node of graph.nodes) {
    const list = tiers.get(node.tier) ?? [];
    list.push(node);
    tiers.set(node.tier, list);
  }

  const sortedTierKeys = Array.from(tiers.keys()).sort((a, b) => a - b);
  const useVertical = sortedTierKeys.length >= 5;

  if (useVertical) {
    const padX = 16;
    const padY = 14;
    const colGap = 14;
    const rowGap = 38;
    const nodeH = 40;
    const maxRowCount = Math.max(
      1,
      ...sortedTierKeys.map((k) => (tiers.get(k) ?? []).length)
    );
    const canvasWidth = maxRowCount >= 4 ? 680 : maxRowCount === 3 ? 650 : 620;

    const layoutNodes: LayoutNode[] = [];
    const nodePosMap = new Map<string, LayoutNode>();

    let cursorY = padY;
    for (const key of sortedTierKeys) {
      const list = tiers.get(key) ?? [];
      const count = list.length;
      const availW = canvasWidth - padX * 2 - Math.max(0, count - 1) * colGap;
      const maxPerNode = count === 1 ? 360 : Math.floor(availW / count);

      const widths = list.map((n) => {
        const desired = Math.max(132, Math.min(maxPerNode, n.label.length * 6.8 + 42));
        return Math.min(maxPerNode, Math.round(desired));
      });
      const rowTotalW =
        widths.reduce((sum, w) => sum + w, 0) + Math.max(0, count - 1) * colGap;
      let cursorX = Math.round((canvasWidth - rowTotalW) / 2);

      list.forEach((node, idx) => {
        const w = widths[idx];
        const ln: LayoutNode = {
          ...node,
          x: cursorX,
          y: cursorY,
          width: w,
          height: nodeH,
        };
        layoutNodes.push(ln);
        nodePosMap.set(ln.id, ln);
        cursorX += w + colGap;
      });

      cursorY += nodeH + rowGap;
    }

    const totalHeight = cursorY - rowGap + padY;
    const layoutEdges: LayoutEdge[] = [];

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

      if (dst.y >= src.y + src.height - 4) {
        // Standard top-to-bottom forward Bézier curve
        startX = src.x + src.width / 2;
        startY = src.y + src.height;
        endX = dst.x + dst.width / 2;
        endY = dst.y;
        const dy = Math.max(18, (endY - startY) * 0.52);
        pathD = `M ${startX} ${startY} C ${startX} ${startY + dy}, ${endX} ${endY - dy}, ${endX} ${endY}`;
        labelX = (startX + endX) / 2;
        labelY = (startY + endY) / 2 - 4;
      } else if (src.y >= dst.y + dst.height - 4) {
        // Upward feedback loop curving cleanly along the right margin
        startX = src.x + src.width;
        startY = src.y + src.height / 2;
        endX = dst.x + dst.width;
        endY = dst.y + dst.height / 2;
        const arcX = Math.min(canvasWidth - 6, Math.max(startX, endX) + 28);
        pathD = `M ${startX} ${startY} C ${arcX} ${startY}, ${arcX} ${endY}, ${endX} ${endY}`;
        labelX = arcX - 8;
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
        labelY = Math.min(startY, endY) - 8;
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
      });
    }

    return {
      width: canvasWidth,
      height: totalHeight,
      nodes: layoutNodes,
      edges: layoutEdges,
    };
  }

  const colGap = sortedTierKeys.length <= 3 ? 68 : 54;
  const rowGap = 11;
  const padX = 12;
  const padY = 14;

  const getNodeDims = (node: VisualFlowNode): { width: number; height: number } => {
    const labelLen = node.label.length;
    const baseW =
      node.role === "layer"
        ? Math.min(220, Math.max(176, labelLen * 7 + 44))
        : node.role === "hub"
          ? Math.min(188, Math.max(152, labelLen * 7 + 40))
          : Math.min(176, Math.max(140, labelLen * 7 + 38));
    return { width: baseW, height: 40 };
  };

  // Determine per-column widths and total heights
  const colWidths: number[] = [];
  const colHeights: number[] = [];
  for (const key of sortedTierKeys) {
    const list = tiers.get(key) ?? [];
    let maxW = 148;
    let totalH = 0;
    list.forEach((n, idx) => {
      const dims = getNodeDims(n);
      if (dims.width > maxW) maxW = dims.width;
      totalH += dims.height + (idx > 0 ? rowGap : 0);
    });
    colWidths.push(maxW);
    colHeights.push(totalH);
  }

  const contentHeight = Math.max(150, ...colHeights);
  const totalHeight = contentHeight + padY * 2;
  const totalWidth =
    padX * 2 +
    colWidths.reduce((sum, w) => sum + w, 0) +
    Math.max(0, sortedTierKeys.length - 1) * colGap;

  const layoutNodes: LayoutNode[] = [];
  const nodePosMap = new Map<string, LayoutNode>();

  let cursorX = padX;
  sortedTierKeys.forEach((key, colIdx) => {
    const list = tiers.get(key) ?? [];
    const colW = colWidths[colIdx];
    const colH = colHeights[colIdx];
    let cursorY = padY + Math.round((contentHeight - colH) / 2);

    for (const node of list) {
      const dims = getNodeDims(node);
      const x = cursorX + Math.round((colW - dims.width) / 2);
      const ln: LayoutNode = {
        ...node,
        x,
        y: cursorY,
        width: dims.width,
        height: dims.height,
      };
      layoutNodes.push(ln);
      nodePosMap.set(ln.id, ln);
      cursorY += dims.height + rowGap;
    }
    cursorX += colW + colGap;
  });

  const layoutEdges: LayoutEdge[] = [];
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

    if (dst.x >= src.x + src.width - 8) {
      // Standard left-to-right forward Bézier curve
      startX = src.x + src.width;
      startY = src.y + src.height / 2;
      endX = dst.x;
      endY = dst.y + dst.height / 2;
      const dx = Math.max(32, (endX - startX) * 0.52);
      pathD = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = (startY + endY) / 2 - 12;
    } else if (src.x >= dst.x + dst.width - 8) {
      // Feedback loop right-to-left arching cleanly below
      startX = src.x + src.width / 2;
      startY = src.y + src.height;
      endX = dst.x + dst.width / 2;
      endY = dst.y + dst.height;
      const arcY = Math.max(startY, endY) + 36;
      pathD = `M ${startX} ${startY} C ${startX} ${arcY}, ${endX} ${arcY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = arcY - 6;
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
    });
  }

  return {
    width: totalWidth,
    height: totalHeight,
    nodes: layoutNodes,
    edges: layoutEdges,
  };
}
