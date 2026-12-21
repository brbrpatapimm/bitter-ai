import type { WorkflowReviewFinding } from "@/lib/types";

function normalizeSeverity(item: Record<string, unknown>): WorkflowReviewFinding["severity"] {
  const rawSev = String(item.severity ?? item.level ?? item.priority ?? "medium").toLowerCase();
  if (rawSev.includes("crit") || rawSev === "p0") return "critical";
  if (rawSev.includes("high") || rawSev === "p1") return "high";
  if (rawSev.includes("low") || rawSev === "p3") return "low";
  return "medium";
}

function normalizeLineNumber(item: Record<string, unknown>): number | undefined {
  const rawLine = item.line ?? item.lineNumber ?? item.startLine;
  if (typeof rawLine === "number" && Number.isFinite(rawLine)) {
    const n = Math.floor(rawLine);
    return n > 0 ? n : undefined;
  }
  if (typeof rawLine === "string" && /^\d+$/.test(rawLine.trim())) {
    const n = Number(rawLine.trim());
    return n > 0 ? n : undefined;
  }
  return undefined;
}

export function normalizeFindingItem(
  item: Record<string, unknown>
): WorkflowReviewFinding | null {
  const issue = String(
    item.issue ?? item.description ?? item.title ?? item.problem ?? item.message ?? ""
  ).trim();
  if (!issue) return null;
  const line = normalizeLineNumber(item);
  const category = typeof item.category === "string" && item.category.trim() ? item.category.trim() : undefined;
  const impact = typeof item.impact === "string" && item.impact.trim() ? item.impact.trim() : undefined;
  const evidence = typeof item.evidence === "string" && item.evidence.trim() ? item.evidence.trim() : undefined;
  const repro =
    typeof item.repro === "string" && item.repro.trim()
      ? item.repro.trim()
      : typeof item.reproduction === "string" && item.reproduction.trim()
        ? item.reproduction.trim()
        : undefined;
  const doneCriteria =
    typeof item.doneCriteria === "string" && item.doneCriteria.trim()
      ? item.doneCriteria.trim()
      : typeof item.done_criteria === "string" && item.done_criteria.trim()
        ? item.done_criteria.trim()
        : undefined;
  return {
    severity: normalizeSeverity(item),
    file: String(item.file ?? item.path ?? item.location ?? "workspace").trim() || "workspace",
    ...(line ? { line } : {}),
    issue,
    fix: String(
      item.fix ?? item.suggestion ?? item.recommendation ?? "Apply surgical fix and verify."
    ).trim(),
    ...(category ? { category } : {}),
    ...(impact ? { impact } : {}),
    ...(evidence ? { evidence } : {}),
    ...(repro ? { repro } : {}),
    ...(doneCriteria ? { doneCriteria } : {}),
  };
}

/** Salvage complete `{...}` finding objects & optional `"summary"` from a truncated/malformed JSON string. */
export function salvageTruncatedFindingsJson(raw: string): {
  summary: string | null;
  findings: WorkflowReviewFinding[];
} {
  const findings: WorkflowReviewFinding[] = [];
  let salvagedSummary: string | null = null;
  const sumMatch = /"summary"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(raw);
  if (sumMatch?.[1]) {
    try {
      salvagedSummary = JSON.parse(`"${sumMatch[1]}"`) as string;
    } catch {
      salvagedSummary = sumMatch[1];
    }
  }

  let depth = 0;
  let objStart = -1;
  let inString = false;
  let escaped = false;
  const hasFindingsKey = /"(?:findings|issues|bugs)"\s*:/.test(raw);
  const targetDepth = hasFindingsKey ? 2 : 1;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      if (depth === targetDepth) {
        objStart = i;
      }
    } else if (ch === "}") {
      if (objStart >= 0 && depth === targetDepth) {
        const candidate = raw.slice(objStart, i + 1).replace(/,\s*([}\]])/g, "$1");
        objStart = -1;
        if (/"(?:issue|description|problem|title)"\s*:/.test(candidate)) {
          try {
            const parsedObj = JSON.parse(candidate) as Record<string, unknown>;
            const norm = normalizeFindingItem(parsedObj);
            if (norm) findings.push(norm);
          } catch {
            // Skip malformed object
          }
        }
        if (findings.length >= 25) break;
      }
      depth = Math.max(0, depth - 1);
    }
  }
  return { summary: salvagedSummary, findings };
}

export function extractReadableSummary(clean: string, findingsCount: number): string {
  const withoutFences = clean
    .replace(/```[\s\S]*?```/g, "")
    .replace(/```(?:json)?[\s\S]*$/i, "")
    .trim();
  const paragraphs = withoutFences
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split(/\r?\n/)
        .map((l) => l.trim())
        // Skip bare markdown heading lines like "### Aggregated Audit Summary"
        .filter((l) => l && !/^#{1,6}\s+/.test(l))
        .join(" ")
        .trim()
    )
    .filter((p) => p.length > 0 && !p.startsWith("{") && !p.startsWith("["));
  const substantive = paragraphs.find((p) => p.length >= 16) ?? paragraphs[0] ?? "";
  if (substantive) {
    return substantive.slice(0, 600);
  }
  return findingsCount === 0
    ? "Review completed cleanly."
    : `Found ${findingsCount} verified finding(s).`;
}
