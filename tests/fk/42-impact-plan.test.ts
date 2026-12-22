import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildImpactPlan, checkImpactPlanFreshness } from "@/lib/code-intel/impact-plan";

const roots: string[] = [];

function mkRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk42-"));
  roots.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0, roots.length)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 42 — Impact analysis, dynamic-import expansion & staleness invalidation (FK42A–FK42C)", () => {
  it("FK42A: return-type change in parser flags both CLI and UI callers and selects tests covering both", () => {
    const cwd = mkRepo({
      "packages/core/parser.ts": "export function parseVersion(s: string): number { return Number(s); }\n",
      "packages/cli/main.ts": 'import { parseVersion } from "../core/parser";\nexport const cli = (s: string) => parseVersion(s);\n',
      "apps/ui/badge.ts": 'import { parseVersion } from "../../packages/core/parser";\nexport const badge = (s: string) => String(parseVersion(s));\n',
      "src/unrelated.ts": "export const other = 1;\n",
      "tests/cli.test.ts": 'import { cli } from "../packages/cli/main";\nexport const t = cli("1");\n',
      "tests/ui.test.ts": 'import { badge } from "../apps/ui/badge";\nexport const t = badge("1");\n',
      "tests/unrelated.test.ts": 'import { other } from "../src/unrelated";\nexport const t = other;\n',
    });

    const plan = buildImpactPlan({
      cwd,
      changedFiles: ["packages/core/parser.ts"],
      publicContractChanged: false,
      requiredCiGates: ["lint", "typecheck", "unit_tests"],
    });
    expect(plan.provenImpacted).toEqual(
      expect.arrayContaining(["packages/core/parser.ts", "packages/cli/main.ts", "apps/ui/badge.ts"])
    );
    expect(plan.selectedTests).toEqual(
      expect.arrayContaining(["tests/cli.test.ts", "tests/ui.test.ts"])
    );
    expect(plan.selectedTests).not.toContain("tests/unrelated.test.ts");
    expect(plan.requiredCiGatesPreserved).toEqual(["lint", "typecheck", "unit_tests"]);
  });

  it("FK42B: unknown dynamic import expands verification scope and records uncertainty risk", () => {
    const cwd = mkRepo({
      "src/loader.ts": "export async function loadPlugin(name: string) { return import(name); }\n",
      "tests/loader.test.ts": "export const ok = true;\n",
      "tests/other.test.ts": "export const ok = true;\n",
    });

    const plan = buildImpactPlan({ cwd, changedFiles: ["src/loader.ts"] });
    expect(plan.expandVerification).toBe(true);
    expect(plan.dynamicImportsDetected).toHaveLength(1);
    expect(plan.unmappedRisks).toContain("dynamic_import:src/loader.ts");
    expect(plan.selectedTests).toEqual(
      expect.arrayContaining(["tests/loader.test.ts", "tests/other.test.ts"])
    );
  });

  it("FK42C: dependency edit during work marks previous impact test plan stale and recomputes", () => {
    const cwd = mkRepo({
      "src/parser.ts": "export const parse = (s: string) => s.trim();\n",
      "src/client.ts": 'import { parse } from "./parser";\nexport const c = parse("1");\n',
      "tests/client.test.ts": 'import { c } from "../src/client";\nexport const t = c;\n',
    });

    const initial = buildImpactPlan({ cwd, changedFiles: ["src/parser.ts"] });
    expect(checkImpactPlanFreshness(initial, cwd, ["src/parser.ts"]).stale).toBe(false);

    // New consumer added mid-edit invalidates the cached test plan
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, "src", "api.ts"),
      'import { parse } from "./parser";\nexport const api = parse("2");\n',
      "utf8"
    );
    const freshness = checkImpactPlanFreshness(initial, cwd, ["src/parser.ts"]);
    expect(freshness.stale).toBe(true);
    expect(freshness.refreshed?.provenImpacted).toContain("src/api.ts");
  });
});
