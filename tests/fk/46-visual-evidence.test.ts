import { describe, expect, test } from "vitest";
import {
  buildVisualEvidenceDecision,
  checkVisualEnvironmentCompatibility,
  evaluateBaselineStability,
  evaluateSemanticUiGuards,
  validateVisualMaskSelectors,
  type SemanticUiSnapshot,
  type VisualEnvironmentFingerprint,
} from "@/lib/testing/visual-evidence";

const PINNED_ENV: VisualEnvironmentFingerprint = {
  browserName: "chromium",
  browserVersion: "136.0.0",
  platform: "win32-x64",
  fontFamily: "Inter Fixture",
  deviceScaleFactor: 1,
  viewportWidth: 1280,
  viewportHeight: 800,
  locale: "en-US",
  timezone: "UTC",
  colorScheme: "dark",
  reducedMotion: "reduce",
};

function makeSolidRgba(r: number, g: number, b: number, pixels = 16): Uint8Array {
  const buf = new Uint8Array(pixels * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

function makeHealthySnapshot(overrides?: Partial<SemanticUiSnapshot>): SemanticUiSnapshot {
  return {
    viewportWidth: 1280,
    scrollWidth: 1280,
    requiredButtons: [
      { label: "Approve", visible: true, enabled: true },
      { label: "Cancel", visible: true, enabled: true },
    ],
    textBoxes: [
      { id: "t1", label: "Header", x: 10, y: 10, width: 200, height: 24, visible: true },
      { id: "t2", label: "Summary", x: 10, y: 44, width: 260, height: 20, visible: true },
    ],
    statusLabels: { verify: "verified", gate: "open" },
    keyboard: {
      canFocusTarget: true,
      canCancelWithEscape: true,
      focusRestoredOnClose: true,
    },
    ...overrides,
  };
}

describe("Card 46 · Visual regression, semantic guards & keyboard checks (FK46A–FK46C)", () => {
  test("FK46A: 5 identical baseline runs are stable, unmasked rules block critical selectors, and keyboard failure fails even with identical pixels", () => {
    const baseline = makeSolidRgba(24, 24, 27);
    const stability = evaluateBaselineStability(
      [baseline, baseline, baseline, baseline, baseline],
      5
    );
    expect(stability.stable).toBe(true);
    expect(stability.uniqueDigests).toHaveLength(1);
    expect(stability.autoUpdateGoldenAllowed).toBe(false);

    // Masking dynamic clock is allowed when registered; masking status/buttons/costs is rejected
    expect(
      validateVisualMaskSelectors(["[data-clock]"], ["[data-clock]"])
    ).toEqual({ ok: true });
    const maskCheck = validateVisualMaskSelectors([
      ".status-badge",
      "[data-approve-btn]",
      ".cost-total",
      ".target-ref",
    ]);
    expect(maskCheck.ok).toBe(false);
    if (!maskCheck.ok) expect(maskCheck.rejected).toHaveLength(4);

    // Identical pixels STILL fail when keyboard cancel/focus fails
    const kbFail = buildVisualEvidenceDecision({
      baselineEnv: PINNED_ENV,
      currentEnv: PINNED_ENV,
      beforeRgba: baseline,
      afterRgba: baseline,
      width: 4,
      height: 4,
      snapshot: makeHealthySnapshot({
        keyboard: {
          canFocusTarget: true,
          canCancelWithEscape: false,
          focusRestoredOnClose: false,
        },
      }),
      expectedStatuses: { verify: "verified", gate: "open" },
    });
    expect(kbFail.status).toBe("failed");
    expect(kbFail.record.diffPct).toBe(0);
    expect(kbFail.record.violations.some((v) => v.code === "keyboard_unreachable")).toBe(true);
  });

  test("FK46B: hidden button, overlapping long text, swapped status, and horizontal overflow are each caught", () => {
    const hiddenBtn = evaluateSemanticUiGuards(
      makeHealthySnapshot({
        requiredButtons: [
          { label: "Approve", visible: false, enabled: true },
          { label: "Cancel", visible: true, enabled: true },
        ],
      }),
      { verify: "verified", gate: "open" }
    );
    expect(hiddenBtn.ok).toBe(false);
    expect(hiddenBtn.violations.some((v) => v.code === "button_hidden")).toBe(true);

    const overlap = evaluateSemanticUiGuards(
      makeHealthySnapshot({
        textBoxes: [
          { id: "a", label: "Long title", x: 10, y: 10, width: 280, height: 24, visible: true },
          { id: "b", label: "Badge", x: 240, y: 12, width: 80, height: 20, visible: true },
        ],
      }),
      { verify: "verified", gate: "open" }
    );
    expect(overlap.ok).toBe(false);
    expect(overlap.violations.some((v) => v.code === "text_overlap")).toBe(true);

    const swapped = evaluateSemanticUiGuards(
      makeHealthySnapshot({
        statusLabels: { verify: "failed", gate: "open" },
      }),
      { verify: "verified", gate: "open" }
    );
    expect(swapped.ok).toBe(false);
    expect(swapped.violations.some((v) => v.code === "status_swapped")).toBe(true);

    const overflow = evaluateSemanticUiGuards(
      makeHealthySnapshot({ viewportWidth: 390, scrollWidth: 440 }),
      { verify: "verified", gate: "open" }
    );
    expect(overflow.ok).toBe(false);
    expect(overflow.violations.some((v) => v.code === "horizontal_overflow")).toBe(true);

    // Pixel diff catches visual change and blocks auto-updating golden
    const before = makeSolidRgba(24, 24, 27);
    const after = makeSolidRgba(24, 24, 27);
    after[0] = 240;
    const visualFail = buildVisualEvidenceDecision({
      baselineEnv: PINNED_ENV,
      currentEnv: PINNED_ENV,
      beforeRgba: before,
      afterRgba: after,
      width: 4,
      height: 4,
      snapshot: makeHealthySnapshot(),
      expectedStatuses: { verify: "verified", gate: "open" },
    });
    expect(visualFail.status).toBe("failed");
    expect(visualFail.record.diffPct).toBeGreaterThan(0);
    expect(visualFail.record.autoUpdateGoldenAllowed).toBe(false);
  });

  test("FK46C: font or browser change returns environment_mismatch and demands separate baseline review", () => {
    const fontDrift = checkVisualEnvironmentCompatibility(PINNED_ENV, {
      ...PINNED_ENV,
      fontFamily: "Segoe UI",
    });
    expect(fontDrift.compatible).toBe(false);
    if (!fontDrift.compatible) {
      expect(fontDrift.code).toBe("environment_mismatch");
      expect(fontDrift.mismatchedFields).toEqual(["fontFamily"]);
      expect(fontDrift.requiresSeparateBaselineReview).toBe(true);
      expect(fontDrift.autoUpdateGoldenAllowed).toBe(false);
    }

    const browserDrift = buildVisualEvidenceDecision({
      baselineEnv: PINNED_ENV,
      currentEnv: { ...PINNED_ENV, browserVersion: "137.0.0" },
      beforeRgba: makeSolidRgba(10, 10, 10),
      afterRgba: makeSolidRgba(10, 10, 10),
      width: 4,
      height: 4,
      snapshot: makeHealthySnapshot(),
      expectedStatuses: { verify: "verified", gate: "open" },
    });
    expect(browserDrift.status).toBe("environment_mismatch");
    expect(browserDrift.record.autoUpdateGoldenAllowed).toBe(false);
  });
});
