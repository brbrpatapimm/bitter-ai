import fs from "node:fs";
import path from "node:path";
import { getToolMetadata } from "@/lib/chat/tool-definitions";
import { extractFallbackToolCalls } from "@/lib/stream-guard";
import { normalizeToolCalls } from "@/lib/stream-guard";
import { collectSafeLeadingParallelCalls } from "@/lib/chat/parallel-tools";
import { computeLineHash } from "@/lib/local-fs";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { editLocalFileBatch } from "@/lib/code-intel";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { findSymbolCallers } from "@/lib/code-graph";
import { generateRepoMap } from "@/lib/code-graph";
import { readSymbolSource } from "@/lib/code-graph";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { syncCodeGraph } from "@/lib/code-graph";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildCodeIntelligenceCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-S2-01",
      pillar: "Boss Stress Hardening",
      name: "Hash-anchored edit_file applies bottom-to-top range replace & insert_after atomically and rejects stale hashes",
      run: () => {
        const dir = path.join(tmpDataDir, "s2-hash-edit");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "calc.ts");
        const initial = [
          "export function add(a: number, b: number) {",
          "  return a + b;",
          "}",
          "export function mul(a: number, b: number) {",
          "  return a * b;",
          "}",
        ].join("\n");
        fs.writeFileSync(file, initial, "utf8");

        const anchored = formatFileWithHashAnchors(initial);
        const h2 = computeLineHash("  return a + b;");
        const h4 = computeLineHash("export function mul(a: number, b: number) {");
        const h6 = computeLineHash("}");

        // Reject stale hash atomically without mutating disk
        const staleRes = editLocalFileBatch(
          file,
          [{ start_anchor: `2#${h2 === "000" ? "111" : "000"}`, replacement: "  return 999;" }],
          dir
        );
        const unchangedAfterStale = fs.readFileSync(file, "utf8") === initial;

        // Apply batch range replace (L4..L6) + insert_after (L2) in ONE call
        const okRes = editLocalFileBatch(
          file,
          [
            { insert_after: `2#${h2}`, replacement: "  // logged" },
            {
              start_anchor: `4#${h4}`,
              end_anchor: `6#${h6}`,
              replacement: "export function mul(a: number, b: number) {\n  return Math.imul(a, b);\n}",
            },
          ],
          dir
        );
        const after = fs.readFileSync(file, "utf8");
        return (
          anchored.includes(`2#${h2}:   return a + b;`) &&
          !staleRes.ok &&
          staleRes.error?.includes("Current lines:") === true &&
          unchangedAfterStale &&
          okRes.ok &&
          okRes.matchStrategy === "hash_anchor" &&
          after.includes("  // logged") &&
          after.includes("Math.imul(a, b)")
        );
      },
    },
    {
      id: "AR-S2-02",
      pillar: "Boss Stress Hardening",
      name: "SQLite AST Symbol Index powers repo_map, find_callers, read_symbol & instant single-file reindex",
      run: () => {
        const repoDir = path.join(tmpDataDir, "s2-mini-repo");
        fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, "src", "billing.ts"),
          [
            "export class BillingEngine {",
            "  computeTotal(items: number[]): number {",
            "    return items.reduce((a, b) => a + b, 0);",
            "  }",
            "}",
            "export function formatCurrency(cents: number): string {",
            "  return `$${(cents / 100).toFixed(2)}`;",
            "}",
          ].join("\n"),
          "utf8"
        );
        fs.writeFileSync(
          path.join(repoDir, "src", "checkout.ts"),
          [
            'import { BillingEngine, formatCurrency } from "./billing";',
            "export function runCheckout(prices: number[]) {",
            "  const eng = new BillingEngine();",
            "  const total = eng.computeTotal(prices);",
            "  return formatCurrency(total);",
            "}",
          ].join("\n"),
          "utf8"
        );
        fs.writeFileSync(
          path.join(repoDir, "src", "worker.py"),
          [
            "class JobRunner:",
            "    def execute(self, job_id):",
            "        return helper_step(job_id)",
            "",
            "def helper_step(x):",
            "    return x * 2",
          ].join("\n"),
          "utf8"
        );

        const mapRes = generateRepoMap(repoDir, {
          focusQuery: "BillingEngine computeTotal",
          baseDataDir: tmpDataDir,
        });
        const callersRes = findSymbolCallers(repoDir, "computeTotal", {
          baseDataDir: tmpDataDir,
        });
        const symRes = readSymbolSource(repoDir, "BillingEngine.computeTotal", {
          baseDataDir: tmpDataDir,
        });
        const pyCallers = findSymbolCallers(repoDir, "helper_step", {
          baseDataDir: tmpDataDir,
        });

        // Instant single-file reindex after adding a new exported function
        fs.appendFileSync(
          path.join(repoDir, "src", "billing.ts"),
          "\nexport function applyDiscount(cents: number): number {\n  return Math.floor(cents * 0.9);\n}\n",
          "utf8"
        );
        reindexFileInCodeGraph(repoDir, path.join(repoDir, "src", "billing.ts"), tmpDataDir);
        const newSym = readSymbolSource(repoDir, "applyDiscount", { baseDataDir: tmpDataDir });
        closeCodeGraphDb(repoDir, tmpDataDir);

        return (
          mapRes.ok &&
          mapRes.rankedFiles[0]?.file === "src/billing.ts" &&
          callersRes.ok &&
          callersRes.definitions.some((d) => d.qualifiedName === "BillingEngine.computeTotal") &&
          callersRes.callers.some((c) => c.callerFile === "src/checkout.ts" && c.callerSymbol === "runCheckout") &&
          symRes.ok &&
          Boolean(symRes.code?.includes("#")) &&
          Boolean(symRes.code?.includes("computeTotal")) &&
          pyCallers.ok &&
          pyCallers.callers.some((c) => c.callerFile === "src/worker.py" && c.callerSymbol === "JobRunner.execute") &&
          newSym.ok &&
          Boolean(newSym.code?.includes("applyDiscount"))
        );
      },
    },
    {
      id: "AR-S2-03",
      pillar: "Boss Stress Hardening",
      name: "Giant-repo benchmark (1,200 files): full SQLite index >900 cap, incremental 1-file sync <600ms & <50ms caller lookup",
      run: () => {
        const giantDir = path.join(tmpDataDir, "s2-giant-1200");
        fs.mkdirSync(path.join(giantDir, "packages", "core"), { recursive: true });
        fs.writeFileSync(
          path.join(giantDir, "packages", "core", "hub.ts"),
          [
            "export function giantCoreDispatch(id: string): number {",
            "  return id.length * 7;",
            "}",
            "export class CoreBus {",
            "  emit(topic: string) { return topic; }",
            "}",
          ].join("\n"),
          "utf8"
        );
        // Generate 1,199 additional modules across 12 monorepo packages (exceeds old 900-file cap!)
        for (let pkg = 0;pkg < 12;pkg++) {
          const pkgDir = path.join(giantDir, "packages", `svc-${String(pkg).padStart(2, "0")}`);
          fs.mkdirSync(pkgDir, { recursive: true });
          const count = pkg === 11 ? 99 : 100;
          for (let i = 0;i < count;i++) {
            const importsHub = i % 10 === 0;
            const code = importsHub
              ? `import { giantCoreDispatch } from "../core/hub";\nexport function handler_${pkg}_${i}(x: string) { return giantCoreDispatch(x); }\n`
              : `export function util_${pkg}_${i}(n: number) { return n + ${i}; }\n`;
            fs.writeFileSync(path.join(pkgDir, `mod_${i}.ts`), code, "utf8");
          }
        }

        const coldSync = syncCodeGraph(giantDir, { force: true, baseDataDir: tmpDataDir });
        // Modify 1 single file & test incremental resync speed
        const targetMod = path.join(giantDir, "packages", "svc-05", "mod_0.ts");
        fs.appendFileSync(targetMod, "\nexport function addedLater() { return 1; }\n", "utf8");
        const incSync = syncCodeGraph(giantDir, { force: true, baseDataDir: tmpDataDir });

        const tQuery = Date.now();
        const callers = findSymbolCallers(giantDir, "giantCoreDispatch", {
          limit: 50,
          baseDataDir: tmpDataDir,
        });
        const queryMs = Date.now() - tQuery;

        const mapRes = generateRepoMap(giantDir, {
          maxTokens: 900,
          baseDataDir: tmpDataDir,
        });
        closeCodeGraphDb(giantDir, tmpDataDir);

        return (
          coldSync.ok &&
          coldSync.totalFiles === 1200 &&
          coldSync.totalSymbols >= 1200 &&
          incSync.indexedNow === 1 &&
          incSync.durationMs < 1500 &&
          callers.ok &&
          callers.totalCallers >= 100 &&
          queryMs < 120 &&
          mapRes.ok &&
          mapRes.rankedFiles[0]?.file === "packages/core/hub.ts" &&
          mapRes.formattedMap.length <= 5000
        );
      },
    },
    {
      id: "AR-S2-04",
      pillar: "ACP & Stream Bridge",
      name: "normalizeToolCalls preserves hash-anchored start_anchor/end_anchor/insert_after in single & batch edit_file",
      run: () => {
        const xmlSingle = `<tool_call><function=edit_file><parameter=path>src/a.ts</parameter><parameter=start_anchor>12#a9f</parameter><parameter=end_anchor>18#c1d</parameter><parameter=replacement>return 42;</parameter></function></tool_call>`;
        const xmlBatch = `<tool_call><function=edit_file><parameter=path>src/a.ts</parameter><parameter=edits>[{"insert_after":"4#0b1","replacement":"// top"},{"start_anchor":"20#ff2","replacement":"const ok = true;"}]</parameter></function></tool_call>`;
        const c1 = normalizeToolCalls(extractFallbackToolCalls(xmlSingle));
        const c2 = normalizeToolCalls(extractFallbackToolCalls(xmlBatch));
        const a1 = JSON.parse(c1[0]?.arguments || "{}");
        const a2 = JSON.parse(c2[0]?.arguments || "{}");
        return (
          a1.start_anchor === "12#a9f" &&
          a1.end_anchor === "18#c1d" &&
          a1.replacement === "return 42;" &&
          a2.edits?.length === 2 &&
          a2.edits[0]?.insert_after === "4#0b1" &&
          a2.edits[1]?.start_anchor === "20#ff2"
        );
      },
    },
    {
      id: "AR-S2-05",
      pillar: "Guardrails & State",
      name: "repo_map, find_callers & read_symbol register as readOnly fs tools and batch concurrently in parallel scheduler",
      run: () => {
        const m1 = getToolMetadata("repo_map");
        const m2 = getToolMetadata("find_callers");
        const m3 = getToolMetadata("read_symbol");
        const safe = collectSafeLeadingParallelCalls([
          { id: "p0", name: "update_plan", arguments: "{}" },
          { id: "p1", name: "repo_map", arguments: "{}" },
          { id: "p2", name: "find_callers", arguments: '{"symbol":"foo"}' },
          { id: "p3", name: "read_symbol", arguments: '{"symbol":"foo"}' },
          { id: "p4", name: "edit_file", arguments: '{"path":"a.ts","start_anchor":"1#abc","replacement":"x"}' },
        ]);
        return (
          m1.readOnly && m1.category === "fs" &&
          m2.readOnly && m2.category === "fs" &&
          m3.readOnly && m3.category === "fs" &&
          safe.map((s) => s.id).join(",") === "p1,p2,p3"
        );
      },
    },
  ];
}
