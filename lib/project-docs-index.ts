import "server-only";

import fs from "node:fs";
import path from "node:path";

export type ProjectDocKind = "AGENTS" | "DESIGN" | "ARCHITECTURE";

export interface IndexedDocSection {
  heading: string;
  body: string;
  charCount: number;
}

export interface IndexedProjectDoc {
  kind: ProjectDocKind;
  label: string;
  filePath: string;
  charCount: number;
  sections: IndexedDocSection[];
}

const MAX_ALWAYS_ON_AGENTS_CHARS = 2_400;
const MAX_LAZY_SECTION_CHARS = 2_400;

const UI_DESIGN_INTENT_RE =
  /\b(ui|ux|gui|design|desain|tampilan|layout|css|tailwind|warna|color|palette|font|typography|tipografi|komponen|component|modal|dialog|card|button|tombol|sidebar|header|footer|theme|dark|light|animation|animasi|hover|spacing|padding|border|icon|ikon|mockup|wireframe|referensi|slop|minimalis|ghost|scroll|responsive)\b/i;

const ARCH_INTENT_RE =
  /\b(arch|architecture|arsitektur|modul|module|layer|flow|alur|pipeline|schema|database|sqlite|api|route|endpoint|state\s*machine|refactor|struktur|structure|dependency|integrasi|integration|harness|memory|queue|stream|sse|ipc|tauri|backend|frontend|concurrency|lock|race|cache|token|performance|perf|fps)\b/i;

const DOC_STOPWORDS = new Set([
  "yang", "dan", "atau", "dari", "untuk", "dengan", "pada", "ini", "itu", "saya", "kamu", "anda",
  "bisa", "mau", "tolong", "coba", "oke", "lanjut", "langsung", "biar", "agar", "jadi", "tidak",
  "the", "and", "for", "with", "from", "into", "that", "this", "what", "when", "where", "how",
  "should", "could", "would", "make", "need", "want", "please", "just", "only", "also",
]);

const BILINGUAL_TOKEN_SYNONYMS: Record<string, string[]> = {
  warna: ["color", "colors", "palette", "theme"],
  tipografi: ["typography", "font", "fonts"],
  huruf: ["typography", "font"],
  tombol: ["button", "buttons"],
  tampilan: ["design", "layout", "ui", "style"],
  desain: ["design", "ui", "ux"],
  komponen: ["component", "components"],
  arsitektur: ["architecture", "module", "layer"],
  struktur: ["architecture", "structure"],
  antrean: ["queue"],
  memori: ["memory"],
  alur: ["flow", "pipeline"],
};

function tokenizeForScoring(text: string): string[] {
  const base = (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !DOC_STOPWORDS.has(t));
  const out = new Set<string>(base);
  for (const tok of base) {
    const syns = BILINGUAL_TOKEN_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) out.add(s);
    }
  }
  return Array.from(out);
}

/**
 * Splits a Markdown document into `## Heading` sections so only the relevant 1-2 sections
 * need to be injected per turn instead of dumping the entire file.
 */
