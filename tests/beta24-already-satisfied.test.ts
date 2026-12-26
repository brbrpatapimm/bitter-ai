import { describe, expect, it } from "vitest";
import { isEditAlreadySatisfied } from "@/lib/chat/turn-outcome/persist-helper";
import { evaluateCanonicalTurnOutcome, mapOutcomeToLegacyTrace } from "@/lib/chat/turn-outcome/decision";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";

const passedVerif: VerificationEvidence = {
  status: "passed",
  command: "npm test",
  exitCode: 0,
  ranAt: "2026-12-26T00:00:00.000Z",
  kind: "test",
  reason: null,
  currentFingerprint: "fp1",
  stale: false,
  modifiedDuringRun: false,
};

describe("beta.24 ALREADY_SATISFIED_RE & conditional verified test-fix checks", () => {
  it("recognizes green test runs where no fixes were needed (T08/T18/T49)", () => {
    for (const reply of [
      "`npm test` passed cleanly with exit code `0` — no failing tests or fixes were needed.",
      "`npm test` passed cleanly with zero failures (no fixes needed).",
      "`npm test` passed cleanly with no fixes needed.",
      "Semua tes sudah lulus tanpa error.",
    ]) {
      expect(isEditAlreadySatisfied("edit", 0, 0, 0, reply)).toBe(true);
    }

    const out = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 0,
      alreadySatisfied: isEditAlreadySatisfied(
        "edit",
        0,
        0,
        0,
        "`npm test` passed (13/13).",
        { message: "Run npm test and fix any failing test until green.", verification: passedVerif }
      ),
      verification: passedVerif,
    });
    expect(out.status).toBe("no_changes");
    expect(out.noChangesReason).toBe("already_satisfied");
    expect(out.normal).toBe(true);
    expect(mapOutcomeToLegacyTrace(out.status, out.noChangesReason)).toBe("success");
  });

  it("keeps strict error classification when tests did not pass or edits failed", () => {
    expect(
      isEditAlreadySatisfied("edit", 0, 1, 0, "no fixes needed", {
        message: "Run npm test and fix any failing test.",
        verification: passedVerif,
      })
    ).toBe(false);

    expect(
      isEditAlreadySatisfied("edit", 0, 0, 0, "Could not create the file.", {
        message: "Create a brand new module.",
        verification: passedVerif,
      })
    ).toBe(false);

    expect(
      isEditAlreadySatisfied("edit", 0, 0, 0, "Ran checks.", {
        message: "Run npm test and fix any failing test.",
        verification: { ...passedVerif, status: "failed", exitCode: 1 },
      })
    ).toBe(false);

    expect(
      isEditAlreadySatisfied("edit", 0, 0, 0, "Ran checks.", {
        message: "Run npm test and fix any failing test.",
        verification: { ...passedVerif, stale: true },
      })
    ).toBe(false);
  });
});
