import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { classifyTurnTaskKind } from "@/lib/chat/turn-outcome/decision";
import { analyzeTestIntegrity, parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { SemanticStuckDetector } from "@/lib/swe-diagnostics";
import { evaluateStepGuards } from "@/lib/chat/turn-guards";
import { createTurnRunProgress, createTurnStepProgress } from "@/lib/chat/turn-progress";
import { createToolTurnState } from "@/lib/chat/tools/context";

describe("beta.32 Smoke100 root-cause fixes", () => {
  it("BUG-1: warm-shell filters PowerShell NativeCommandError when LASTEXITCODE is 0", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "lib/warm-shell.ts"), "utf8");
    expect(src).toContain("NativeCommandError");
    expect(src).toContain("NativeCommandErrorMessage");
    expect(src).toContain("$__nonNativeErrors.Count -gt 0");
  });

  it("BUG-2: healthy 2-cycle TDD edit->test->edit->test does not false-trigger oscillation_ab_loop", () => {
    const det = new SemanticStuckDetector();
    det.recordAction("edit_file", "src/query-parser.js");
    det.recordAction("run_command", "npm test");
    det.recordAction("edit_file", "src/query-parser.js");
    det.recordAction("run_command", "npm test");
    expect(det.checkOscillationOrReadLoop().stuck).toBe(false);

    // 3rd identical alternating cycle still triggers oscillation!
    det.recordAction("edit_file", "src/query-parser.js");
    det.recordAction("run_command", "npm test");
    const sig = det.checkOscillationOrReadLoop();
    expect(sig.stuck).toBe(true);
    expect(sig.kind).toBe("oscillation_ab_loop");

    // Passing verification resets action oscillation cleanly
    det.resetActionOscillation();
    expect(det.checkOscillationOrReadLoop().stuck).toBe(false);
  });

  it("BUG-3: explicit PLAN ONLY / no-write prompts are classified as plan, not edit", () => {
    expect(
      classifyTurnTaskKind({
        message: "PLAN ONLY (do NOT create or modify any code files yet): design 5 modules.",
      })
    ).toBe("plan");
    expect(
      classifyTurnTaskKind({
        message: "Tolong review arsitektur ini saja, jangan ubah atau buat file apapun dulu.",
      })
    ).toBe("plan");
    expect(
      classifyTurnTaskKind({
        message: "Create src/auth.js implementing JWT verification.",
      })
    ).toBe("edit");
  });

  it("BUG-4: empty zero-tool response triggers recovery nudge instead of silent exit", () => {
    const turnProgress = createTurnRunProgress(null);
    const stepProgress = createTurnStepProgress(false);
    const toolTurn = createToolTurnState("antigravity::gemini-helium-high", process.cwd());
    const chatMessages: Array<{ role: string; content: string }> = [];
    const recordGuard = vi.fn();

    const decision = evaluateStepGuards({
      calls: [],
      turnProgress,
      isPlanMode: false,
      isExplicitDesktopFastTurn: false,
      message: "Create src/kway-merge.js",
      stepProgress,
      traceRecorder: { recordGuard } as never,
      toolTurn,
      send: vi.fn(),
      chatMessages: chatMessages as never,
      isActiveDesktopContext: false,
      isFinalWrapUpStep: false,
      computerUseGuard: { isHalted: () => ({ halted: false }) } as never,
      assistantTextBeforeStep: "",
      step: 0,
      canUseLocalFs: true,
      toolsUsed: [],
    });

    expect(decision).toBe("continue");
    expect(turnProgress.emptyResponseRetries).toBe(1);
    expect(turnProgress.forceFreshAcpSessionNextStep).toBe(true);
    expect(recordGuard).toHaveBeenCalledWith("empty_response_retry:1");
  });

  it("BUG-7: python unittest -v and pytest -v are not misclassified as help/version commands", () => {
    const res = parseVerificationOutput(
      "python -m unittest discover -s tests -v",
      "test_lexer (tests.test_quantdsl.TestLexer) ... ok\n\nRan 16 tests in 0.030s\n\nOK\n",
      0
    );
    expect(res.helpOrMetaOutputDetected).toBe(false);
    expect(res.effectiveStatus).toBe("passed");

    // Runner version/help flags still trigger helpOrMetaOutputDetected
    const ver = parseVerificationOutput("npx vitest --version", "vitest/3.0.0\n", 0);
    expect(ver.helpOrMetaOutputDetected).toBe(true);
  });

  it("BUG-8: platform-guarded t.skip in brand-new multi-assertion test file does not trigger false skip_added", () => {
    const cleanNewTest = analyzeTestIntegrity([
      {
        path: "test/security.test.js",
        originalContent: "",
        proposedContent: [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'test("blocks traversal", () => { assert.throws(() => read("../x")); assert.ok(true); });',
          'test("symlink escape", (t) => {',
          '  try { assert.throws(() => read("link")); } catch (err) {',
          '    if (err.code === "EPERM") { t.skip("Requires elevated privileges on Windows"); return; }',
          '    throw err;',
          '  }',
          '});',
        ].join("\n"),
      },
    ]);
    expect(cleanNewTest.tamperingSignals).toEqual([]);
    expect(cleanNewTest.requiresHumanReview).toBe(false);

    // Static test.skip in a new file STILL triggers skip_added!
    const staticSkippedNew = analyzeTestIntegrity([
      {
        path: "test/security.test.js",
        originalContent: "",
        proposedContent: 'test.skip("skipped test", () => { assert.equal(1, 1); assert.equal(2, 2); });',
      },
    ]);
    expect(staticSkippedNew.tamperingSignals).toContain("skip_added");
  });
});
