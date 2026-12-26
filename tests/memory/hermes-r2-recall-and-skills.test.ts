import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildEpisodicMemoryPromptBlock,
  closeMemoryIndexDb,
  normalizeMemoryTopicKey,
  recallRelevantMemories,
  recordSkillOutcome,
  upsertEpisodicMemory,
} from "@/lib/memory-index";
import {
  archiveUnusefulSkills,
  getSkillHealthMaintenanceReport,
  listArchivedSkills,
  restoreArchivedSkill,
} from "@/lib/skills/maintenance";

describe("Hermes Round 2: precision recall (top 3-5) & skill telemetry auto-archive", () => {
  it("rejects single generic-word distractors (M24 'file', M26 'add') and caps recall at <= 5", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-hermes-r2-mem-"));
    try {
      const ws = "ws:repo-alpha-r2";
      upsertEpisodicMemory({
        scope: ws,
        category: "pitfall",
        topicKey: "win-lock",
        title: "Windows NSIS lock pitfall",
        content: "Stop locked child file processes before running silent NSIS installer.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });
      upsertEpisodicMemory({
        scope: ws,
        category: "fact",
        topicKey: "docker-registry",
        title: "Docker registry host",
        content: "Add docker tag pointing to registry.internal.local:5000 before push.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });

      expect(
        recallRelevantMemories("Write a file parser for CSV temperature readings", {
          workspaceScope: ws,
          baseDataDir: tmpDir,
        })
      ).toHaveLength(0);

      expect(
        recallRelevantMemories("Add two numbers in a JavaScript helper function", {
          workspaceScope: ws,
          baseDataDir: tmpDir,
        })
      ).toHaveLength(0);

      const domains = ["orders", "billing", "catalog", "webhooks", "sessions", "metrics", "profiles", "avatars", "exports"];
      for (let i = 0; i < domains.length; i++) {
        upsertEpisodicMemory({
          scope: ws,
          category: "fact",
          topicKey: normalizeMemoryTopicKey(`redis cache ${domains[i]}`),
          title: `Redis cache ${domains[i]}`,
          content: `Apply Redis cache TTL setting for ${domains[i]} endpoint responses.`,
          sourceKind: "user_confirmed",
          baseDataDir: tmpDir,
        });
      }
      const block = buildEpisodicMemoryPromptBlock(
        "What Redis cache TTL setting applies?",
        ws,
        tmpDir
      );
      expect(block.count).toBeLessThanOrEqual(5);
      expect(block.count).toBeGreaterThanOrEqual(3);
    } finally {
      closeMemoryIndexDb(tmpDir);
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows WAL delay
      }
    }
  });

  it("archives failing/stale learned-* skills only, supports restore, and blocks traversal", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-hermes-r2-skill-"));
    const dataDir = path.join(tmpRoot, "data");
    const skillsDir = path.join(tmpRoot, "skills");
    try {
      const mkSkill = (slug: string, mtimeMs: number) => {
        const d = path.join(skillsDir, slug);
        fs.mkdirSync(d, { recursive: true });
        const fp = path.join(d, "SKILL.md");
        fs.writeFileSync(fp, `---\nname: ${slug}\ndescription: test\n---\n# ${slug}\n`, "utf8");
        const t = new Date(mtimeMs);
        fs.utimesSync(fp, t, t);
      };

      const now = Date.now();
      mkSkill("learned-failing-one", now);
      mkSkill("learned-stale-unused", now - 45 * 24 * 60 * 60 * 1000);
      mkSkill("learned-healthy-one", now);
      mkSkill("user-custom-skill", now - 90 * 24 * 60 * 60 * 1000);

      // Fail learned-failing-one 3x -> autoDisabled
      for (let i = 0; i < 3; i++) {
        recordSkillOutcome({ skillName: "learned-failing-one", outcome: "failure", baseDataDir: dataDir });
      }
      recordSkillOutcome({ skillName: "learned-healthy-one", outcome: "success", baseDataDir: dataDir });

      const report = getSkillHealthMaintenanceReport({
        baseDataDir: dataDir,
        baseSkillsDir: skillsDir,
        maxIdleDays: 30,
        nowMs: now,
      });
      const candidateSlugs = report.archiveCandidates.map((c) => c.slug).sort();
      expect(candidateSlugs).toEqual(["learned-failing-one", "learned-stale-unused"]);

      const archivedRes = archiveUnusefulSkills({
        baseDataDir: dataDir,
        baseSkillsDir: skillsDir,
        maxIdleDays: 30,
        nowMs: now,
      });
      expect(archivedRes.archived.map((a) => a.slug).sort()).toEqual([
        "learned-failing-one",
        "learned-stale-unused",
      ]);
      expect(fs.existsSync(path.join(skillsDir, "learned-healthy-one"))).toBe(true);
      expect(fs.existsSync(path.join(skillsDir, "user-custom-skill"))).toBe(true);
      expect(listArchivedSkills(skillsDir)).toHaveLength(2);

      // Restore works cleanly
      expect(restoreArchivedSkill("learned-stale-unused", skillsDir).ok).toBe(true);
      expect(fs.existsSync(path.join(skillsDir, "learned-stale-unused"))).toBe(true);

      // Traversal blocked
      expect(restoreArchivedSkill("../escape", skillsDir).ok).toBe(false);
    } finally {
      closeMemoryIndexDb(dataDir);
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // Ignore Windows WAL delay
      }
    }
  });
});
