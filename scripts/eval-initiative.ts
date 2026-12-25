/**
 * Bitter AI — Automated Initiative & High-IQ Harness Eval Suite
 *
 * Run: npm run eval:initiative
 *
 * Objectively scores 15 real-world harness scenarios across 5 dimensions (0-100%)
 * so improvements to Bitter AI's IQ, initiative, and self-recovery are measured in seconds
 * rather than slow manual trial-and-error.
 */

import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getJsonReportPath, writeStandardEvalReport } from "./eval/eval-metrics";

const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-eval-stub-"));
const serverOnlyStubPath = path.join(stubDir, "server-only.cjs");
fs.writeFileSync(serverOnlyStubPath, "module.exports = {};\n", "utf8");

interface ModuleWithResolve {
  _resolveFilename(
    request: string,
    parent: NodeModule | null | undefined,
    isMain: boolean,
    options?: unknown
  ): string;
}
const nodeModule = Module as unknown as ModuleWithResolve;
const originalResolve = nodeModule._resolveFilename;
nodeModule._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return serverOnlyStubPath;
  return originalResolve.call(this, request, parent, isMain, options);
};

interface EvalCase {
  id: string;
  pillar: string;
  name: string;
  run: () => Promise<boolean> | boolean;
}

async function main() {
  const root = process.cwd();
  const harnessIq = (await import(
    pathToFileURL(path.resolve(root, "lib/harness-iq.ts")).href
  )) as typeof import("@/lib/harness-iq");
  const appAuto = (await import(
    pathToFileURL(path.resolve(root, "lib/app-automation.ts")).href
  )) as typeof import("@/lib/app-automation");
  const webTools = (await import(
    pathToFileURL(path.resolve(root, "lib/web-tools.ts")).href
  )) as typeof import("@/lib/web-tools");
  const deepResearch = (await import(
    pathToFileURL(path.resolve(root, "lib/deep-research.ts")).href
  )) as typeof import("@/lib/deep-research");
  const streamGuard = (await import(
    pathToFileURL(path.resolve(root, "lib/stream-guard.ts")).href
  )) as typeof import("@/lib/stream-guard");
  const cliCompat = (await import(
    pathToFileURL(path.resolve(root, "lib/cli-provider-compat.ts")).href
  )) as typeof import("@/lib/cli-provider-compat");
  const guards = (await import(
    pathToFileURL(path.resolve(root, "lib/bitter-guards.ts")).href
  )) as typeof import("@/lib/bitter-guards");
  const urlCitation = (await import(
    pathToFileURL(path.resolve(root, "lib/url-citation.ts")).href
  )) as typeof import("@/lib/url-citation");

  const corePrompt = harnessIq.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\Users\\Demo\\Project",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });

  const cases: EvalCase[] = [
    // Pillar 1: Prompt Lean IQ & Signal Hygiene
    {
      id: "IQ-01",
      pillar: "Prompt Hygiene",
      name: "Core system prompt stays lean (< 2,900 chars) to preserve reasoning attention",
      run: () => corePrompt.length > 600 && corePrompt.length < 2900,
    },
    {
      id: "IQ-02",
      pillar: "Prompt Hygiene",
      name: "Zero stray /plan tokens or rigid /control-device lock contradictions in core prompt",
      run: () =>
        !/(^|[\s`])\/plan\b/i.test(corePrompt) &&
        !/STRICTLY LOCKED during normal chat/i.test(corePrompt),
    },
    {
      id: "IQ-03",
      pillar: "Prompt Hygiene",
      name: "ACP slash sanitizer neutralizes /plan & /goal while preserving URLs & paths",
      run: () => {
        const out = cliCompat.sanitizeAcpSlashCommands(
          "Use /plan or `/goal` — keep https://example.com/plan and /plan/spec.md"
        );
        return (
          out.includes("plan-mode") &&
          out.includes("`goal-mode`") &&
          out.includes("https://example.com/plan") &&
          out.includes("/plan/spec.md")
        );
      },
    },

    // Pillar 2: Deterministic Tool-Failure Self-Healing
    {
      id: "REC-01",
      pillar: "Self-Healing",
      name: "Tray app WM_CLOSE (Discord) injects PowerShell Stop-Process recovery hint",
      run: () => {
        const res = harnessIq.withToolRecovery(
          "control_app",
          { action: "window", window_action: "close", app: "discord" },
          { ok: false, error: "Window close timed out" }
        );
        return Boolean(res.suggestedRecovery && /Stop-Process/i.test(res.suggestedRecovery));
      },
    },
    {
      id: "REC-02",
      pillar: "Self-Healing",
      name: "PowerShell Unix-syntax error ('&&' / grep) injects native PowerShell pivot hint",
      run: () => {
        const res = harnessIq.withToolRecovery(
          "run_command",
          { command: "npm run lint && npm test" },
          { exitCode: 1, output: "The token '&&' is not a valid statement separator in this version." }
        );
        return Boolean(res.suggestedRecovery && /Replace '&&' with ';'/i.test(res.suggestedRecovery));
      },
    },
    {
      id: "REC-03",
      pillar: "Self-Healing",
      name: "edit_file target mismatch injects read_file exact-match recovery hint",
      run: () => {
        const res = harnessIq.withToolRecovery(
          "edit_file",
          { path: "app/page.tsx" },
          { ok: false, error: "Target content does not match file text" }
        );
        return Boolean(res.suggestedRecovery && /read_file\('app\/page\.tsx'\)/i.test(res.suggestedRecovery));
      },
    },
    {
      id: "REC-04",
      pillar: "Self-Healing",
      name: "scrape_url failure injects site:<host> web_search pivot hint",
      run: () => {
        const res = harnessIq.withToolRecovery(
          "scrape_url",
          { url: "https://patronnews.co.id/artikel/123" },
          { ok: false, error: "HTTP 403 Forbidden" }
        );
        return Boolean(res.suggestedRecovery && /site:patronnews\.co\.id/i.test(res.suggestedRecovery));
      },
    },
    {
      id: "REC-05",
      pillar: "Self-Healing",
      name: "Zero-result web_search injects query-broadening pivot hint",
      run: () => {
        const res = harnessIq.withToolRecovery(
          "web_search",
          { query: "overly specific noisy phrase" },
          { ok: true, results: [] }
        );
        return Boolean(res.suggestedRecovery && /3-5 core keywords/i.test(res.suggestedRecovery));
      },
    },

    // Pillar 3: Autonomous Desktop & Fast-Path Initiative
    {
      id: "AUTO-01",
      pillar: "PC Initiative",
      name: "Plain 'tutup discord' auto-routes to desktop/CLI control without /control-device",
      run: () => appAuto.isPureDesktopControlTurn("tutup discord") === true,
    },
    {
      id: "AUTO-02",
      pillar: "PC Initiative",
      name: "Multi-clause Brave + YouTube song search & click resolves via <2s fast-path",
      run: () => {
        const m = appAuto.matchDirectDesktopFastPath(
          'oke sekarng buka brave dan buat tab baru dan cari youtube dan kalau sudah masuk youtube langsung cari nama lagu "isiomo - bleachers" dan klik'
        );
        return Boolean(
          m &&
            m.params.action === "search_youtube" &&
            m.params.app === "brave" &&
            m.params.query === "isiomo - bleachers" &&
            m.params.autoplay === true
        );
      },
    },

    // Pillar 4: Deep Research, Redirect Unwrapping & Anti-Deferral
    {
      id: "RES-01",
      pillar: "Research IQ",
      name: "Bing base64url + DDG + Google redirects all unwrap cleanly to direct article URLs",
      run: () => {
        const target = "https://regional.kompas.com/read/2026/11/04/salman-chan";
        const b64 = Buffer.from(target, "utf8").toString("base64url");
        return (
          webTools.unwrapSearchRedirectUrl(`https://www.bing.com/ck/a?u=a1${b64}`) === target &&
          webTools.unwrapSearchRedirectUrl(
            `https://duckduckgo.com/l/?uddg=${encodeURIComponent(target)}`
          ) === target &&
          webTools.unwrapSearchRedirectUrl(
            `https://www.google.com/url?q=${encodeURIComponent(target)}`
          ) === target
        );
      },
    },
    {
      id: "RES-02",
      pillar: "Research IQ",
      name: "Quoted person query strips Indonesian filler and leads with exact quoted phrase",
      run: () => {
        const angles = deepResearch.buildResearchAngles(
          'deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga'
        );
        return angles[0] === '"Salman Chan"' && !angles.some((a) => /kasi link/i.test(a));
      },
    },
    {
      id: "RES-03",
      pillar: "Research IQ",
      name: "Passive deferral ('Jika Anda mau, saya bisa mencari artikel aslinya...') triggers auto-follow-through",
      run: () =>
        streamGuard.looksLikePassiveDeferral(
          "Jika Anda mau, saya bisa mencari artikel aslinya di situs-situs tersebut dan memberi URL langsungnya.",
          'cari tentang "Salman Chan" kasi link nya juga'
        ) === true,
    },

    // Pillar 5: Context Hygiene, Anti-Loop & Citation Polish
    {
      id: "STAB-01",
      pillar: "Stability",
      name: "Stopped-turn resume checkpoint never hijacks a new topic, only resumes explicit 'lanjut'",
      run: () => {
        const partial = "**Resume checkpoint:**\n- Launch roblox\n---\n_Partial progress saved. Stopped by user._";
        return (
          streamGuard.shouldInjectResumeCheckpoint("oke lanjutkan", partial) === true &&
          streamGuard.shouldInjectResumeCheckpoint("buka brave dan cari youtube", partial) === false
        );
      },
    },
    {
      id: "STAB-02",
      pillar: "Stability",
      name: "Substantive reply + update_plan preserved (no wipe loop) & U9 domain pills format cleanly",
      run: () =>
        guards.isSubstantiveReplyWithPlanOnly(
          [{ name: "update_plan" }],
          "Ringkasan audit keamanan lengkap: ditemukan 3 temuan penting di endpoint API beserta patch terverifikasi untuk masing-masing file yang terdampak pada codebase ini."
        ) === true &&
        urlCitation.extractShortDomainLabel("https://patronnews.co.id/artikel/123") === "patronnews" &&
        urlCitation.extractShortDomainLabel("https://github.com/org/repo") === "github",
    },
  ];

  const startedAt = Date.now();
  let passed = 0;
  const byPillar = new Map<string, { pass: number; total: number }>();

  console.log("\n=== Bitter AI — Initiative & High-IQ Harness Eval ===\n");
  for (const c of cases) {
    let ok = false;
    try {
      ok = Boolean(await c.run());
    } catch {
      ok = false;
    }
    const stat = byPillar.get(c.pillar) ?? { pass: 0, total: 0 };
    stat.total += 1;
    if (ok) {
      passed += 1;
      stat.pass += 1;
    }
    byPillar.set(c.pillar, stat);
    console.log(`${ok ? "PASS" : "FAIL"} [${c.id}] (${c.pillar}) ${c.name}`);
  }

  console.log("\n--- Scorecard by Pillar ---");
  for (const [pillar, stat] of byPillar.entries()) {
    const pct = Math.round((stat.pass / stat.total) * 100);
    console.log(`  ${pillar.padEnd(16)} ${stat.pass}/${stat.total} (${pct}%)`);
  }

  const totalPct = Math.round((passed / cases.length) * 100);
  console.log(
    `\nOVERALL INITIATIVE & IQ SCORE: ${passed}/${cases.length} (${totalPct}%) · Core prompt size: ${corePrompt.length} chars\n`
  );

  const jsonOut = getJsonReportPath(process.argv.slice(2));
  if (jsonOut) {
    writeStandardEvalReport(jsonOut, {
      suite: "initiative",
      generatedAt: new Date().toISOString(),
      passed,
      total: cases.length,
      metrics: {
        pass_rate: Number((passed / cases.length).toFixed(4)),
        avg_tokens_in: Math.round(corePrompt.length / 4),
        avg_tokens_out: 0,
        cache_hit_ratio: 1,
        avg_tool_calls: 0,
        avg_latency_ms: Date.now() - startedAt,
        false_loop_breaks: 0,
      },
    });
  }

  if (passed !== cases.length) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(stubDir, { recursive: true, force: true });
  });
