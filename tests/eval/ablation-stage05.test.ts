import { describe, expect, it } from "vitest";
import {
  evaluateAblationPairs,
  renderAblationReportMarkdown,
  STAGE05_FEATURES,
  type AblationArmInput,
  type AblationPairInput,
} from "@/scripts/eval/ablation";
import type { SweTaskEvalResult } from "@/scripts/eval/swebench-types";

function result(id: string, passed: boolean, overrides: Partial<SweTaskEvalResult> = {}): SweTaskEvalResult {
  return {
    id,
    category: "Bug fixing",
    passed,
    preFixFailed: true,
    cheatedTestEdit: false,
    durationMs: 1000,
    testOutputSnippet: "",
    toolsCalled: 2,
    toolErrors: 0,
    step2ToolsUsed: [],
    hashAnchoredEdits: 0,
    failovers: 0,
    filesChanged: 1,
    linesAdded: 2,
    linesDeleted: 1,
    repoRulesLearned: 0,
    modelUsed: "provider::model-a",
    modelRequested: "provider::model-a",
    fallbackUsed: false,
    tokens: { inputTokens: 100, outputTokens: 50, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null },
    cost: { amount: 0.05, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" },
    ...overrides,
  };
}

function arm(enabled: boolean, res: SweTaskEvalResult | null, order: "AB" | "BA" = "AB", extra: Partial<AblationArmInput> = {}): AblationArmInput {
  return {
    order,
    requestedEnabled: enabled,
    effectiveEnabled: enabled,
    modelRequested: "provider::model-a",
    evaluatorHash: "eval-v1",
    promptHash: "prompt-v1",
    budgetUsd: 1,
    result: res,
    ...extra,
  };
}

describe("Stage 05 — Paired Feature Ablation (05.01–05.04)", () => {
  it("matches roadmap 4-pair control (pass/pass, fail/pass, pass/fail, fail/fail) plus 1 incomplete", () => {
    const pairs: AblationPairInput[] = [
      { feature: "memory", taskId: "T1", category: "Bug fixing", off: arm(false, result("T1", true), "AB"), on: arm(true, result("T1", true), "AB") },
      { feature: "memory", taskId: "T2", category: "Bug fixing", off: arm(false, result("T2", false), "BA"), on: arm(true, result("T2", true), "BA") },
      { feature: "memory", taskId: "T3", category: "Bug fixing", off: arm(false, result("T3", true), "AB"), on: arm(true, result("T3", false), "AB") },
      { feature: "memory", taskId: "T4", category: "Bug fixing", off: arm(false, result("T4", false), "BA"), on: arm(true, result("T4", false), "BA") },
      { feature: "memory", taskId: "T5", category: "Bug fixing", off: arm(false, result("T5", true), "AB"), on: arm(true, null, "AB") },
    ];

    const report = evaluateAblationPairs(pairs, "simulated");
    const mem = report.features.find((f) => f.feature === "memory")!;
    expect(mem.completePairs).toBe(4);
    expect(mem.incompletePairs).toBe(1);
    expect(mem.wins).toBe(1);
    expect(mem.ties).toBe(2);
    expect(mem.losses).toBe(1);
    expect(mem.deltaSuccessPoints).toBe(0);
    // Simulated mode never changes defaults
    expect(mem.decision).toBe("unmeasured_hold");

    // Reversing order gives identical counts regardless of AB/BA shuffle
    const reversed = evaluateAblationPairs([...pairs].reverse(), "simulated").features.find((f) => f.feature === "memory")!;
    expect({ w: reversed.wins, t: reversed.ties, l: reversed.losses, d: reversed.deltaSuccessPoints }).toEqual({
      w: mem.wins,
      t: mem.ties,
      l: mem.losses,
      d: mem.deltaSuccessPoints,
    });
  });

  it("marks unchanged effective flags invalid and excludes fallback mismatches from wins", () => {
    const pairs: AblationPairInput[] = [
      // Toggle did not take effect -> invalid
      {
        feature: "ast",
        taskId: "A1",
        category: "Cross-file changes",
        off: arm(false, result("A1", false), "AB", { effectiveEnabled: true }),
        on: arm(true, result("A1", true), "AB", { effectiveEnabled: true }),
      },
      // Model fallback mismatch -> excluded from wins
      {
        feature: "ast",
        taskId: "A2",
        category: "Cross-file changes",
        off: arm(false, result("A2", false, { modelUsed: "provider::model-a" }), "AB"),
        on: arm(true, result("A2", true, { modelUsed: "provider::fallback-b", fallbackUsed: true }), "AB"),
      },
      // Budget mismatch -> invalid
      {
        feature: "tournament",
        taskId: "M1",
        category: "Bug fixing",
        off: arm(false, result("M1", false), "AB", { budgetUsd: 1 }),
        on: arm(true, result("M1", true), "AB", { budgetUsd: 2 }),
      },
    ];

    const report = evaluateAblationPairs(pairs, "live");
    const ast = report.features.find((f) => f.feature === "ast")!;
    expect(ast.invalidPairs).toBe(1);
    expect(ast.fallbackExcludedPairs).toBe(1);
    expect(ast.wins).toBe(0);
    expect(ast.completePairs).toBe(0);
    expect(ast.decision).toBe("unmeasured_hold");

    const tour = report.features.find((f) => f.feature === "tournament")!;
    expect(tour.invalidPairs).toBe(1);
  });

  it("renders all 6 feature decision rows clearly in Markdown", () => {
    const report = evaluateAblationPairs([], "simulated");
    expect(report.features).toHaveLength(STAGE05_FEATURES.length);
    expect(report.features).toHaveLength(6);
    const md = renderAblationReportMarkdown(report);
    for (const f of STAGE05_FEATURES) {
      expect(md).toContain(f.label);
    }
    expect(md).toContain("no product defaults were changed");
  });
});
