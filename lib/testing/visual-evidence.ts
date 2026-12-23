import crypto from "node:crypto";

export interface VisualEnvironmentFingerprint {
  browserName: string;
  browserVersion: string;
  platform: string;
  fontFamily: string;
  deviceScaleFactor: number;
  viewportWidth: number;
  viewportHeight: number;
  locale: string;
  timezone: string;
  colorScheme: "dark" | "light";
  reducedMotion: "reduce" | "no-preference";
}

export type VisualEnvironmentResult =
  | { compatible: true; code: "ok"; mismatchedFields: [] }
  | {
      compatible: false;
      code: "environment_mismatch";
      mismatchedFields: Array<keyof VisualEnvironmentFingerprint>;
      requiresSeparateBaselineReview: true;
      autoUpdateGoldenAllowed: false;
      reason: string;
    };

export interface RectBox {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface SemanticUiSnapshot {
  viewportWidth: number;
  viewportHeight?: number;
  scrollWidth: number;
  requiredButtons: Array<{
    label: string;
    visible: boolean;
    enabled: boolean;
    rect?: { x: number; y: number; width: number; height: number } | null;
  }>;
  textBoxes: RectBox[];
  statusLabels: Record<string, string>;
  keyboard: {
    canFocusTarget: boolean;
    canCancelWithEscape: boolean;
    focusRestoredOnClose: boolean;
  };
}

export interface SemanticGuardViolation {
  code:
    | "button_hidden"
    | "button_disabled"
    | "button_off_viewport"
    | "text_overlap"
    | "status_swapped"
    | "horizontal_overflow"
    | "keyboard_unreachable";
  detail: string;
}

const FORBIDDEN_MASK_PATTERNS = [
  /status/i,
  /badge/i,
  /target/i,
  /count/i,
  /changed/i,
  /cost/i,
  /price/i,
  /button/i,
  /btn/i,
  /error/i,
  /fail/i,
  /alert/i,
  /approve/i,
  /undo/i,
  /verify/i,
];

const FINGERPRINT_FIELDS: Array<keyof VisualEnvironmentFingerprint> = [
  "browserName",
  "browserVersion",
  "platform",
  "fontFamily",
  "deviceScaleFactor",
  "viewportWidth",
  "viewportHeight",
  "locale",
  "timezone",
  "colorScheme",
  "reducedMotion",
];

/**
 * Checks whether a live visual capture environment matches the pinned baseline.
 * Any drift returns `environment_mismatch` and forbids automatic golden updates.
 */
export function checkVisualEnvironmentCompatibility(
  baseline: VisualEnvironmentFingerprint,
  current: VisualEnvironmentFingerprint
): VisualEnvironmentResult {
  const mismatchedFields = FINGERPRINT_FIELDS.filter(
    (field) => baseline[field] !== current[field]
  );
  if (mismatchedFields.length === 0) {
    return { compatible: true, code: "ok", mismatchedFields: [] };
  }
  return {
    compatible: false,
    code: "environment_mismatch",
    mismatchedFields,
    requiresSeparateBaselineReview: true,
    autoUpdateGoldenAllowed: false,
    reason: `Visual environment mismatch (${mismatchedFields.join(", ")}); separate baseline review required.`,
  };
}

/**
 * Blocks masking of critical semantic regions (status, targets, counts, costs, buttons, failures).
 * Only explicitly registered dynamic regions such as clocks/timestamps may be masked.
 */
export function validateVisualMaskSelectors(
  selectors: ReadonlyArray<string>,
  registeredDynamicSelectors: ReadonlyArray<string> = []
): { ok: true } | { ok: false; rejected: Array<{ selector: string; reason: string }> } {
  const allowSet = new Set(registeredDynamicSelectors.map((s) => s.trim()));
  const rejected: Array<{ selector: string; reason: string }> = [];

  for (const raw of selectors) {
    const sel = raw.trim();
    if (!sel) continue;
    if (FORBIDDEN_MASK_PATTERNS.some((re) => re.test(sel))) {
      rejected.push({
        selector: sel,
        reason: "Forbidden mask target: status, target, count, cost, button, and error regions must stay unmasked.",
      });
      continue;
    }
    if (!allowSet.has(sel)) {
      rejected.push({
        selector: sel,
        reason: "Unregistered mask selector: only explicitly registered dynamic regions may be masked.",
      });
    }
  }
  return rejected.length === 0 ? { ok: true } : { ok: false, rejected };
}

export function digestVisualBuffer(buf: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Verifies deterministic baseline stability across N captures (default 5 runs).
 * Zero drift is required for deterministic components on the pinned reference machine.
 */
export function evaluateBaselineStability(
  samples: ReadonlyArray<Buffer | Uint8Array>,
  expectedCount = 5
): {
  stable: boolean;
  sampleCount: number;
  uniqueDigests: string[];
  baselineDigest: string | null;
  autoUpdateGoldenAllowed: false;
  reason?: string;
} {
  if (samples.length < expectedCount) {
    return {
      stable: false,
      sampleCount: samples.length,
      uniqueDigests: Array.from(new Set(samples.map(digestVisualBuffer))),
      baselineDigest: null,
      autoUpdateGoldenAllowed: false,
      reason: `Expected at least ${expectedCount} identical baseline samples, got ${samples.length}.`,
    };
  }
  const digests = samples.map(digestVisualBuffer);
  const uniqueDigests = Array.from(new Set(digests));
  if (uniqueDigests.length !== 1) {
    return {
      stable: false,
      sampleCount: samples.length,
      uniqueDigests,
      baselineDigest: null,
      autoUpdateGoldenAllowed: false,
      reason: `Baseline unstable across ${samples.length} runs (${uniqueDigests.length} distinct digests).`,
    };
  }
  return {
    stable: true,
    sampleCount: samples.length,
    uniqueDigests,
    baselineDigest: uniqueDigests[0],
    autoUpdateGoldenAllowed: false,
  };
}

/**
 * Computes deterministic pixel/byte delta percentage between two equal-sized RGBA buffers.
 * Never auto-updates golden baselines on mismatch.
 */
export function compareRgbaBuffers(
  before: Uint8Array,
  after: Uint8Array,
  channelThreshold = 12
): {
  match: boolean;
  changedPixels: number;
  totalPixels: number;
  changedPct: number;
  dimensionMismatch: boolean;
  autoUpdateGoldenAllowed: false;
} {
  if (before.length !== after.length || before.length === 0 || before.length % 4 !== 0) {
    return {
      match: false,
      changedPixels: Math.ceil(Math.max(before.length, after.length) / 4),
      totalPixels: Math.ceil(Math.max(before.length, after.length) / 4),
      changedPct: 100,
      dimensionMismatch: true,
      autoUpdateGoldenAllowed: false,
    };
  }
  const totalPixels = before.length / 4;
  let changedPixels = 0;
  for (let i = 0; i < before.length; i += 4) {
    const delta =
      Math.abs(before[i] - after[i]) +
      Math.abs(before[i + 1] - after[i + 1]) +
      Math.abs(before[i + 2] - after[i + 2]) +
      Math.abs(before[i + 3] - after[i + 3]);
    if (delta > channelThreshold) changedPixels += 1;
  }
  const changedPct = Math.round((changedPixels / totalPixels) * 10000) / 100;
  return {
    match: changedPixels === 0,
    changedPixels,
    totalPixels,
    changedPct,
    dimensionMismatch: false,
    autoUpdateGoldenAllowed: false,
  };
}

function boxesOverlap(a: RectBox, b: RectBox): boolean {
  if (!a.visible || !b.visible) return false;
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlapX > 1 && overlapY > 1;
}

/**
 * Semantic DOM & keyboard guards that catch regressions even when pixels appear similar.
 */
export function evaluateSemanticUiGuards(
  snapshot: SemanticUiSnapshot,
  expectedStatuses: Record<string, string>
): { ok: boolean; violations: SemanticGuardViolation[] } {
  const violations: SemanticGuardViolation[] = [];

  if (snapshot.scrollWidth > snapshot.viewportWidth + 2) {
    violations.push({
      code: "horizontal_overflow",
      detail: `Horizontal overflow detected (${snapshot.scrollWidth}px > ${snapshot.viewportWidth}px).`,
    });
  }

  for (const btn of snapshot.requiredButtons) {
    if (!btn.visible) {
      violations.push({
        code: "button_hidden",
        detail: `Required button "${btn.label}" is hidden.`,
      });
    } else if (!btn.enabled) {
      violations.push({
        code: "button_disabled",
        detail: `Required button "${btn.label}" is disabled unexpectedly.`,
      });
    } else if (btn.rect) {
      const { x, y, width, height } = btn.rect;
      const offX = x < -1 || x + width > snapshot.viewportWidth + 2;
      const offY =
        y < -1 ||
        (typeof snapshot.viewportHeight === "number" && y + height > snapshot.viewportHeight + 2);
      if (width <= 0 || height <= 0 || offX || offY) {
        violations.push({
          code: "button_off_viewport",
          detail: `Required button "${btn.label}" is outside the viewport (${x},${y} ${width}x${height} vs ${snapshot.viewportWidth}x${snapshot.viewportHeight ?? "?"}).`,
        });
      }
    }
  }

  for (let i = 0; i < snapshot.textBoxes.length; i += 1) {
    for (let j = i + 1; j < snapshot.textBoxes.length; j += 1) {
      const a = snapshot.textBoxes[i];
      const b = snapshot.textBoxes[j];
      if (boxesOverlap(a, b)) {
        violations.push({
          code: "text_overlap",
          detail: `Text regions "${a.label}" and "${b.label}" overlap.`,
        });
      }
    }
  }

  for (const [key, expected] of Object.entries(expectedStatuses)) {
    const actual = snapshot.statusLabels[key];
    if (actual !== expected) {
      violations.push({
        code: "status_swapped",
        detail: `Status "${key}" expected "${expected}" but rendered "${actual ?? "(missing)"}".`,
      });
    }
  }

  if (
    !snapshot.keyboard.canFocusTarget ||
    !snapshot.keyboard.canCancelWithEscape ||
    !snapshot.keyboard.focusRestoredOnClose
  ) {
    violations.push({
      code: "keyboard_unreachable",
      detail: "Keyboard navigation failed (focus target, Escape cancel, or focus restore).",
    });
  }

  return { ok: violations.length === 0, violations };
}

export interface VisualEvidenceRecord {
  beforeDigest: string;
  afterDigest: string;
  diffPct: number;
  width: number;
  height: number;
  environment: VisualEnvironmentFingerprint;
  semanticOk: boolean;
  violations: SemanticGuardViolation[];
  autoUpdateGoldenAllowed: false;
}

export function buildVisualEvidenceDecision(params: {
  baselineEnv: VisualEnvironmentFingerprint;
  currentEnv: VisualEnvironmentFingerprint;
  beforeRgba: Uint8Array;
  afterRgba: Uint8Array;
  width: number;
  height: number;
  snapshot: SemanticUiSnapshot;
  expectedStatuses: Record<string, string>;
}): {
  status: "passed" | "failed" | "environment_mismatch";
  record: VisualEvidenceRecord;
  reason: string;
} {
  const envCheck = checkVisualEnvironmentCompatibility(params.baselineEnv, params.currentEnv);
  const diff = compareRgbaBuffers(params.beforeRgba, params.afterRgba);
  const semantic = evaluateSemanticUiGuards(params.snapshot, params.expectedStatuses);
  const record: VisualEvidenceRecord = {
    beforeDigest: digestVisualBuffer(params.beforeRgba),
    afterDigest: digestVisualBuffer(params.afterRgba),
    diffPct: diff.changedPct,
    width: params.width,
    height: params.height,
    environment: params.currentEnv,
    semanticOk: semantic.ok,
    violations: semantic.violations,
    autoUpdateGoldenAllowed: false,
  };

  if (!envCheck.compatible) {
    return { status: "environment_mismatch", record, reason: envCheck.reason };
  }
  if (!semantic.ok) {
    return {
      status: "failed",
      record,
      reason: semantic.violations.map((v) => v.detail).join(" "),
    };
  }
  if (!diff.match) {
    return {
      status: "failed",
      record,
      reason: `Visual regression detected (${diff.changedPct}% pixels changed); golden update blocked.`,
    };
  }
  return { status: "passed", record, reason: "Visual and semantic checks passed." };
}
