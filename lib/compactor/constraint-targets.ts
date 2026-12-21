import { redactSecrets } from "@/lib/secret-mask";

export type ConstraintOperation = "edit" | "delete" | "push" | "deploy" | "general";

export interface ParsedConstraintTarget {
  raw: string;
  normalized: string;
  kind: "file" | "folder";
}

export interface ExpandedConstraintUnit {
  id: string;
  target?: string;
  targetKind: "file" | "folder" | "global";
  operation: ConstraintOperation;
  text: string;
  sourceText: string;
  clauseIndex: number;
}

const QUOTED_PATH_RE = /[`"']([^`"'\n]+\.[a-zA-Z0-9]{1,10})[`"']/gu;
const QUOTED_FOLDER_RE = /[`"']([^`"'\n]+[\\/])[`"']/gu;
const VERB_SPACED_PATH_RE =
  /\b(?:edit|ubah|sentuh|touch|modify|larangan(?:\s+pada)?|restriction(?:\s+on)?)\s+((?:\.?[\\/])?(?:[\p{L}\p{N}_.-]+(?:[ \t][\p{L}\p{N}_.-]+)*[\\/])+[\p{L}\p{N}_.-]+(?:[ \t][\p{L}\p{N}_.-]+)*\.[a-zA-Z0-9]{1,10})/giu;
const UNQUOTED_PATH_RE =
  /(?<![\p{L}\p{N}_./\\-])(?:\.?[\\/])?(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+\.[a-zA-Z0-9]{1,10}(?![\p{L}\p{N}_/\\-])(?!\.[a-zA-Z0-9])/gu;
const KEYWORD_FOLDER_RE =
  /\b(?:folder|direktori|directory|dir)\s+(?:[`"']([^`"'\n]+)[`"']|((?:\.?[\\/])?[\p{L}\p{N}_.-]+(?:[\\/][\p{L}\p{N}_.-]+)*[\\/]?))/giu;
const TRAILING_SLASH_FOLDER_RE =
  /(?<![\p{L}\p{N}_./\\-])(?:\.?[\\/])?([\p{L}\p{N}_.-]+(?:[\\/][\p{L}\p{N}_.-]+)*)[\\/](?![\p{L}\p{N}_./\\-])/gu;

const EXPLICIT_REVOKE_ALL_CONSTRAINTS_RE =
  /\b(?:(?:cabut|batalkan|hapus)\s+semua\s+larangan|(?:cancel|lift|revoke|clear|remove)\s+all\s+restrictions|all\s+restrictions\s+(?:are\s+)?(?:lifted|cancelled|canceled|removed)|tidak\s+ada\s+larangan\s+lagi)\b/i;

const EXPLICIT_REVOKE_ALL_EDITS_RE =
  /\b(?:boleh\s+(?:edit|ubah)\s+semua(?:\s+(?:file|berkas))?|bebas\s+(?:edit|ubah)\s+semua|(?:you\s+)?may\s+(?:edit|modify)\s+all\s+files|allow\s+editing\s+all\s+files)\b/i;

const PROHIBITION_LEAD_RE =
  /^\s*(?:(?:tapi|tetapi|namun|but|however)\s+)?((?:jangan\s+(?:pernah\s+)?|dilarang\s+|do\s+not\s+|don't\s+|never\s+|must\s+not\s+|forbidden\s+to\s+)(?:edit|ubah|sentuh|touch|modify|tulis|write|delete|hapus|push|deploy))/i;

export function normalizeWorkspaceRelativePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/[.,;:!?]+$/, "")
    .replace(/\/+/g, "/")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function normalizeFolderTarget(raw: string): string {
  const base = normalizeWorkspaceRelativePath(raw).replace(/\/+$/, "");
  if (!base) return "";
  return `${base}/`;
}

export function getPathBasename(normalizedPath: string): string {
  const trimmed = normalizedPath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function extractFileTargets(text: string): string[] {
  const targets = new Set<string>();
  const add = (raw: string) => {
    const norm = normalizeWorkspaceRelativePath(raw);
    if (norm && !norm.endsWith("/") && /\.[a-z0-9]{1,10}$/.test(norm)) {
      targets.add(norm);
    }
  };

  for (const m of text.matchAll(QUOTED_PATH_RE)) add(m[1]);
  for (const m of text.matchAll(VERB_SPACED_PATH_RE)) {
    const candidate = m[1];
    // Never let an unquoted spaced-path match span across a file extension or list conjunction
    if (/\.[a-z0-9]{1,10}\s+/i.test(candidate)) continue;
    if (/\s+(?:dan|and|atau|or|serta|tapi|tetapi|but|saja|only|sekarang|now)\s+/i.test(candidate)) continue;
    add(candidate);
  }
  const spacedOrQuoted = Array.from(targets);
  for (const m of text.matchAll(UNQUOTED_PATH_RE)) {
    const norm = normalizeWorkspaceRelativePath(m[0]);
    if (!norm) continue;
    const subsumed = spacedOrQuoted.some(
      (existing) => existing !== norm && (existing.endsWith(`/${norm}`) || existing.endsWith(` ${norm}`))
    );
    if (!subsumed) add(norm);
  }
  return Array.from(targets);
}

export function extractFolderTargets(text: string): string[] {
  const folders = new Set<string>();
  const addFolder = (raw: string | undefined) => {
    if (!raw) return;
    const norm = normalizeFolderTarget(raw);
    // Avoid treating a file with extension as a folder unless explicitly trailing-slashed
    if (!norm) return;
    const withoutSlash = norm.slice(0, -1);
    if (/\.[a-z0-9]{1,10}$/.test(withoutSlash) && !/[\\/]\s*$/.test(raw)) return;
    folders.add(norm);
  };

  for (const m of text.matchAll(QUOTED_FOLDER_RE)) addFolder(m[1]);
  for (const m of text.matchAll(KEYWORD_FOLDER_RE)) addFolder(m[1] || m[2]);
  for (const m of text.matchAll(TRAILING_SLASH_FOLDER_RE)) addFolder(`${m[1]}/`);

  return Array.from(folders);
}

export function extractScopedTargets(text: string): ParsedConstraintTarget[] {
  const files = extractFileTargets(text);
  const folders = extractFolderTargets(text);
  const items: ParsedConstraintTarget[] = [];
  const seen = new Set<string>();

  for (const f of files) {
    const key = `file:${f}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ raw: f, normalized: f, kind: "file" });
  }
  for (const dir of folders) {
    // Skip folder if a more specific file inside that exact folder was already extracted
    // only when the folder wasn't explicitly named via keyword/trailing slash alone;
    // keep folder target when explicitly specified.
    const key = `folder:${dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ raw: dir, normalized: dir, kind: "folder" });
  }
  return items;
}

export function detectConstraintOperation(clause: string): ConstraintOperation {
  if (/\b(?:push|force[- ]?push|publish|release|rilis)\b/i.test(clause)) return "push";
  if (/\b(?:deploy|deploy\s+prod)\b/i.test(clause)) return "deploy";
  if (/\b(?:delete|hapus|remove|unlink)\b/i.test(clause)) return "delete";
  if (/\b(?:edit|ubah|sentuh|touch|modify|tulis|write|overwrite|timpa)\b/i.test(clause)) return "edit";
  return "general";
}

export function isExplicitRevokeAllClause(clause: string): {
  revokeAll: boolean;
  operation: ConstraintOperation | "all";
} {
  if (EXPLICIT_REVOKE_ALL_CONSTRAINTS_RE.test(clause)) {
    return { revokeAll: true, operation: "all" };
  }
  if (EXPLICIT_REVOKE_ALL_EDITS_RE.test(clause)) {
    return { revokeAll: true, operation: "edit" };
  }
  return { revokeAll: false, operation: "all" };
}

export function splitConstraintClauses(raw: string): string[] {
  const sentenceParts = raw
    .split(/(?<=[.!?\n])\s+|\r?\n+|;\s+/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const clauses: string[] = [];
  for (const part of sentenceParts) {
    const subParts = part
      .split(/,\s+(?=(?:tapi|tetapi|namun|melainkan|kecuali|but|however|except)\b)/i)
      .map((s) => s.trim())
      .filter(Boolean);
    clauses.push(...subParts);
  }
  return clauses;
}

export function compactLongClausePreservingImportant(
  clause: string,
  maxLen = 280,
  importantTerms: string[] = []
): string {
  const safe = redactSecrets(clause).replace(/\s+/g, " ").trim();
  if (safe.length <= maxLen) return safe;

  const lower = safe.toLowerCase();
  const focusSnippets: string[] = [];
  for (const term of importantTerms) {
    const norm = term.trim();
    if (!norm) continue;
    const idx = lower.indexOf(norm.toLowerCase());
    if (idx < 0) continue;
    const start = Math.max(0, idx - 36);
    const end = Math.min(safe.length, idx + norm.length + 36);
    focusSnippets.push(safe.slice(start, end).trim());
  }

  if (focusSnippets.length > 0) {
    const joinedFocus = Array.from(new Set(focusSnippets)).join(" ... ");
    if (joinedFocus.length <= maxLen - 30) {
      const headBudget = Math.max(24, maxLen - joinedFocus.length - 6);
      const head = safe.slice(0, headBudget).trimEnd();
      if (!joinedFocus.toLowerCase().includes(head.toLowerCase().slice(0, 20))) {
        return `${head} ... ${joinedFocus}`.slice(0, maxLen);
      }
      return joinedFocus.slice(0, maxLen);
    }
    return joinedFocus.slice(0, maxLen);
  }

  // Keep both head and tail so directive/target clauses after long background survive
  const headLen = Math.floor((maxLen - 5) * 0.45);
  const tailLen = maxLen - 5 - headLen;
  return `${safe.slice(0, headLen).trimEnd()} ... ${safe.slice(-tailLen).trimStart()}`;
}

function buildSingleTargetClauseText(safeClause: string, target: ParsedConstraintTarget): string {
  const leadMatch = safeClause.match(PROHIBITION_LEAD_RE);
  const lead = leadMatch ? leadMatch[1].trim() : "Jangan edit";
  const label = target.kind === "folder" ? `folder ${target.normalized}` : target.normalized;
  return `${lead} ${label}.`.slice(0, 280);
}

export function expandConstraintClauseToUnits(
  clause: string,
  clauseIndex: number
): ExpandedConstraintUnit[] {
  // Always extract targets and operations BEFORE any length compaction so targets
  // appearing past 280 characters of preamble are never dropped.
  const fullSafe = redactSecrets(clause).replace(/\s+/g, " ").trim();
  const operation = detectConstraintOperation(fullSafe);
  const targets = extractScopedTargets(fullSafe);
  const safeClause = compactLongClausePreservingImportant(
    fullSafe,
    280,
    targets.map((t) => t.raw)
  );

  if (targets.length === 0) {
    return [
      {
        id: `c:${operation}:global:${safeClause.toLowerCase().slice(0, 48)}`,
        targetKind: "global",
        operation,
        text: safeClause,
        sourceText: safeClause,
        clauseIndex,
      },
    ];
  }

  if (targets.length === 1) {
    const t = targets[0];
    const displayText = safeClause.toLowerCase().includes(t.normalized)
      ? safeClause
      : buildSingleTargetClauseText(fullSafe, t);
    return [
      {
        id: `c:${operation}:${t.kind}:${t.normalized}`,
        target: t.normalized,
        targetKind: t.kind,
        operation,
        text: displayText,
        sourceText: safeClause,
        clauseIndex,
      },
    ];
  }

  return targets.map((t) => ({
    id: `c:${operation}:${t.kind}:${t.normalized}`,
    target: t.normalized,
    targetKind: t.kind,
    operation,
    text: buildSingleTargetClauseText(fullSafe, t),
    sourceText: safeClause,
    clauseIndex,
  }));
}

export interface TargetMatchConstraintLike {
  text: string;
  target?: string;
  targetKind?: "file" | "folder" | "global";
  operation?: ConstraintOperation;
}

function operationsCompatible(
  constraintOp: ConstraintOperation | undefined,
  liftOp: ConstraintOperation
): boolean {
  const cOp = constraintOp ?? "general";
  if (liftOp === "general" || cOp === "general") return true;
  return cOp === liftOp;
}

export function matchConstraintsForLift<T extends TargetMatchConstraintLike>(
  activeConstraints: T[],
  liftedTarget: ParsedConstraintTarget,
  liftOperation: ConstraintOperation
): { matched: T[]; ambiguous: T[] } {
  const compatible = activeConstraints.filter((c) => operationsCompatible(c.operation, liftOperation));

  if (liftedTarget.kind === "folder") {
    const prefix = liftedTarget.normalized; // guaranteed trailing "/"
    const matched = compatible.filter((c) => {
      const targets = c.target ? [c.target] : extractScopedTargets(c.text).map((x) => x.normalized);
      return targets.some((t) => t === prefix || t.startsWith(prefix));
    });
    return { matched, ambiguous: [] };
  }

  const withFileTargets = compatible.map((fact) => ({
    fact,
    targets:
      fact.target && fact.targetKind === "file"
        ? [fact.target]
        : extractFileTargets(fact.text),
  }));

  // Exact workspace-relative path match always takes priority
  const exactMatches = withFileTargets
    .filter((item) => item.targets.includes(liftedTarget.normalized))
    .map((item) => item.fact);

  // If caller provided a qualified path (contains '/'), NEVER fall back to basename matching
  if (liftedTarget.normalized.includes("/")) {
    return { matched: exactMatches, ambiguous: [] };
  }

  // Bare filename: check exact matches first, and detect basename ambiguity across distinct paths
  const basenameItems = withFileTargets.filter((item) =>
    item.targets.some((t) => getPathBasename(t) === liftedTarget.normalized)
  );
  const distinctPaths = new Set(
    basenameItems.flatMap((item) =>
      item.targets.filter((t) => getPathBasename(t) === liftedTarget.normalized)
    )
  );

  if (distinctPaths.size > 1) {
    // Ambiguous bare filename matching multiple protected paths -> keep ALL protected
    return { matched: [], ambiguous: basenameItems.map((i) => i.fact) };
  }
  if (exactMatches.length > 0) {
    return { matched: exactMatches, ambiguous: [] };
  }
  return {
    matched: basenameItems.length === 1 ? [basenameItems[0].fact] : [],
    ambiguous: [],
  };
}
