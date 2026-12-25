import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";
import { matchAutoTriggeredSkills } from "@/lib/skills/matcher";
import { validateFullFileRewriteGuard } from "@/lib/guards/overwrite-guards";
import {
  buildGoalExecutionContract,
  GOAL_COMPLETE_SENTINEL,
  GOAL_MAX_STEPS,
  GOAL_MAX_WALL_CLOCK_MS,
  hasGoalCompletionSentinel,
  parseGoalCommand,
} from "@/lib/chat/goal-mode";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { buildHighIqLocalSystemPrompt } from "@/lib/harness-iq";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-beta12-"));

afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows SQLite handle may still be releasing inside temp dir
  }
});

describe("beta.12 fixes: ACP XML bridge, language-agnostic learning, /goal & English UI", () => {
  it("BUG-S1 & BUG-S4: drops empty parallel XML calls and strips only unmatched trailing </content> tags", () => {
    const rawWithEmptyAndLeak = [
      "<function=write_file></function>",
      "<function=write_file>",
      "<parameter=path>src/relay.ts</parameter>",
      "<parameter=content>export const ok = true;\n</content></parameter>",
      "</function>",
      "<function=write_file>",
      "<parameter=path>public/doc.xml</parameter>",
      "<parameter=content><root><content>keep me</content></root></parameter>",
      "</function>",
    ].join("\n");

    const calls = extractFallbackToolCalls(rawWithEmptyAndLeak, (i) => `tc_${i}`);
    expect(calls.length).toBe(2);

    const first = JSON.parse(calls[0]!.arguments) as { path: string; content: string };
    expect(first.path).toBe("src/relay.ts");
    expect(first.content).toBe("export const ok = true;");
    expect(first.content).not.toContain("</content>");

    const second = JSON.parse(calls[1]!.arguments) as { path: string; content: string };
    expect(second.path).toBe("public/doc.xml");
    expect(second.content).toBe("<root><content>keep me</content></root>");
  });

  it("BUG-S3: prevents single ambiguous word false-triggers on external skills", () => {
    const skills = [
      {
        id: "ext-prototype",
        slug: "prototype",
        name: "prototype",
        description: "Interactive UI prototyping guide",
        sourceKind: "external" as const,
        sourceLabel: "External",
        removable: true,
        filePath: "skills/prototype/SKILL.md",
        enabled: true,
        content: "# Prototype",
      },
      {
        id: "ext-migrate",
        slug: "migrate-to-shoehorn",
        name: "migrate-to-shoehorn",
        description: "Migrate TypeScript test assertions to shoehorn",
        sourceKind: "external" as const,
        sourceLabel: "External",
        removable: true,
        filePath: "skills/migrate-to-shoehorn/SKILL.md",
        enabled: true,
        content: "# Migrate",
      },
    ];

    const protoHits = matchAutoTriggeredSkills(
      "Fix no-unsafe-prototype-lookup security rule for prototype keys",
      skills,
      3,
      "",
      { turnMode: "coding" }
    );
    expect(protoHits.map((s) => s.slug)).not.toContain("prototype");

    const sqliteHits = matchAutoTriggeredSkills(
      "Build a SQLite database migration engine with SHA-256 checksums",
      skills,
      3,
      "",
      { turnMode: "coding" }
    );
    expect(sqliteHits.map((s) => s.slug)).not.toContain("migrate-to-shoehorn");
  });

  it("BUG-S5 & BUG-S2: emits decisive edit_file pivot and keeps core prompt lean with batch <=3 rule", () => {
    const existing = Array.from({ length: 140 }, (_, i) => `const line${i} = ${i};`).join("\n");
    const guard = validateFullFileRewriteGuard({
      targetPath: "src/relay.ts",
      existingContent: existing,
      proposedContent: "export const x = 1;",
      wasReadInTurn: true,
    });
    expect(guard.allowed).toBe(false);
    expect(guard.reason).toContain("edit_file");
    expect(guard.reason).toContain("Do NOT call write_file again");

    const prompt = buildHighIqLocalSystemPrompt({
      localCwd: "C:\\demo",
      controlDeviceAuthorized: false,
      hasEnabledSkills: true,
      autoSubagentsEnabled: true,
    });
    expect(prompt).toContain("<=3 files/step");
    expect(prompt.length).toBeLessThan(2900);
  });

  it("BUG-S6: builds language-agnostic candidate slugs from tool targets and deduplicates pitfalls", () => {
    const dataDir = path.join(tmpDir, "learn-data");
    const skillsDir = path.join(tmpDir, "learn-skills");
    const rec = new TurnTraceRecorder({
      turnId: "b12-learn-1",
      conversationId: "b12-c1",
      workspaceScope: "workspace:b12",
      turnMode: "coding",
      userPrompt: "Bagus lanjutkan simpan aturan proyek untuk webhook relay",
      modelPrimary: "openai::gpt-5",
    });
    rec.recordTool({ name: "edit_file", ok: false, durationMs: 20, target: "src/relay.ts", error: "Target text cannot be empty." });
    rec.recordTool({ name: "edit_file", ok: false, durationMs: 20, target: "src/relay.ts", error: "Target text cannot be empty." });
    rec.recordTool({ name: "write_file", ok: true, durationMs: 30, target: "src/logger.ts" });
    rec.recordTool({ name: "edit_file", ok: true, durationMs: 25, target: "src/relay.ts" });
    rec.recordTool({ name: "run_verification", ok: true, durationMs: 120, target: "npm test" });
    const trace = rec.finalize({ outcome: "success", assistantChars: 240 });

    const out = reflectAndLearnFromTurn(trace, {
      userMessage: "Bagus lanjutkan simpan aturan proyek untuk webhook relay",
      assistantReply: "Added logger.ts and updated relay.ts with verified npm test.",
      baseDataDir: dataDir,
      skillsDir,
    });
    expect(out.distilledSkillName).toBeDefined();
    expect(out.distilledSkillName).toContain("relay");
    expect(out.distilledSkillName).not.toMatch(/bagus|lanjutkan|simpan|aturan|proyek/);

    const skillPath = path.join(skillsDir, ".candidates", out.distilledSkillName!, "SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    const md = fs.readFileSync(skillPath, "utf8");
    expect(md).toContain("status: candidate");
    expect((md.match(/Target text cannot be empty/g) ?? []).length).toBe(1);
  });

  it("/goal: parses objective, enforces 24-step cap contract, and checks completion sentinel", () => {
    expect(parseGoalCommand("fix login").invoked).toBe(false);
    const parsed = parseGoalCommand("/goal build and verify webhook SDK");
    expect(parsed.invoked).toBe(true);
    expect(parsed.objective).toBe("build and verify webhook SDK");
    expect(GOAL_MAX_STEPS).toBe(24);
    expect(GOAL_MAX_WALL_CLOCK_MS).toBe(20 * 60_000);

    const contract = buildGoalExecutionContract(parsed.objective);
    expect(contract).toContain('max_steps="24"');
    expect(contract).toContain(GOAL_COMPLETE_SENTINEL);
    expect(hasGoalCompletionSentinel(`Done ${GOAL_COMPLETE_SENTINEL}`)).toBe(true);
    expect(hasGoalCompletionSentinel("Still working")).toBe(false);
  });

  it("English UI: removes remaining Indonesian strings from updated UI components", () => {
    const root = process.cwd();
    const checks: Array<[string, RegExp]> = [
      ["components/app/automations-pane.tsx", /\b(Lakukan deep research|Cek git status|Cari perkembangan)\b/i],
      ["components/app/plan-approval-card.tsx", /\b(Bisa dibatalkan|Rencana disetujui|Setujui & Jalankan)\b/i],
      ["components/app/ui-reference-preview.tsx", /\b(Minta Bitter AI|Pilih Ini|>Pilih<)\b/i],
      ["components/app/visual-flow-canvas.tsx", /Gagal mengekspor SVG/i],
      ["lib/chat/tools/write-file-tool.ts", /Gagal (?:menulis|menyimpan) file/i],
    ];
    for (const [rel, forbidden] of checks) {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      expect(forbidden.test(text), `Unexpected Indonesian string in ${rel}`).toBe(false);
    }
  });
});
