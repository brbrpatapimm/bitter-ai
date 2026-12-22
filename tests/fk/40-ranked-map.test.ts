import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb, generateRepoMap, syncCodeGraph } from "@/lib/code-graph";

const roots: string[] = [];

function mkDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of roots.splice(0, roots.length)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 40 — Task-adaptive repo map, workspace isolation & rename cleanup (FK40A–FK40C)", () => {
  it("FK40A: ranks the right parser definition and its direct caller ahead of unrelated hubs on a 12-query fixture", () => {
    const ws = mkDir("bitter-fk40a-");
    const data = mkDir("bitter-fk40a-data-");
    writeFiles(ws, {
      "packages/core/parser.ts": "export function parseVersion(raw: string): number { return Number(raw.trim()); }\n",
      "packages/cli/consumer.ts": 'import { parseVersion } from "../core/parser";\nexport const runCli = (v: string) => parseVersion(v);\n',
      "packages/legacy/parser.ts": "export function parseVersion(raw: string): string { return raw; }\n",
      "src/shared/hub.ts": "export function log() {}\nexport function warn() {}\nexport function info() {}\n",
      "src/f1.ts": 'import { log } from "./shared/hub"; export const f1 = () => log();',
      "src/f2.ts": 'import { log } from "./shared/hub"; export const f2 = () => log();',
      "src/f3.ts": 'import { log } from "./shared/hub"; export const f3 = () => log();',
      "src/f4.ts": 'import { log } from "./shared/hub"; export const f4 = () => log();',
      "src/f5.ts": 'import { log } from "./shared/hub"; export const f5 = () => log();',
      "src/f6.ts": 'import { log } from "./shared/hub"; export const f6 = () => log();',
      "src/f7.ts": 'import { log } from "./shared/hub"; export const f7 = () => log();',
      "src/f8.ts": 'import { log } from "./shared/hub"; export const f8 = () => log();',
      "src/auth/login.ts": "export function authenticateUser(token: string) { return Boolean(token); }\n",
      "src/billing/invoice.ts": "export function computeInvoiceTotal(items: number[]) { return items.reduce((a,b)=>a+b,0); }\n",
    });

    const queries = [
      { q: "parseVersion packages/core", active: ["packages/core/parser.ts"], expected: ["packages/core/parser.ts", "packages/cli/consumer.ts"] },
      { q: "parseVersion", active: [], expected: ["packages/core/parser.ts", "packages/legacy/parser.ts"] },
      { q: "runCli", active: [], expected: ["packages/cli/consumer.ts"] },
      { q: "authenticateUser", active: [], expected: ["src/auth/login.ts"] },
      { q: "computeInvoiceTotal", active: [], expected: ["src/billing/invoice.ts"] },
      { q: "hub log", active: [], expected: ["src/shared/hub.ts"] },
      { q: "legacy parser", active: [], expected: ["packages/legacy/parser.ts"] },
      { q: "cli consumer", active: [], expected: ["packages/cli/consumer.ts"] },
      { q: "auth login", active: [], expected: ["src/auth/login.ts"] },
      { q: "billing invoice", active: [], expected: ["src/billing/invoice.ts"] },
      { q: "core parser", active: ["packages/core/parser.ts"], expected: ["packages/core/parser.ts", "packages/cli/consumer.ts"] },
      { q: "warn info", active: [], expected: ["src/shared/hub.ts"] },
    ];

    const baselineHits: number[] = [];
    const adaptiveHits: number[] = [];
    for (const item of queries) {
      const baseMap = generateRepoMap(ws, { focusQuery: item.q, strategy: "baseline", maxTokens: 900, baseDataDir: data });
      const adaptMap = generateRepoMap(ws, { focusQuery: item.q, activeFiles: item.active, strategy: "task_adaptive", maxTokens: 900, baseDataDir: data });
      const baseTop5 = new Set(baseMap.rankedFiles.slice(0, 5).map((r) => r.file));
      const adaptTop5 = new Set(adaptMap.rankedFiles.slice(0, 5).map((r) => r.file));
      baselineHits.push(item.expected.filter((e) => baseTop5.has(e)).length / item.expected.length);
      adaptiveHits.push(item.expected.filter((e) => adaptTop5.has(e)).length / item.expected.length);
    }

    const avgBase = baselineHits.reduce((a, b) => a + b, 0) / baselineHits.length;
    const avgAdapt = adaptiveHits.reduce((a, b) => a + b, 0) / adaptiveHits.length;
    expect(avgAdapt).toBeGreaterThanOrEqual(avgBase);
    expect(avgAdapt).toBe(1);

    const focused = generateRepoMap(ws, {
      focusQuery: "parseVersion",
      activeFiles: ["packages/core/parser.ts"],
      maxTokens: 900,
      baseDataDir: data,
    });
    const top2 = focused.rankedFiles.slice(0, 2).map((r) => r.file);
    expect(top2).toEqual(expect.arrayContaining(["packages/core/parser.ts", "packages/cli/consumer.ts"]));
    expect(focused.rankedFiles.find((r) => r.file === "packages/cli/consumer.ts")?.selectionReasons).toContain("caller_of_focus");
  });

  it("FK40B: isolates workspace B from workspace A and excludes build/vendor artifacts", () => {
    const wsA = mkDir("bitter-fk40b-a-");
    const wsB = mkDir("bitter-fk40b-b-");
    const data = mkDir("bitter-fk40b-data-");
    writeFiles(wsA, {
      "src/secretAlpha.ts": "export function alphaOnlySecret() { return 1; }\n",
    });
    writeFiles(wsB, {
      "src/beta.ts": "export function betaHandler() { return 2; }\n",
      "dist/bundle.js": "export function betaBundle() { return 3; }\n",
      "vendor/lib.js": "export function vendorUtil() { return 4; }\n",
    });

    syncCodeGraph(wsA, { force: true, baseDataDir: data });
    const mapB = generateRepoMap(wsB, { focusQuery: "alphaOnlySecret beta", baseDataDir: data });
    const filesB = mapB.rankedFiles.map((r) => r.file);
    expect(filesB).toContain("src/beta.ts");
    expect(filesB).not.toContain("src/secretAlpha.ts");
    expect(filesB.some((f) => /^(dist|vendor)\//.test(f))).toBe(false);
  });

  it("FK40C: removes old name on warm rename and returns marked reducedCoverage fallback when index fails", () => {
    const ws = mkDir("bitter-fk40c-");
    const data = mkDir("bitter-fk40c-data-");
    writeFiles(ws, {
      "src/oldParser.ts": "export function parseLegacy() { return 1; }\n",
    });
    const first = generateRepoMap(ws, { focusQuery: "parseLegacy", baseDataDir: data });
    expect(first.rankedFiles.map((r) => r.file)).toContain("src/oldParser.ts");

    fs.renameSync(path.join(ws, "src", "oldParser.ts"), path.join(ws, "src", "newParser.ts"));
    const afterRename = generateRepoMap(ws, { focusQuery: "parseLegacy", baseDataDir: data });
    const filesAfter = afterRename.rankedFiles.map((r) => r.file);
    expect(filesAfter).toContain("src/newParser.ts");
    expect(filesAfter).not.toContain("src/oldParser.ts");

    // Non-existent path forces index failure fallback
    const badPath = path.join(ws, "does-not-exist-subdir");
    const fallback = generateRepoMap(badPath, { focusQuery: "anything", baseDataDir: data });
    expect(fallback.ok).toBe(false);
    expect(fallback.reducedCoverage).toBe(true);
    expect(["workspace_unavailable", "sqlite_index_unavailable"]).toContain(fallback.fallbackReason);
  });
});
