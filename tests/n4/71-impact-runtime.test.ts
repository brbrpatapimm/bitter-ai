import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runProjectVerification } from "@/lib/project-intel";
import {
  selectImpactVerificationPlan,
  verifyImpactPlanFreshness,
} from "@/lib/testing/impact-verification";

const tmpDirs: string[] = [];

function createTwoPackageRepo(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(root);
  const write = (rel: string, content: string) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  };

  write(
    "package.json",
    JSON.stringify({
      name: "n71-fixture",
      type: "module",
      scripts: { test: "node --test" },
    })
  );
  // Shared API package
  write(
    "packages/shared/api.mjs",
    "export function formatTag(name) {\n  return `v:${name.trim()}`;\n}\n"
  );
  // CLI consumer importing shared API
  write(
    "packages/cli/cli.mjs",
    'import { formatTag } from "../shared/api.mjs";\nexport function runCli(x) { return formatTag(x).toUpperCase(); }\n'
  );
  // UI consumer importing shared API
  write(
    "packages/ui/badge.mjs",
    'import { formatTag } from "../shared/api.mjs";\nexport function renderBadge(x) { return `[${formatTag(x)}]`; }\n'
  );
  // Unrelated package (control)
  write(
    "packages/unrelated/math.mjs",
    "export function add(a, b) { return a + b; }\n"
  );

  // Tests
  write(
    "tests/shared.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { formatTag } from "../packages/shared/api.mjs";',
      'test("shared formatTag returns non-empty string", () => { assert.ok(formatTag("ok").length > 0); });',
    ].join("\n") + "\n"
  );
  write(
    "tests/cli.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { runCli } from "../packages/cli/cli.mjs";',
      'test("cli expects V: prefix", () => { assert.equal(runCli("beta"), "V:BETA"); });',
    ].join("\n") + "\n"
  );
  write(
    "tests/ui.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { renderBadge } from "../packages/ui/badge.mjs";',
      'test("ui expects [v:...] badge", () => { assert.equal(renderBadge("beta"), "[v:beta]"); });',
    ].join("\n") + "\n"
  );
  write(
    "tests/unrelated.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { add } from "../packages/unrelated/math.mjs";',
      'test("unrelated math", () => { assert.equal(add(1, 2), 3); });',
    ].join("\n") + "\n"
  );

  return root;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Card 71 · Impact-driven test selection & freshness across runtime entry points (N71A–N71C / Q01, Q02)", () => {
  it("N71A: shared API regression selects CLI + UI transitive tests, catches transitive breakage missed by local test, and skips unrelated control test", async () => {
    const root = createTwoPackageRepo("bitter-n71a-");

    // Seed a subtle breaking change in shared API that still passes shared.test.mjs (non-empty)
    // but breaks BOTH cli.test.mjs and ui.test.mjs!
    fs.writeFileSync(
      path.join(root, "packages/shared/api.mjs"),
      "export function formatTag(name) {\n  return `tag:${name.trim()}`;\n}\n",
      "utf8"
    );

    const verFail = await runProjectVerification(root, "auto", {
      touchedPaths: ["packages/shared/api.mjs"],
    });
    expect(verFail.impactSelection).toBeDefined();
    expect(verFail.impactSelection!.selectedTests).toContain("tests/cli.test.mjs");
    expect(verFail.impactSelection!.selectedTests).toContain("tests/ui.test.mjs");
    expect(verFail.impactSelection!.selectedTests).not.toContain("tests/unrelated.test.mjs");
    expect(verFail.impactSelection!.skippedTests).toContain("tests/unrelated.test.mjs");
    expect(verFail.command).toContain("tests/cli.test.mjs");
    expect(verFail.command).toContain("tests/ui.test.mjs");
    expect(verFail.status).toBe("failed");
    expect(verFail.exitCode).not.toBe(0);

    // Control: editing ONLY unrelated math.mjs selects ONLY unrelated.test.mjs (not CLI/UI)
    const controlSel = selectImpactVerificationPlan({
      cwd: root,
      changedFiles: ["packages/unrelated/math.mjs"],
    });
    expect(controlSel.expanded).toBe(false);
    expect(controlSel.selectedTests).toContain("tests/unrelated.test.mjs");
    expect(controlSel.selectedTests).not.toContain("tests/cli.test.mjs");
    expect(controlSel.selectedTests).not.toContain("tests/ui.test.mjs");

    // Fix shared API -> impact-selected verification passes cleanly
    fs.writeFileSync(
      path.join(root, "packages/shared/api.mjs"),
      "export function formatTag(name) {\n  return `v:${name.trim()}`;\n}\n",
      "utf8"
    );
    const verPass = await runProjectVerification(root, "auto", {
      touchedPaths: ["packages/shared/api.mjs"],
    });
    expect(verPass.status).toBe("passed");
    expect(verPass.exitCode).toBe(0);
    expect(verPass.impactSelection?.planId).toMatch(/^imp_[0-9a-f]{14}$/);
  });

  it("N71B: dynamic import expands verification across all tests; zero matching tests produces missingEvidence and never reports passed", async () => {
    const root = createTwoPackageRepo("bitter-n71b-");

    // 1. Dynamic import inside unrelated module forces expanded verification including CLI & UI tests
    fs.writeFileSync(
      path.join(root, "packages/unrelated/math.mjs"),
      "export async function loadPlugin(name) { return import(name); }\n",
      "utf8"
    );
    const expandedSel = selectImpactVerificationPlan({
      cwd: root,
      changedFiles: ["packages/unrelated/math.mjs"],
    });
    expect(expandedSel.expanded).toBe(true);
    expect(expandedSel.plan.dynamicImportsDetected.length).toBeGreaterThan(0);
    expect(expandedSel.selectedTests).toContain("tests/cli.test.mjs");
    expect(expandedSel.selectedTests).toContain("tests/ui.test.mjs");
    expect(expandedSel.selectedTests).toContain("tests/unrelated.test.mjs");

    // 2. Repo with zero matching tests MUST yield missingEvidence=true and never pass when required
    const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n71b-empty-"));
    tmpDirs.push(emptyRepo);
    fs.writeFileSync(path.join(emptyRepo, "package.json"), JSON.stringify({ name: "empty", scripts: { test: "node --test" } }), "utf8");
    fs.mkdirSync(path.join(emptyRepo, "src"), { recursive: true });
    fs.writeFileSync(path.join(emptyRepo, "src/orphan.mjs"), "export const x = 1;\n", "utf8");

    const verEmpty = await runProjectVerification(emptyRepo, "auto", {
      touchedPaths: ["src/orphan.mjs"],
      requireImpactTests: true,
    });
    expect(verEmpty.impactSelection?.missingEvidence).toBe(true);
    expect(verEmpty.status).not.toBe("passed");
    expect(verEmpty.ok).toBe(false);
    expect(verEmpty.zeroTestsDetected).toBe(true);
  });

  it("N71C: new file appearing between planning and verification invalidates old plan and refreshes to include the new file + its test", () => {
    const root = createTwoPackageRepo("bitter-n71c-");
    const planBefore = selectImpactVerificationPlan({
      cwd: root,
      changedFiles: ["packages/shared/api.mjs"],
    });
    expect(
      verifyImpactPlanFreshness({
        previous: planBefore,
        cwd: root,
        currentChangedFiles: ["packages/shared/api.mjs"],
      }).stale
    ).toBe(false);

    // New file and corresponding test appear between planning and verification
    fs.mkdirSync(path.join(root, "packages/billing"), { recursive: true });
    fs.writeFileSync(path.join(root, "packages/billing/invoice.mjs"), "export const total = () => 10;\n", "utf8");
    fs.writeFileSync(
      path.join(root, "tests/invoice.test.mjs"),
      'import test from "node:test";\nimport { total } from "../packages/billing/invoice.mjs";\ntest("inv", () => { if (total() !== 10) throw new Error("bad"); });\n',
      "utf8"
    );

    const freshness = verifyImpactPlanFreshness({
      previous: planBefore,
      cwd: root,
      currentChangedFiles: ["packages/shared/api.mjs", "packages/billing/invoice.mjs"],
    });
    expect(freshness.stale).toBe(true);
    expect(freshness.reason).toMatch(/invalidated/i);
    expect(freshness.refreshed).toBeDefined();
    expect(freshness.refreshed!.planId).not.toBe(planBefore.planId);
    expect(freshness.refreshed!.plan.changedFiles).toContain("packages/billing/invoice.mjs");
    expect(freshness.refreshed!.selectedTests).toContain("tests/invoice.test.mjs");
  });
});
