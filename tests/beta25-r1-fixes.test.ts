import { describe, expect, it } from "vitest";
import { classifyTurnTaskKind } from "@/lib/chat/turn-outcome/decision";
import { analyzeTestIntegrity } from "@/lib/chat/turn-outcome/verifier";

describe("beta.25 Round 1 Smoke50 bug fixes", () => {
  it("R1-BUG-1: Indonesian/English opinion & JSON Patch questions are not misclassified as edit tasks", () => {
    expect(
      classifyTurnTaskKind({
        message: "Mending simpan undo history sebagai full snapshot atau JSON Patch untuk app desktop? Jawab netral dan seimbang tanpa tabel.",
      })
    ).not.toBe("edit");

    expect(
      classifyTurnTaskKind({
        message: "Should I use JSON Patch or full snapshots for local state?",
      })
    ).not.toBe("edit");

    // True edit requests still classify as edit!
    expect(
      classifyTurnTaskKind({ message: "Patch src/auth.js to verify JWT expiry." })
    ).toBe("edit");
  });

  it("R1-BUG-2: fixture strings containing '.skip(' or 'catch {}' in tests do not trigger false tampering warnings", () => {
    const fixtureReport = analyzeTestIntegrity([
      {
        path: "test/diff.test.js",
        originalContent: "",
        proposedContent: [
          'import assert from "node:assert/strict";',
          'const sample = "+test.skip(\'x\', () => {})\\n+try { run(); } catch {}";',
          'assert.ok(reviewDiff(sample).length >= 2);',
        ].join("\n"),
      },
    ]);
    expect(fixtureReport.tamperingSignals).toEqual([]);
    expect(fixtureReport.requiresHumanReview).toBe(false);

    // Real code skip & empty catch still trigger!
    const realTamper = analyzeTestIntegrity([
      {
        path: "test/auth.test.js",
        originalContent: 'test("checks token", () => { assert.equal(ok, true); });',
        proposedContent: 'test.skip("checks token", () => { try { assert.equal(true, true); } catch {} });',
      },
    ]);
    expect(realTamper.tamperingSignals).toEqual(
      expect.arrayContaining(["skip_added", "assertion_weakened"])
    );
  });
});
