import fs from "node:fs";
import path from "node:path";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { getSuppressedSkillNames } from "@/lib/memory-index";
import { recallRelevantMemories } from "@/lib/memory-index";
import { recordSkillOutcome } from "@/lib/memory-index";
import { detectUserCorrection } from "@/lib/self-learning";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildLearningCases({ tmpDataDir, tmpSkillsDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-LRN-01",
      pillar: "Self-Learning & Skills",
      name: "detectUserCorrection captures Indonesian & English user corrections accurately",
      run: () => {
        const id1 = detectUserCorrection("langsung fix ke akar nya jangan di tambal tambal");
        const id2 = detectUserCorrection("jangan pakai console.log untuk production logging");
        const en1 = detectUserCorrection("Wrong, use Vitest instead of Jest for unit tests");
        return Boolean(id1 && id2 && en1);
      },
    },
    {
      id: "AR-LRN-02",
      pillar: "Self-Learning & Skills",
      name: "Closed-loop reflector autonomously distills a verified SKILL.md from a self-recovered complex turn",
      run: () => {
        const rec = new TurnTraceRecorder({
          turnId: "arena-self-learn-1",
          conversationId: "arena-conv-2",
          workspaceScope: "workspace:bitter",
          turnMode: "coding",
          userPrompt: "Fix Next.js standalone build sqlite bundle error",
          modelPrimary: "antigravity::gemini-4-hydrogen-high",
        });
        rec.recordTool({ name: "run_command", ok: false, durationMs: 400, error: "webpack failed on node:sqlite" });
        rec.recordTool({ name: "edit_file", ok: true, durationMs: 60, target: "lib/memory-index.ts" });
        rec.recordTool({ name: "run_command", ok: true, durationMs: 900, target: "npx tsc --noEmit" });
        rec.recordTool({ name: "run_verification", ok: true, durationMs: 1200, target: "npm test" });
        const trace = rec.finalize({ outcome: "success", assistantChars: 800 });

        const out = reflectAndLearnFromTurn(trace, {
          userMessage: "Fix Next.js standalone build sqlite bundle error",
          assistantReply: "Fixed webpack bundling for built-in node:sqlite using createRequire dynamic specifier and verified with tsc + npm test.",
          baseDataDir: tmpDataDir,
          skillsDir: tmpSkillsDir,
        });
        const candidateSkillFile = out.distilledSkillName
          ? path.join(tmpSkillsDir, ".candidates", out.distilledSkillName, "SKILL.md")
          : "";
        const activeSkillFile = out.distilledSkillName
          ? path.join(tmpSkillsDir, out.distilledSkillName, "SKILL.md")
          : "";
        return (
          out.episodeIndexed &&
          out.lessonRecorded &&
          Boolean(out.distilledSkillName) &&
          fs.existsSync(candidateSkillFile) &&
          fs.readFileSync(candidateSkillFile, "utf8").includes("status: candidate") &&
          !fs.existsSync(activeSkillFile)
        );
      },
    },
    {
      id: "AR-LRN-03",
      pillar: "Self-Learning & Skills",
      name: "Skill telemetry auto-suppresses chronically failing skill (3 failures) and recovers on success",
      run: () => {
        for (let i = 0;i < 3;i++) {
          recordSkillOutcome({
            skillName: "flaky-test-skill",
            outcome: "failure",
            durationMs: 500,
            error: "timeout",
            baseDataDir: tmpDataDir,
          });
        }
        const suppressedAfter3 = getSuppressedSkillNames(tmpDataDir).has("flaky-test-skill");
        recordSkillOutcome({
          skillName: "flaky-test-skill",
          outcome: "success",
          durationMs: 200,
          baseDataDir: tmpDataDir,
        });
        const clearedAfterSuccess = !getSuppressedSkillNames(tmpDataDir).has("flaky-test-skill");
        return suppressedAfter3 && clearedAfterSuccess;
      },
    },
    {
      id: "AR-LRN-04",
      pillar: "Self-Learning & Skills",
      name: "User correction recorded during reflection is immediately recalled on next related query",
      run: () => {
        const rec = new TurnTraceRecorder({
          turnId: "arena-corr-1",
          conversationId: "arena-conv-3",
          workspaceScope: "global",
          turnMode: "general",
          userPrompt: "jangan pakai mock data palsu di dashboard analytics",
          modelPrimary: "antigravity::gemini-4-hydrogen-high",
        });
        const trace = rec.finalize({ outcome: "success", assistantChars: 200 });
        const out = reflectAndLearnFromTurn(trace, {
          userMessage: "jangan pakai mock data palsu di dashboard analytics",
          assistantReply: "Siap, dashboard analytics akan selalu memakai data real.",
          baseDataDir: tmpDataDir,
          skillsDir: tmpSkillsDir,
        });
        const hits = recallRelevantMemories("dashboard analytics data", {
          limit: 5,
          baseDataDir: tmpDataDir,
        });
        return out.correctionSaved && hits.some((h) => h.content.includes("mock data palsu"));
      },
    },
  ];
}
