import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("58. v0.11.0 Quiet Sub-Agent/Vane UI, Overview Caps, Table Scroll, Clickable File Links, Soft Palette & Anti-Hallucination Guards", async () => {
  const tokOpt = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");
  const guards = (await import(
    "@/lib/bitter-guards"
  )) as typeof import("@/lib/bitter-guards");

  // 1. Lazy MCP Directory must NOT leak unused MCP server instructions (e.g. wingo-ui) into system prompt upfront
  const mockBindings = [
    {
      functionName: "mcp__wingo_ui__get_component",
      server: { id: "wingo_ui", name: "Wingo UI" },
      tool: { name: "get_component", description: "Fetch UI component", inputSchema: { type: "object", properties: {} } },
      serverInstructions: "Run npx wingo-ui@latest add button",
    },
  ];
  const lazyPrompt = tokOpt.buildLazyMcpDirectoryPrompt(mockBindings);
  assert.ok(!lazyPrompt.includes("npx wingo-ui@latest"), "Lazy MCP directory must NOT eagerly dump serverInstructions into system prompt");
  const loaded = tokOpt.resolveLazyMcpToolSchemas(mockBindings, { server: "wingo_ui" });
  assert.equal(loaded.serverInstructions["wingo_ui"], "Run npx wingo-ui@latest add button", "load_mcp_tools must return serverInstructions on demand");

  // 2. Read-before-overwrite guard blocks blind write_file over unread >=40-line files (prevents README wipe hallucinations)
  const sampleReadme = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of real docs`).join("\n");
  const blindWrite = guards.validateFullFileRewriteGuard({
    targetPath: "README.md",
    existingContent: sampleReadme,
    proposedContent: "# Rewritten from memory",
    wasReadInTurn: false,
  });
  assert.equal(blindWrite.allowed, false, "Unread >=40-line existing file must be blocked from blind write_file overwrite");
  assert.ok(blindWrite.reason?.includes("READ BEFORE OVERWRITE"));

  // 3. UI checks: Quiet Monolith Strip, Quiet Signal Card, Overview max-2 + See all + no Captures & uploads, Table wrapper, Clickable file links & Mist Periwinkle/Soft Champagne
  const saSrc = fs.readFileSync(path.resolve(root, "components/app/subagent-group-card.tsx"), "utf8");
  const vaneSrc = fs.readFileSync(path.resolve(root, "components/app/research-sources-card.tsx"), "utf8");
  const overviewSrc = [
    "components/app/overview-panel.tsx",
    "components/app/overview/subagents-and-files.tsx",
  ].map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8")).join("\n");
  const chatSrc = [
    "components/app/chat/use-chat-markdown.tsx",
    "components/app/chat/chat-code-block.tsx",
  ].map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8")).join("\n");
  const cssSrc = fs.readFileSync(path.resolve(root, "app/globals.css"), "utf8");

  assert.ok(saSrc.includes('data-subagent-style="quiet-monolith"'), "SubagentGroupCard must use 01 Quiet Monolith Strip");
  assert.ok(vaneSrc.includes('data-vane-style="quiet-signal"') && vaneSrc.includes("VaneSearchingLiveCard"), "ResearchSourcesCard must use 01 Quiet Signal Card (Monochrome)");
  assert.ok(overviewSrc.includes("subagents.slice(0, 2)") && overviewSrc.includes("modifiedFiles.slice(0, 2)"), "OverviewPanel must cap Sub-agents and Modified files to 2 with See all");
  assert.ok(!overviewSrc.includes("Captures &amp; uploads"), "OverviewPanel must remove Captures & uploads section");
  assert.ok(chatSrc.includes("onOpenFileLink") && chatSrc.includes("bitter-table-wrap"), "ChatPane must wire clickable file:// links and scrollable table wrapper");
  assert.ok(cssSrc.includes("#96b4e3") && chatSrc.includes("#D6C79C"), "Chat must use Mist Periwinkle (#96B4E3) & Soft Champagne (#D6C79C) calm palette");
  assert.ok(cssSrc.includes(".bitter-prose .bitter-table-wrap") && cssSrc.includes("width: max-content;"), "globals.css must prevent letter-by-letter table cell crushing");

  // 4. SmoothScrollArea must implement Lenis Silky Momentum (0% idle CPU on-demand rAF, stiffness 7.8, multiplier 1.12, nested scroll chaining)
  const scrollSrc = fs.readFileSync(path.resolve(root, "components/ui/smooth-scroll-area.tsx"), "utf8");
  assert.ok(
    scrollSrc.includes('data-scroll-physics="lenis-silky-momentum"') &&
    scrollSrc.includes("DEFAULT_LENIS_STIFFNESS = 7.8") &&
    scrollSrc.includes("DEFAULT_WHEEL_MULTIPLIER = 1.12") &&
    scrollSrc.includes("Math.exp(-stiffness * dt)") &&
    scrollSrc.includes('addEventListener("wheel"'),
    "SmoothScrollArea must use Lenis Silky Momentum zero-idle-CPU wheel inertia"
  );

  // 5. Dual-Trigger Non-Locking Planning Mode (Auto + Smart Auto-Plan + Manual /plan & Toggle) + 03 Summary + Steps Ghost Card
  const planMod = (await import(
    "@/lib/plan-mode"
  )) as typeof import("@/lib/plan-mode");

  // Non-locking: normal fixes, questions, and "langsung aja" must NEVER lock into Plan Mode
  assert.equal(planMod.shouldAutoTriggerPlanMode({ message: "ubah warna tombol jadi lebih gelap" }), false);
  assert.equal(planMod.shouldAutoTriggerPlanMode({ message: "coba cek kenapa API ini error 500?" }), false);
  assert.equal(
    planMod.shouldAutoTriggerPlanMode({
      message: "Langsung kerjain aja bangun aplikasi multi-modul dari nol tanpa plan",
    }),
    false
  );
  // Smart Auto-Plan: triggers on explicit plan request OR large multi-module/architectural build
  assert.equal(planMod.shouldAutoTriggerPlanMode({ message: "buatkan rencana dulu sebelum ubah halaman login" }), true);
  assert.equal(
    planMod.shouldAutoTriggerPlanMode({
      message:
        "Tolong bangun aplikasi manajemen keuangan multi-modul dari nol lengkap dengan autentikasi pengguna, database, dan dashboard laporan bulanan",
    }),
    true
  );
  assert.equal(planMod.parseManualPlanSlash("/plan tambah fitur profil").isSlashPlan, true);
  assert.equal(planMod.parseManualPlanSlash("/plan tambah fitur profil").prompt, "tambah fitur profil");
  assert.equal(planMod.detectPlanLanguage("Tambahkan tombol login di sidebar"), "id");
  assert.equal(planMod.detectPlanLanguage("Add a login button in the sidebar"), "en");

  const parsedPlan = planMod.buildPlanApprovalPayload({
    assistantText:
      "**Tambah Login & Profil**\nMenambahkan tombol Sign In di sidebar tanpa mengubah chat lama.\n1. Siapkan sesi login\n2. Buat jendela Sign In\n3. Cek semua berjalan lancar",
    planSteps: [],
    trigger: "auto",
    userPrompt: "buatkan rencana tambah fitur login",
  });
  assert.equal(parsedPlan.lang, "id");
  assert.equal(parsedPlan.title, "Tambah Login & Profil");
  assert.ok(parsedPlan.summary?.includes("tombol Sign In"));
  assert.equal(parsedPlan.steps?.length, 3);

  const planCardSrc = fs.readFileSync(path.resolve(root, "components/app/plan-approval-card.tsx"), "utf8");
  assert.ok(
    planCardSrc.includes('data-plan-style="summary-steps-ghost"') &&
    planCardSrc.includes("dark:bg-[#242429]") &&
    !planCardSrc.includes("rounded-full bg-"),
    "PlanApprovalCard must use 03 Summary + Steps Ghost with muted graphite CTA and zero left status dot"
  );

  const sidebarSrc = fs.readFileSync(path.resolve(root, "components/app/sidebar.tsx"), "utf8");
  assert.ok(
    !sidebarSrc.includes("bounceDotRef") && !sidebarSrc.includes("bg-espresso"),
    "Sidebar session rows must NOT render left or right white status dots"
  );
});
