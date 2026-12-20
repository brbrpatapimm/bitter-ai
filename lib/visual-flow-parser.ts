import {
  CODE_LANG_BLOCKLIST,
  CODE_SYNTAX_HEURISTIC_RE,
  EXPLICIT_DIAGRAM_LANGS,
  type FlowLayoutDirection,
  type FlowNodeRole,
  type LayoutEdge,
  type LayoutNode,
  type VisualFlowEdge,
  type VisualFlowGraph,
  type VisualFlowLayout,
  type VisualFlowNode,
  type VisualFlowStep,
} from "./visual-flow/types";
import { tryParseFlowJson, tryParseMermaid } from "./visual-flow/parsers-structured";
import { tryParseArrowPipeline, tryParseAsciiArchitecture } from "./visual-flow/parsers-text";
import { computeVisualFlowLayout, wrapNodeLabel } from "./visual-flow/layout";

export type {
  FlowNodeRole,
  VisualFlowNode,
  VisualFlowEdge,
  VisualFlowStep,
  VisualFlowGraph,
  LayoutNode,
  LayoutEdge,
  FlowLayoutDirection,
  VisualFlowLayout,
};
export { wrapNodeLabel, computeVisualFlowLayout };

export function parseVisualFlowBlock(code: string, lang?: string): VisualFlowGraph | null {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 16_000) return null;

  const normalizedLang = (lang || "").trim().toLowerCase();
  const isExplicit = EXPLICIT_DIAGRAM_LANGS.has(normalizedLang);

  if (!isExplicit && normalizedLang && CODE_LANG_BLOCKLIST.has(normalizedLang)) return null;
  if (!isExplicit && CODE_SYNTAX_HEURISTIC_RE.test(trimmed)) return null;

  if (normalizedLang === "flow" || normalizedLang === "diagram" || normalizedLang === "nodegraph") {
    const jsonGraph = tryParseFlowJson(trimmed);
    if (jsonGraph) return jsonGraph;
  }

  return tryParseMermaid(trimmed) ?? tryParseAsciiArchitecture(trimmed) ?? tryParseArrowPipeline(trimmed);
}
