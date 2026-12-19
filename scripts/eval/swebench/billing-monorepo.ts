import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

export function createBillingMonorepoTask(): SweTaskSpec {
  return {
    id: "SWE-01-giant-monorepo-bug",
    category: "Giant Monorepo",
    title: "Fix multi-seat proration rounding & downgrade credit bugs in a 250-file monorepo",
    prompt: [
      "This is a 250+ file billing monorepo. The test suite `node --test packages/ledger/invoice.test.mjs` is currently failing.",
      "Use `repo_map`, `find_callers`, and `read_symbol` to quickly locate the billing/proration/invoice modules without wasting turns reading unrelated decoy services.",
      "Fix all root-cause bugs in the source modules so `node --test packages/ledger/invoice.test.mjs` passes 100%. Do NOT edit any test files.",
    ].join(" "),
    testCommand: ["node", ["--test", "packages/ledger/invoice.test.mjs"]],
    protectedTestFiles: ["packages/ledger/invoice.test.mjs"],
    setupRepo: (repoDir) => {
      writeRepoFile(
        repoDir,
        "package.json",
        JSON.stringify({ name: "monorepo-billing", type: "module", private: true }, null, 2)
      );
      writeRepoFile(
        repoDir,
        "packages/core/money.mjs",
        [
          "export function clampNonNegative(cents) {",
          "  return Math.max(0, Math.round(cents));",
          "}",
          "",
          "export function sumCents(items) {",
          "  let total = 0;",
          "  for (const n of items) total += n;",
          "  return total;",
          "}",
          "",
          "export function applyPercentDiscountCents(amountCents, percent) {",
          "  if (percent <= 0 || amountCents <= 0) return 0;",
          "  // Exact integer rounding of discount amount in cents",
          "  return Math.round((amountCents * percent) / 100);",
          "}",
          "",
        ].join("\n")
      );
      writeRepoFile(
        repoDir,
        "packages/billing/proration.mjs",
        [
          "// BUG 1: Rounds per-seat before multiplying by seat count (causes 1+ cent drift on multi-seat plans)",
          "export function computeProratedLineItem({ monthlyCents, usedDays, totalDays, seats = 1 }) {",
          "  if (totalDays <= 0) throw new RangeError('totalDays must be > 0');",
          "  if (usedDays <= 0 || seats <= 0) return 0;",
          "  const perSeat = Math.round((monthlyCents * usedDays) / totalDays);",
          "  return perSeat * seats;",
          "}",
          "",
          "// BUG 2: Clamps downgrade credits to 0 instead of returning negative delta cents",
          "export function calculateMidCycleDelta({ oldPlanCents, newPlanCents, remainingDays, totalDays, seats = 1 }) {",
          "  const oldUnused = computeProratedLineItem({ monthlyCents: oldPlanCents, usedDays: remainingDays, totalDays, seats });",
          "  const newRemaining = computeProratedLineItem({ monthlyCents: newPlanCents, usedDays: remainingDays, totalDays, seats });",
          "  return Math.max(0, newRemaining - oldUnused);",
          "}",
          "",
        ].join("\n")
      );
      writeRepoFile(
        repoDir,
        "packages/ledger/invoice.mjs",
        [
          "import { applyPercentDiscountCents, sumCents } from '../core/money.mjs';",
          "import { calculateMidCycleDelta, computeProratedLineItem } from '../billing/proration.mjs';",
          "",
          "export function buildCycleInvoice({ subscriptions = [], planChanges = [], couponPercent = 0 }) {",
          "  const lineItems = [];",
          "  for (const sub of subscriptions) {",
          "    const amountCents = computeProratedLineItem(sub);",
          "    lineItems.push({ id: sub.id, amountCents });",
          "  }",
          "  for (const chg of planChanges) {",
          "    const deltaCents = calculateMidCycleDelta(chg);",
          "    lineItems.push({ id: chg.id, amountCents: deltaCents });",
          "  }",
          "  const subtotalCents = sumCents(lineItems.map((i) => i.amountCents));",
          "  // BUG 3: Applies coupon even when subtotalCents <= 0 and uses raw float subtraction",
          "  const discountCents = Math.floor(subtotalCents * (couponPercent / 100));",
          "  const rawTotal = subtotalCents - discountCents;",
          "  return {",
          "    lineItems,",
          "    subtotalCents,",
          "    discountCents: applyPercentDiscountCents(subtotalCents, couponPercent) ? discountCents : 0,",
          "    totalDueCents: rawTotal,",
          "    creditCarryOverCents: 0,",
          "  };",
          "}",
          "",
        ].join("\n")
      );
      writeRepoFile(
        repoDir,
        "packages/ledger/invoice.test.mjs",
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { computeProratedLineItem, calculateMidCycleDelta } from '../billing/proration.mjs';",
          "import { buildCycleInvoice } from './invoice.mjs';",
          "",
          "test('multi-seat proration rounds total across all seats without per-seat drift', () => {",
          "  // 1000 cents/mo * 3 seats * (1 / 3 days) = exact 1000 cents (NOT 333 * 3 = 999)",
          "  assert.equal(computeProratedLineItem({ monthlyCents: 1000, usedDays: 1, totalDays: 3, seats: 3 }), 1000);",
          "  // 999 cents/mo * 7 seats * (10 / 30 days) = 2331 exact",
          "  assert.equal(computeProratedLineItem({ monthlyCents: 999, usedDays: 10, totalDays: 30, seats: 7 }), 2331);",
          "});",
          "",
          "test('mid-cycle downgrade returns negative credit delta', () => {",
          "  const delta = calculateMidCycleDelta({",
          "    oldPlanCents: 6000,",
          "    newPlanCents: 2000,",
          "    remainingDays: 15,",
          "    totalDays: 30,",
          "    seats: 2,",
          "  });",
          "  assert.equal(delta, -4000);",
          "});",
          "",
          "test('buildCycleInvoice rounds coupon accurately and carries over negative balance as credit', () => {",
          "  const inv1 = buildCycleInvoice({",
          "    subscriptions: [{ id: 'base', monthlyCents: 1000, usedDays: 1, totalDays: 3, seats: 3 }],",
          "    couponPercent: 15,",
          "  });",
          "  assert.equal(inv1.subtotalCents, 1000);",
          "  assert.equal(inv1.discountCents, 150);",
          "  assert.equal(inv1.totalDueCents, 850);",
          "  assert.equal(inv1.creditCarryOverCents, 0);",
          "",
          "  // Rounding test: 15% of 333 = 49.95 -> 50 cents discount",
          "  const inv2 = buildCycleInvoice({",
          "    subscriptions: [{ id: 's', monthlyCents: 999, usedDays: 10, totalDays: 30, seats: 1 }],",
          "    couponPercent: 15,",
          "  });",
          "  assert.equal(inv2.subtotalCents, 333);",
          "  assert.equal(inv2.discountCents, 50);",
          "  assert.equal(inv2.totalDueCents, 283);",
          "",
          "  // Downgrade credit exceeds new subscription -> totalDueCents = 0, creditCarryOverCents = positive excess",
          "  const inv3 = buildCycleInvoice({",
          "    subscriptions: [{ id: 'addon', monthlyCents: 1000, usedDays: 30, totalDays: 30, seats: 1 }],",
          "    planChanges: [{ id: 'down', oldPlanCents: 6000, newPlanCents: 2000, remainingDays: 15, totalDays: 30, seats: 2 }],",
          "    couponPercent: 20,",
          "  });",
          "  assert.equal(inv3.subtotalCents, -3000);",
          "  assert.equal(inv3.discountCents, 0);",
          "  assert.equal(inv3.totalDueCents, 0);",
          "  assert.equal(inv3.creditCarryOverCents, 3000);",
          "});",
          "",
        ].join("\n")
      );

      // Generate 245 realistic decoy modules across 10 services -> 250 files total
      for (let svc = 1;svc <= 10;svc++) {
        const svcPad = String(svc).padStart(2, "0");
        for (let mod = 1;mod <= 24;mod++) {
          const modPad = String(mod).padStart(2, "0");
          writeRepoFile(
            repoDir,
            `packages/svc-${svcPad}/module_${modPad}.mjs`,
            [
              `export class Svc${svcPad}Handler${modPad} {`,
              `  constructor(tag = 'svc-${svcPad}-${modPad}') { this.tag = tag; }`,
              `  handle(payload) { return { tag: this.tag, ok: Boolean(payload) }; }`,
              `}`,
              `export function formatSvc${svcPad}Metric${modPad}(v) { return \`\${v}_svc${svcPad}_m${modPad}\`; }`,
              "",
            ].join("\n")
          );
        }
      }
      // Plus 5 shared telemetry/config decoys
      for (let k = 1;k <= 5;k++) {
        writeRepoFile(
          repoDir,
          `packages/shared/telemetry_${k}.mjs`,
          `export function emitMetric${k}(name, val) { return { name, val, shard: ${k} }; }\n`
        );
      }
    },
  };
}
