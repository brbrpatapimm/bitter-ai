import type { WorkflowReviewFinding } from "@/lib/types";
import {
  extractReadableSummary,
  normalizeFindingItem,
  salvageTruncatedFindingsJson,
} from "@/lib/workflow/parsers/json-recovery";

function collectJsonCandidates(clean: string): string[] {
  const candidates: string[] = [];
  const closedBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let lastClosedEnd = 0;
  while ((match = closedBlockRe.exec(clean)) !== null) {
    lastClosedEnd = closedBlockRe.lastIndex;
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  // Catch an unclosed/truncated ```json block at the tail of the output
  const tailAfterClosed = clean.slice(lastClosedEnd);
  const unclosedMatch = /```(?:json)?\s*(\{[\s\S]*|\[[\s\S]*)$/i.exec(tailAfterClosed);
  if (unclosedMatch?.[1]?.trim()) {
    candidates.push(unclosedMatch[1].trim());
  }

  if (
    (clean.startsWith("{") && clean.endsWith("}")) ||
    (clean.startsWith("[") && clean.endsWith("]"))
  ) {
    candidates.push(clean);
  } else {
    const firstBrace = clean.indexOf('{"summary"');
    const altBrace = firstBrace >= 0 ? firstBrace : clean.indexOf('{"findings"');
    if (altBrace >= 0) {
      candidates.push(clean.slice(altBrace));
    }
  }
  return candidates;
}

export type ReviewParseReason =
  | "ok"
  | "empty_response"
  | "corrupted_json"
  | "truncated_json"
  | "markdown_fallback";

function tryParseJsonCandidates(
  clean: string,
  candidates: string[]
): {
  summary: string;
  findings: WorkflowReviewFinding[];
  reviewIncomplete: boolean;
  parseReason: ReviewParseReason;
} | null {
  for (let i = candidates.length - 1; i >= 0; i--) {
    const rawCandidate = candidates[i].replace(/,\s*([}\]])/g, "$1");
    try {
      const parsed = JSON.parse(rawCandidate) as
        | Array<Record<string, unknown>>
        | {
            summary?: string;
            findings?: Array<Record<string, unknown>>;
            issues?: Array<Record<string, unknown>>;
            bugs?: Array<Record<string, unknown>>;
          };
      const rawArr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.findings)
          ? parsed.findings
          : Array.isArray(parsed?.issues)
            ? parsed.issues
            : Array.isArray(parsed?.bugs)
              ? parsed.bugs
              : null;
      if (rawArr) {
        const normalized = rawArr
          .map((item) => normalizeFindingItem(item))
          .filter((f): f is WorkflowReviewFinding => Boolean(f))
          .slice(0, 25);
        const parsedSum =
          !Array.isArray(parsed) && typeof parsed.summary === "string"
            ? parsed.summary.trim()
            : "";
        return {
          summary:
            parsedSum ||
            (normalized.length === 0
              ? extractReadableSummary(clean, 0)
              : `Found ${normalized.length} verified issue(s).`),
          findings: normalized,
          reviewIncomplete: false,
          parseReason: "ok",
        };
      }
    } catch {
      const salvaged = salvageTruncatedFindingsJson(rawCandidate);
      if (salvaged.findings.length > 0) {
        return {
          summary:
            salvaged.summary?.trim() ||
            extractReadableSummary(clean, salvaged.findings.length),
          findings: salvaged.findings.slice(0, 25),
          reviewIncomplete: true,
          parseReason: "truncated_json",
        };
      }
    }
  }
  return null;
}

const PATH_LEAD_RE =
  /^(?:\*\*|`)?((?:[\w@.-]+[\\/])+[\w@.-]+(?:\.[\w]+)?|[\w@.-]+\.[a-z0-9]{1,8})(?::(\d+)(?:-\d+)?)?(?:\*\*|`)?\s*(?:[—–:-]\s*)?(.*)$/i;

function buildFindingFromLine(
  severity: WorkflowReviewFinding["severity"],
  body: string
): WorkflowReviewFinding | null {
  const pathMatch = PATH_LEAD_RE.exec(body);
  const file = pathMatch ? pathMatch[1] : "workspace";
  const line = pathMatch?.[2] ? Number(pathMatch[2]) : undefined;
  const rest = (pathMatch ? pathMatch[3] : body).trim();
  const splitFix = rest.split(/\s*(?:->|fix:|remediation:)\s*/i);
  const issueText = splitFix[0].replace(/^\*\*|\*\*$/g, "").trim();
  if (!issueText || issueText.length < 4) return null;
  return {
    severity,
    file,
    ...(line ? { line } : {}),
    issue: issueText.slice(0, 320),
    fix: (splitFix[1] || "Apply surgical fix and verify.").trim().slice(0, 240),
  };
}

function parseMarkdownFindings(clean: string): WorkflowReviewFinding[] {
  const findings: WorkflowReviewFinding[] = [];
  const inlineSevRe =
    /^(?:[-*+]|\d+[.)]|#{2,6})\s*(?:\*\*|__)?\[?(CRITICAL|HIGH|MEDIUM|LOW)\]?(?:\*\*|__)?[:\s—–-]+(.+)$/i;
  const groupHeadingRe =
    /^(?:#{2,6}\s*|\*\*)(?:.*\b)?(CRITICAL|HIGH|MEDIUM|LOW)(?:\s+(?:SEVERITY|PRIORITY|BUGS?|ISSUES?|FINDINGS?))?(?:\*\*)?[:\s]*$/i;
  const plainItemRe = /^(?:[-*+]|\d+[.)])\s+(.+)$/;

  let activeGroupSeverity: WorkflowReviewFinding["severity"] | null = null;
  const withoutCodeFences = clean
    .replace(/```[\s\S]*?```/g, "")
    .replace(/```[\s\S]*$/g, "");

  for (const rawLine of withoutCodeFences.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const grp = groupHeadingRe.exec(trimmed);
    if (grp) {
      activeGroupSeverity = grp[1].toLowerCase() as WorkflowReviewFinding["severity"];
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed) && !inlineSevRe.test(trimmed)) {
      activeGroupSeverity = null;
      continue;
    }

    const inlineMatch = inlineSevRe.exec(trimmed);
    const sev = inlineMatch
      ? (inlineMatch[1].toLowerCase() as WorkflowReviewFinding["severity"])
      : activeGroupSeverity;
    const body = inlineMatch
      ? (inlineMatch[2] || "").trim()
      : activeGroupSeverity
        ? (plainItemRe.exec(trimmed)?.[1] || "").trim()
        : "";
    if (!sev || !body) continue;

    const item = buildFindingFromLine(sev, body);
    if (item) findings.push(item);
    if (findings.length >= 25) break;
  }

  return findings;
}

