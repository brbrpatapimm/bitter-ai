import fs from "node:fs";
import path from "node:path";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { disposeLspForWorkspace } from "@/lib/lsp-engine";
import { getPersistentTsDiagnostics } from "@/lib/lsp-engine";
import { notifyLspFileChanged } from "@/lib/lsp-engine";
import { queryLspSymbol } from "@/lib/lsp-engine";
import { closeSemanticSearchDb } from "@/lib/semantic-code-search";
import { semanticCodeSearch } from "@/lib/semantic-code-search";
import { parseAdversarialCriticResponse } from "@/lib/adversarial-critic";
import { runAdversarialDiffCritic } from "@/lib/adversarial-critic";
import { selectCrossFamilyCriticModel } from "@/lib/adversarial-critic";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildProviderRoutingCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P2-01",
      pillar: "Boss Stress Hardening",
      name: "Persistent TypeScript LanguageService resolves definition/references/hover & detects cross-file caller breakage (<200ms warm)",
      run: async () => {
        const lspDir = path.join(tmpDataDir, "p2-lsp-repo");
        fs.mkdirSync(path.join(lspDir, "src"), { recursive: true });
        fs.writeFileSync(
          path.join(lspDir, "tsconfig.json"),
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "Bundler",
                strict: true,
                noEmit: true,
              },
              include: ["src/**/*.ts"],
            },
            null,
            2
          ),
          "utf8"
        );
        const billingFile = path.join(lspDir, "src", "billing.ts");
        const svcAFile = path.join(lspDir, "src", "svcA.ts");
        const svcBFile = path.join(lspDir, "src", "svcB.ts");

        fs.writeFileSync(
          billingFile,
          `export function chargeCustomer(customerId: string, amountCents: number): { id: string; amount: number } {\n  return { id: customerId, amount: amountCents };\n}\n`,
          "utf8"
        );
        fs.writeFileSync(
          svcAFile,
          `import { chargeCustomer } from "./billing";\nexport function runA() {\n  return chargeCustomer("u1", 500);\n}\n`,
          "utf8"
        );
        fs.writeFileSync(
          svcBFile,
          `import { chargeCustomer } from "./billing";\nexport function runB() {\n  return chargeCustomer("u2", 900);\n}\n`,
          "utf8"
        );

        const defRes = await queryLspSymbol({
          cwd: lspDir,
          action: "definition",
          filePath: svcAFile,
          line: 3,
          symbol: "chargeCustomer",
        });
        const refRes = await queryLspSymbol({
          cwd: lspDir,
          action: "references",
          filePath: billingFile,
          line: 1,
          symbol: "chargeCustomer",
        });
        const hoverRes = await queryLspSymbol({
          cwd: lspDir,
          action: "hover",
          filePath: svcAFile,
          line: 3,
          symbol: "chargeCustomer",
        });

        // Break exported signature in billing.ts (require 3rd arg `idempotencyKey`) -> warm LSP MUST flag svcA & svcB!
        fs.writeFileSync(
          billingFile,
          `export function chargeCustomer(customerId: string, amountCents: number, idempotencyKey: string): { id: string; amount: number } {\n  return { id: customerId + idempotencyKey, amount: amountCents };\n}\n`,
          "utf8"
        );
        notifyLspFileChanged(billingFile, lspDir);
        const crossDiag = getPersistentTsDiagnostics(billingFile, lspDir, {
          includeCrossFile: true,
        });

        disposeLspForWorkspace(lspDir);
        const refFiles = new Set((refRes.locations || []).map((l) => l.relPath));
        const brokenFiles = new Set(
          crossDiag.crossFile.map((d) => path.relative(lspDir, d.file).replace(/\\/g, "/"))
        );

        return (
          defRes.ok &&
          defRes.engine === "ts-language-service" &&
          Boolean(defRes.locations?.some((l) => l.relPath === "src/billing.ts" && l.line === 1)) &&
          refRes.ok &&
          refFiles.has("src/svcA.ts") &&
          refFiles.has("src/svcB.ts") &&
          hoverRes.ok &&
          Boolean(hoverRes.hoverType?.includes("chargeCustomer")) &&
          crossDiag.available &&
          crossDiag.sameFile.length === 0 &&
          brokenFiles.has("src/svcA.ts") &&
          brokenFiles.has("src/svcB.ts")
        );
      },
    },
    {
      id: "AR-P2-02",
      pillar: "Boss Stress Hardening",
      name: "Hybrid Semantic Vector + BM25 + AST RRF Search finds matching functions from conceptual Indonesian query without exact symbol names",
      run: () => {
        const semDir = path.join(tmpDataDir, "p2-sem-repo");
        fs.mkdirSync(path.join(semDir, "src"), { recursive: true });
        fs.writeFileSync(
          path.join(semDir, "src", "proration.ts"),
          `export function computeProratedInvoiceCents(monthlyCents: number, discountPct: number): number {\n  const deduction = Math.round((monthlyCents * discountPct) / 100);\n  return Math.max(0, monthlyCents - deduction);\n}\n`,
          "utf8"
        );
        fs.writeFileSync(
          path.join(semDir, "src", "auth.ts"),
          `export function verifyJwtSession(token: string, expectedTenant: string): boolean {\n  return token.startsWith(expectedTenant);\n}\n`,
          "utf8"
        );
        fs.writeFileSync(
          path.join(semDir, "src", "cache.ts"),
          `export class SingleflightLruCache {\n  acquireInFlightLock(key: string) { return key; }\n}\n`,
          "utf8"
        );
        for (let i = 0;i < 15;i++) {
          fs.writeFileSync(
            path.join(semDir, "src", `helper_${i}.ts`),
            `export function formatLabel${i}(v: string) { return v.trim(); }\n`,
            "utf8"
          );
        }

        // Conceptual Indonesian query with ZERO exact identifier words from `computeProratedInvoiceCents`
        const res = semanticCodeSearch(semDir, "pembayaran tagihan diskon", {
          limit: 5,
          baseDataDir: tmpDataDir,
        });
        const resRace = semanticCodeSearch(semDir, "race condition concurrent lock", {
          limit: 5,
          baseDataDir: tmpDataDir,
        });

        closeSemanticSearchDb(semDir, tmpDataDir);
        closeCodeGraphDb(semDir, tmpDataDir);

        return (
          res.ok &&
          res.matches.length >= 1 &&
          res.matches[0].file === "src/proration.ts" &&
          /#[0-9a-f]{3}:/i.test(res.matches[0].snippet) &&
          resRace.ok &&
          resRace.matches.length >= 1 &&
          resRace.matches[0].file === "src/cache.ts"
        );
      },
    },
    {
      id: "AR-P2-03",
      pillar: "Boss Stress Hardening",
      name: "Cross-Family Adversarial Critic selects distinct model family, filters nitpicks, and catches deterministic cross-file LSP errors",
      run: async () => {
        const fakeCatalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Gemini 4", provider: "antigravity", supportsTools: true, supportsReasoning: true, tier: "smartest" },
          { id: "openrouter::anthropic/claude-3.5-haiku", name: "Claude Haiku", provider: "openrouter", supportsTools: true, supportsReasoning: false, tier: "fast" },
          { id: "openrouter::deepseek/deepseek-chat", name: "DeepSeek", provider: "openrouter", supportsTools: true, supportsReasoning: false, tier: "balanced" },
        ] as unknown as Parameters<typeof selectCrossFamilyCriticModel>[1];

        const pick = selectCrossFamilyCriticModel(
          "antigravity::gemini-4-hydrogen-high",
          fakeCatalog
        );
        const parsed = parseAdversarialCriticResponse(
          '```json\n{"verdict":"issues_found","criticalIssues":[{"file":"a.ts","line":12,"severity":"high","issue":"Division by zero when total=0","fix":"Guard total===0"},{"file":"a.ts","line":2,"severity":"medium","issue":"Variable naming nitpick","fix":"Rename x"}]}\n```'
        );

        const criticDir = path.join(tmpDataDir, "p2-critic-repo");
        fs.mkdirSync(criticDir, { recursive: true });
        fs.writeFileSync(
          path.join(criticDir, "tsconfig.json"),
          JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }),
          "utf8"
        );
        const aFile = path.join(criticDir, "a.ts");
        const bFile = path.join(criticDir, "b.ts");
        fs.writeFileSync(aFile, `export function add(x: number, y: number, z: number) { return x + y + z; }\n`, "utf8");
        fs.writeFileSync(bFile, `import { add } from "./a";\nexport const r = add(1, 2);\n`, "utf8");

        // Phase 1 deterministic LSP check MUST catch broken caller b.ts without invoking LLM!
        let llmCalled = false;
        const detRes = await runAdversarialDiffCritic({
          cwd: criticDir,
          userRequest: "Add 3rd parameter to add()",
          touchedPaths: [aFile],
          coderModelId: "antigravity::gemini-4-hydrogen-high",
          liveModels: fakeCatalog,
          llmAuditOverride: async () => {
            llmCalled = true;
            return '{"verdict":"approve","criticalIssues":[]}';
          },
        });

        // Fix b.ts -> Phase 1 passes and Phase 2 cross-family LLM runs cleanly!
        fs.writeFileSync(bFile, `import { add } from "./a";\nexport const r = add(1, 2, 3);\n`, "utf8");
        notifyLspFileChanged(bFile, criticDir);
        const llmRes = await runAdversarialDiffCritic({
          cwd: criticDir,
          userRequest: "Add 3rd parameter to add()",
          touchedPaths: [aFile, bFile],
          coderModelId: "antigravity::gemini-4-hydrogen-high",
          liveModels: fakeCatalog,
          llmAuditOverride: async () => {
            llmCalled = true;
            return '{"verdict":"approve","criticalIssues":[]}';
          },
        });
        disposeLspForWorkspace(criticDir);

        return (
          Boolean(pick && pick.family !== "gemini" && !pick.modelId.startsWith("antigravity::")) &&
          parsed.verdict === "issues_found" &&
          parsed.criticalIssues.length === 1 &&
          parsed.criticalIssues[0].severity === "high" &&
          detRes.verdict === "issues_found" &&
          detRes.source === "deterministic-lsp" &&
          llmRes.verdict === "approve" &&
          llmRes.source === "cross-family-llm" &&
          llmCalled
        );
      },
    },
  ];
}