export function parseMarkdownSections(content: string): IndexedDocSection[] {
  const lines = (content || "").split(/\r?\n/);
  const sections: IndexedDocSection[] = [];
  let currentHeading = "Overview";
  let buf: string[] = [];

  const flush = () => {
    const body = buf.join("\n").trim();
    if (body) {
      sections.push({
        heading: currentHeading,
        body,
        charCount: body.length,
      });
    }
    buf = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
    if (headingMatch) {
      flush();
      currentHeading = headingMatch[1].trim();
    } else {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

function findFirstExistingDoc(
  cwd: string,
  candidates: Array<{ label: string; relPath: string }>
): { label: string; filePath: string } | null {
  const root = path.resolve(cwd);
  for (const c of candidates) {
    const full = path.join(root, c.relPath);
    if (fs.existsSync(full)) {
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 0) {
          return { label: c.label, filePath: full };
        }
      } catch {
        // ignore unreadable
      }
    }
  }
  return null;
}

export function discoverWorkspaceContextDocs(cwd?: string): IndexedProjectDoc[] {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const specs: Array<{
    kind: ProjectDocKind;
    candidates: Array<{ label: string; relPath: string }>;
  }> = [
    {
      kind: "AGENTS",
      candidates: [
        { label: "AGENTS.md", relPath: "AGENTS.md" },
        { label: "AGENT.md", relPath: "AGENT.md" },
        { label: ".bitter/AGENTS.md", relPath: path.join(".bitter", "AGENTS.md") },
        { label: ".bitter/AGENT.md", relPath: path.join(".bitter", "AGENT.md") },
      ],
    },
    {
      kind: "DESIGN",
      candidates: [
        { label: "DESIGN.md", relPath: "DESIGN.md" },
        { label: ".bitter/DESIGN.md", relPath: path.join(".bitter", "DESIGN.md") },
      ],
    },
    {
      kind: "ARCHITECTURE",
      candidates: [
        { label: "ARCHITECTURE.md", relPath: "ARCHITECTURE.md" },
        { label: ".bitter/ARCHITECTURE.md", relPath: path.join(".bitter", "ARCHITECTURE.md") },
      ],
    },
  ];

  const found: IndexedProjectDoc[] = [];
  for (const spec of specs) {
    const hit = findFirstExistingDoc(cwd, spec.candidates);
    if (!hit) continue;
    try {
      const raw = fs.readFileSync(hit.filePath, "utf8").trim();
      if (!raw) continue;
      found.push({
        kind: spec.kind,
        label: hit.label,
        filePath: hit.filePath,
        charCount: raw.length,
        sections: parseMarkdownSections(raw),
      });
    } catch {
      // ignore read failure
    }
  }
  return found;
}

/**
 * Reads a specific section (or compact overview) from AGENTS.md / DESIGN.md / ARCHITECTURE.md.
 */
export function readProjectDocSection(options: {
  cwd: string;
  doc: ProjectDocKind;
  section?: string;
  maxChars?: number;
}): { ok: boolean; label?: string; headings?: string[]; content?: string; error?: string } {
  const docs = discoverWorkspaceContextDocs(options.cwd);
  const target = docs.find((d) => d.kind === options.doc);
  if (!target) {
    return {
      ok: false,
      error: `${options.doc}.md not found in workspace root or .bitter/ folder.`,
    };
  }
  const headings = target.sections.map((s) => s.heading);
  const cap = Math.min(options.maxChars ?? 4_000, 8_000);

  if (options.section && options.section.trim()) {
    const q = options.section.trim().toLowerCase();
    const matched =
      target.sections.find((s) => s.heading.toLowerCase() === q) ??
      target.sections.find((s) => s.heading.toLowerCase().includes(q));
    if (!matched) {
      return {
        ok: false,
        label: target.label,
        headings,
        error: `Section "${options.section}" not found in ${target.label}. Available headings: ${headings.join(", ")}`,
      };
    }
    const text = `## ${matched.heading}\n${matched.body}`;
    return {
      ok: true,
      label: target.label,
      headings,
      content: text.length > cap ? `${text.slice(0, cap)}\n... (truncated)` : text,
    };
  }

  const combined = target.sections.map((s) => `## ${s.heading}\n${s.body}`).join("\n\n");
  return {
    ok: true,
    label: target.label,
    headings,
    content: combined.length > cap ? `${combined.slice(0, cap)}\n... (truncated)` : combined,
  };
}

function selectTopRelevantSections(
  doc: IndexedProjectDoc,
  queryTokens: string[],
  maxSections = 2,
  maxChars = 1_200
): IndexedDocSection[] {
  if (doc.sections.length === 0) return [];
  const scored = doc.sections.map((sec, idx) => {
    const headingLow = sec.heading.toLowerCase();
    const bodyLow = sec.body.toLowerCase();
    let score = idx === 0 ? 0.5 : 0; // slight tie-breaker for Overview
    for (const tok of queryTokens) {
      if (headingLow.includes(tok)) score += 3;
      else if (bodyLow.includes(tok)) score += 1;
    }
    return { sec, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const picked: IndexedDocSection[] = [];
  let used = 0;
  for (const item of scored) {
    if (picked.length >= maxSections) break;
    if (picked.length > 0 && item.score <= 0.5) break;
    const clippedBody =
      item.sec.body.length > maxChars - used
        ? `${item.sec.body.slice(0, Math.max(220, maxChars - used)).trimEnd()}...`
        : item.sec.body;
    picked.push({
      heading: item.sec.heading,
      body: clippedBody,
      charCount: clippedBody.length,
    });
    used += clippedBody.length;
    if (used >= maxChars) break;
  }
  return picked;
}

/**
 * Builds TWO token-efficient prompt blocks for workspace docs:
 * 1. `staticPrefixBlock`: Always-on compact `AGENTS.md` (<= 2,400 chars) + tiny 2-line manifest
 *    listing `## Headings` of `DESIGN.md` & `ARCHITECTURE.md` (cache-friendly!).
 * 2. `lazyDynamicBlock`: Intent-routed top 1-2 sections from `DESIGN.md` and/or `ARCHITECTURE.md`
 *    ONLY when the current turn's intent matches UI/design or architecture (0 chars on casual turns!).
 */
export function buildTieredProjectDocsContext(options: {
  cwd?: string;
  userMessage: string;
  toolProfile: string;
}): {
  docs: IndexedProjectDoc[];
  staticPrefixBlock: string;
  lazyDynamicBlock: string;
  loadedLazyKinds: ProjectDocKind[];
  savedCharsEstimate: number;
} {
  const docs = discoverWorkspaceContextDocs(options.cwd);
  if (docs.length === 0) {
    return {
      docs: [],
      staticPrefixBlock: "",
      lazyDynamicBlock: "",
      loadedLazyKinds: [],
      savedCharsEstimate: 0,
    };
  }

  const agentsDoc = docs.find((d) => d.kind === "AGENTS");
  const lazyDocs = docs.filter((d) => d.kind === "DESIGN" || d.kind === "ARCHITECTURE");

  // Tier 0: Static KV-cache-friendly prefix (compact AGENTS.md + tiny heading manifest)
  const staticParts: string[] = [];
  if (agentsDoc) {
    const raw = agentsDoc.sections.map((s) => `## ${s.heading}\n${s.body}`).join("\n\n");
    const clipped =
      raw.length > MAX_ALWAYS_ON_AGENTS_CHARS
        ? `${raw.slice(0, MAX_ALWAYS_ON_AGENTS_CHARS).trimEnd()}\n... (use read_project_doc(doc="AGENTS", section="...") for more)`
        : raw;
    staticParts.push(`### ${agentsDoc.label}\n${clipped}`);
  }
  if (lazyDocs.length > 0) {
    const manifestLines = lazyDocs.map((d) => {
      const hs = d.sections.map((s) => s.heading).slice(0, 10).join(" | ");
      return `- ${d.label} (${d.charCount} chars) — sections: ${hs}`;
    });
    staticParts.push(
      [
        "### Project Docs Manifest (Lazy — call `read_project_doc(doc, section)` if you need another section)",
        ...manifestLines,
      ].join("\n")
    );
  }

  const staticPrefixBlock =
    staticParts.length > 0
      ? `\n\n<workspace_docs_core>\n${staticParts.join("\n\n")}\n</workspace_docs_core>`
      : "";

  // Tier 1: Intent-routed lazy section loading (0 chars on casual Q&A!)
  const loadedLazyKinds: ProjectDocKind[] = [];
  const lazyParts: string[] = [];
  const totalLazySourceChars = lazyDocs.reduce((sum, d) => sum + d.charCount, 0);
  let totalLazyInjectedChars = 0;

  if (options.toolProfile !== "casual" && lazyDocs.length > 0) {
    const msg = options.userMessage || "";
    const queryTokens = tokenizeForScoring(msg);
    const wantsDesign = UI_DESIGN_INTENT_RE.test(msg);
    const wantsArch =
      ARCH_INTENT_RE.test(msg) ||
      (options.toolProfile === "coding" && !wantsDesign && msg.length >= 28);

    const perDocBudget = wantsDesign && wantsArch ? Math.floor(MAX_LAZY_SECTION_CHARS / 2) : MAX_LAZY_SECTION_CHARS;

    for (const d of lazyDocs) {
      if (d.kind === "DESIGN" && !wantsDesign) continue;
      if (d.kind === "ARCHITECTURE" && !wantsArch) continue;
      const picked = selectTopRelevantSections(d, queryTokens, 2, perDocBudget);
      if (picked.length === 0) continue;
      loadedLazyKinds.push(d.kind);
      const rendered = picked.map((s) => `## ${s.heading}\n${s.body}`).join("\n\n");
      totalLazyInjectedChars += rendered.length;
      lazyParts.push(`### ${d.label} (Relevant Sections)\n${rendered}`);
    }
  }

  const lazyDynamicBlock =
    lazyParts.length > 0
      ? `\n\n<workspace_docs_relevant>\n${lazyParts.join("\n\n")}\n</workspace_docs_relevant>`
      : "";

  const savedCharsEstimate = Math.max(0, totalLazySourceChars - totalLazyInjectedChars);

  return {
    docs,
    staticPrefixBlock,
    lazyDynamicBlock,
    loadedLazyKinds,
    savedCharsEstimate,
  };
}