export function parseReviewerFindingsFromText(rawText: string): {
  summary: string;
  findings: WorkflowReviewFinding[];
  reviewIncomplete: boolean;
  parseReason: ReviewParseReason;
} {
  const clean = (rawText || "").trim();
  if (!clean) {
    return {
      summary: "Review incomplete — no findings reported (empty reviewer response).",
      findings: [],
      reviewIncomplete: true,
      parseReason: "empty_response",
    };
  }

  const candidates = collectJsonCandidates(clean);
  const jsonResult = tryParseJsonCandidates(clean, candidates);
  if (jsonResult) return jsonResult;

  const findings = parseMarkdownFindings(clean);
  const looksLikeBrokenJson =
    candidates.length > 0 ||
    /```json/i.test(clean) ||
    clean.startsWith("{") ||
    clean.startsWith("[");
  if (findings.length === 0 && looksLikeBrokenJson) {
    return {
      summary: "Review incomplete — malformed JSON output from reviewer.",
      findings: [],
      reviewIncomplete: true,
      parseReason: "corrupted_json",
    };
  }

  return {
    summary: extractReadableSummary(clean, findings.length),
    findings,
    reviewIncomplete: false,
    parseReason: "markdown_fallback",
  };
}

export function hasBlockingReviewFindings(findings: WorkflowReviewFinding[]): boolean {
  return findings.some(
    (f) => !f.resolved && (f.severity === "critical" || f.severity === "high")
  );
}
