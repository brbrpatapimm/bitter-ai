import { describe, expect, it } from "vitest";
import {
  hasBlockingReviewFindings,
  parseReviewerFindingsFromText,
} from "@/lib/workflow-orchestrator";

describe("parseReviewerFindingsFromText", () => {
  it("handles empty text gracefully", () => {
    const res = parseReviewerFindingsFromText("   ");
    expect(res.findings).toEqual([]);
    expect(res.summary).toMatch(/no findings/i);
  });

  it("prefers the last valid JSON block containing findings", () => {
    const text = [
      "Example snippet:",
      "```json",
      '{"unrelated":true}',
      "```",
      "Final review:",
      "```json",
      JSON.stringify({
        summary: "Found 1 blocking issue",
        findings: [
          {
            severity: "critical",
            file: "lib/auth.ts",
            line: 42,
            issue: "Missing auth check",
            fix: "Call resolveAuth",
          },
          {
            severity: "low",
            file: "lib/ui.ts",
            issue: "Minor label wording",
            fix: "Optional polish",
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseReviewerFindingsFromText(text);
    expect(parsed.summary).toBe("Found 1 blocking issue");
    expect(parsed.findings).toHaveLength(2);
    expect(parsed.findings[0]).toMatchObject({
      severity: "critical",
      file: "lib/auth.ts",
      line: 42,
      issue: "Missing auth check",
      fix: "Call resolveAuth",
    });
    expect(hasBlockingReviewFindings(parsed.findings)).toBe(true);
  });

  it("handles trailing commas and alternate keys (issues / top-level array)", () => {
    const trailing = '```json\n{"summary":"Trailing ok","issues":[{"severity":"p1","path":"a.ts","line":"15","description":"Race","recommendation":"Lock"},],}\n```';
    const r1 = parseReviewerFindingsFromText(trailing);
    expect(r1.findings).toHaveLength(1);
    expect(r1.findings[0]).toMatchObject({
      severity: "high",
      file: "a.ts",
      line: 15,
      issue: "Race",
      fix: "Lock",
    });

    const arr = '[{"severity":"medium","file":"b.ts","issue":"Stale cache","fix":"Invalidate"}]';
    const r2 = parseReviewerFindingsFromText(arr);
    expect(r2.findings).toHaveLength(1);
    expect(r2.findings[0].severity).toBe("medium");
  });

  it("salvages complete finding objects from unclosed truncated JSON and strips bare heading", () => {
    const truncated =
      '### Aggregated Audit Summary\n\nFound 3 logic bugs.\n\n```json\n{"summary":"Found 3 verified bugs","findings":[{"severity":"high","file":"SafetyGuard.java","line":232,"issue":"Lock-held callback deadlock","fix":"Release lock first"},{"severity":"medium","file":"LocalPathfinder.java","line":275,"issue":"Staircase midpoint deleted","fix":"Check dy change"},{"severity":"low","file":"EventWaiter.java","issue":"Truncated mid-str';

    const res = parseReviewerFindingsFromText(truncated);
    expect(res.findings).toHaveLength(2);
    expect(res.summary).toBe("Found 3 verified bugs");
    expect(res.summary).not.toBe("### Aggregated Audit Summary");
    expect(res.findings[0].file).toBe("SafetyGuard.java");
    expect(res.findings[1].file).toBe("LocalPathfinder.java");
  });

  it("parses grouped severity headings, numbered lists, bold bullets & filename-less items", () => {
    const grouped = [
      "### Aggregated Audit Summary",
      "",
      "Audit uncovered critical locking and pathfinding bugs.",
      "",
      "#### Critical",
      "1. `SafetyGuard.java:232` — calls expiry hook under lock -> release lock first",
      "",
      "#### High",
      "- `LocalPathfinder.java:275` — deletes staircase midpoint -> preserve step",
      "- **[MEDIUM]** Race condition without filename -> serialize with mutex",
    ].join("\n");

    const res = parseReviewerFindingsFromText(grouped);
    expect(res.findings).toHaveLength(3);
    expect(res.findings[0]).toMatchObject({
      severity: "critical",
      file: "SafetyGuard.java",
      line: 232,
    });
    expect(res.findings[1]).toMatchObject({
      severity: "high",
      file: "LocalPathfinder.java",
      line: 275,
    });
    expect(res.findings[2]).toMatchObject({
      severity: "medium",
      file: "workspace",
    });
    expect(res.summary).toMatch(/Audit uncovered critical locking/);
  });

  it("classifies blocking findings correctly (resolved findings do not block)", () => {
    expect(
      hasBlockingReviewFindings([
        { severity: "high", file: "a.ts", issue: "Fixed bug", fix: "Done", resolved: true },
        { severity: "medium", file: "b.ts", issue: "Minor", fix: "Clean" },
      ])
    ).toBe(false);
  });
});
