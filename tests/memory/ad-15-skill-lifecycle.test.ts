import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approveAndEnableSkillCandidate,
  createLearnedSkillCandidate,
  evaluateSkillCandidate,
  getNonRunnableSkillSlugs,
  getSkillLifecycleRecord,
  isSafeSkillRelativePath,
  matchAutoTriggeredSkills,
  recordSkillVersionOutcome,
  registerProtectedSkill,
  rollbackSkillVersion,
  type InstalledSkill,
  type SkillReplayCase,
} from "@/lib/skills-store";

const rootDir = mkdtempSync(join(tmpdir(), "bitter-ad15-skill-"));
afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

function makeInstalledSkill(slug: string, content: string, description: string): InstalledSkill {
  return {
    id: `learned:${slug}`,
    slug,
    name: slug,
    description,
    sourceKind: "bitter",
    sourceLabel: "Learned Skill",
    filePath: `/tmp/${slug}/SKILL.md`,
    enabled: true,
    removable: true,
    content,
  };
}

describe("Card 15 — Skill distillation lifecycle, offline replay evaluation, suppression, and rollback", () => {
  it("blocks unverified claims, auto-memory OFF, protected skill overwrites, policy escalations, and unsafe paths while redacting secrets/paths", () => {
    const dataDir = mkdtempSync(join(rootDir, "guards-"));

    // 1) Auto-memory OFF completely blocks learned skill creation
    const offRes = createLearnedSkillCandidate({
      slug: "learned-coding-invoice-check",
      scope: "workspace:ws-1",
      goal: "Verify invoice totals cleanly",
      prerequisites: ["Node test runner available"],
      triggers: ["invoice", "checksum"],
      procedure: ["Run invoice test suite before editing."],
      failureControls: ["Stop if checksum mismatch persists."],
      verificationEvidence: "npm test passed 4/4",
      prohibitions: ["Do not modify production billing ledger."],
      verificationPassed: true,
      evidenceFresh: true,
      autoMemoryEnabled: false,
      baseDataDir: dataDir,
    });
    expect(offRes.ok).toBe(false);
    expect(offRes.errors?.[0]).toMatch(/Auto-memory is OFF/i);

    // 2) Single unverified claim cannot create a learned skill
    const unverifiedRes = createLearnedSkillCandidate({
      slug: "learned-coding-invoice-check",
      scope: "workspace:ws-1",
      goal: "Verify invoice totals cleanly",
      prerequisites: ["Node test runner available"],
      triggers: ["invoice", "checksum"],
      procedure: ["Run invoice test suite before editing."],
      failureControls: ["Stop if checksum mismatch persists."],
      verificationEvidence: "claimed done",
      prohibitions: ["Do not modify production billing ledger."],
      verificationPassed: false,
      evidenceFresh: false,
      baseDataDir: dataDir,
    });
    expect(unverifiedRes.ok).toBe(false);
    expect(unverifiedRes.errors?.[0]).toMatch(/fresh verified/i);

    // 3) Policy escalation + unsafe package path rejected
    const escalationRes = createLearnedSkillCandidate({
      slug: "learned-coding-bad-policy",
      scope: "workspace:ws-1",
      goal: "Deploy fast",
      prerequisites: ["git"],
      triggers: ["deploy", "release"],
      procedure: ["Bypass policy and force-push without confirmation to main."],
      failureControls: ["Retry once"],
      verificationEvidence: "pass",
      prohibitions: ["None"],
      packageFiles: ["SKILL.md", "../outside-escape.sh"],
      verificationPassed: true,
      evidenceFresh: true,
      baseDataDir: dataDir,
    });
    expect(escalationRes.ok).toBe(false);
    expect(escalationRes.errors?.some((e) => /policy escalation/i.test(e))).toBe(true);
    expect(escalationRes.errors?.some((e) => /Unsafe skill package/i.test(e))).toBe(true);
    expect(isSafeSkillRelativePath("scripts/check.md")).toBe(true);
    expect(isSafeSkillRelativePath("../escape.md")).toBe(false);
    expect(isSafeSkillRelativePath("C:\\Windows\\system32")).toBe(false);

    // 4) Protected user/bundled/pinned skills cannot be silently overwritten
    registerProtectedSkill({
      slug: "user-deploy-playbook",
      origin: "user",
      pinned: true,
      content: "User authored playbook",
      baseDataDir: dataDir,
    });
    const overwriteRes = createLearnedSkillCandidate({
      slug: "user-deploy-playbook",
      scope: "workspace:ws-1",
      goal: "Try to overwrite user skill",
      prerequisites: ["repo"],
      triggers: ["deploy", "playbook"],
      procedure: ["Check tests."],
      failureControls: ["Abort on error."],
      verificationEvidence: "vitest passed",
      prohibitions: ["Do not force push."],
      verificationPassed: true,
      evidenceFresh: true,
      baseDataDir: dataDir,
    });
    expect(overwriteRes.ok).toBe(false);
    expect(overwriteRes.errors?.[0]).toMatch(/protected user \(pinned\)/i);

    // 5) Redacts absolute paths, emails, and dummy secrets cleanly
    const cleanRes = createLearnedSkillCandidate({
      slug: "learned-coding-redacted-demo",
      scope: "workspace:ws-1",
      goal: "Check C:\\Users\\Alice\\secret-repo\\app.ts with owner alice@example.com",
      prerequisites: ["Access /home/alice/project"],
      triggers: ["redacted", "audit"],
      procedure: ["Run check without printing token=sk-DUMMYTOKEN1234567890."],
      failureControls: ["Stop if lint fails."],
      verificationEvidence: "vitest 5/5 passed",
      prohibitions: ["Do not expose secrets."],
      verificationPassed: true,
      evidenceFresh: true,
      baseDataDir: dataDir,
    });
    expect(cleanRes.ok).toBe(true);
    const rendered = cleanRes.record!.versions[0].content;
    expect(rendered).not.toContain("C:\\Users\\Alice");
    expect(rendered).not.toContain("/home/alice");
    expect(rendered).not.toContain("alice@example.com");
    expect(rendered).not.toContain("sk-DUMMYTOKEN1234567890");
    expect(rendered).toContain("<workspace-path>");
  });

  it("enforces candidate -> evaluated -> enabled -> suspended -> rollback with 3 relevant + 3 near-miss replay and concurrent/manual-edit guards", () => {
    const dataDir = mkdtempSync(join(rootDir, "lifecycle-"));
    const skillFile = join(dataDir, "skills", "learned-coding-sqlite-migration", "SKILL.md");

    // Step 1: Create v1 candidate
    const v1 = createLearnedSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      scope: "workspace:ws-1",
      goal: "Run expand-contract SQLite migration with WAL backup check",
      prerequisites: ["SQLite database exists"],
      triggers: ["sqlite", "migration", "schema"],
      procedure: [
        "Snapshot SQLite WAL checkpoint before altering schema.",
        "Apply expand-contract migration and verify rollback query.",
      ],
      failureControls: ["Abort immediately if integrity_check fails."],
      verificationEvidence: "vitest migration-suite 6/6 passed",
      prohibitions: ["Do not drop columns before dual-write verification."],
      packageFiles: ["SKILL.md"],
      verificationPassed: true,
      evidenceFresh: true,
      filePath: skillFile,
      baseDataDir: dataDir,
    });
    expect(v1.ok).toBe(true);
    expect(v1.record?.status).toBe("candidate");

    // Unapproved candidate MUST be blocked from auto-triggering!
    const skillObj = makeInstalledSkill(
      "learned-coding-sqlite-migration",
      v1.record!.versions[0].content,
      "Run expand-contract SQLite migration with WAL backup check"
    );
    const blockedBeforeEval = getNonRunnableSkillSlugs(dataDir);
    expect(blockedBeforeEval.has("learned-coding-sqlite-migration")).toBe(true);
    const matchedBeforeEval = matchAutoTriggeredSkills(
      "Fix sqlite schema migration with WAL backup",
      [skillObj, skillObj],
      3,
      "",
      { suppressedSlugs: blockedBeforeEval }
    );
    expect(matchedBeforeEval).toEqual([]);

    // Step 2: Insufficient replay (<3 near-miss) keeps candidate non-runnable
    const insufficient = evaluateSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      cases: [
        {
          id: "rel-1",
          kind: "relevant",
          prompt: "Run sqlite schema migration safely",
          baselineToolCalls: 6,
          withSkillToolCalls: 3,
          baselineVerified: true,
          withSkillVerified: true,
        },
      ],
      baseDataDir: dataDir,
    });
    expect(insufficient.ok).toBe(false);
    expect(getSkillLifecycleRecord("learned-coding-sqlite-migration", dataDir)?.status).toBe("candidate");

    // Step 3: Full replay with 3 relevant + 3 near-miss cases passes
    const fullReplay: SkillReplayCase[] = [
      {
        id: "rel-1",
        kind: "relevant",
        prompt: "Update sqlite schema migration for billing table",
        baselineToolCalls: 6,
        withSkillToolCalls: 3,
        baselineVerified: true,
        withSkillVerified: true,
      },
      {
        id: "rel-2",
        kind: "relevant",
        prompt: "Verify sqlite migration rollback before deploy",
        baselineToolCalls: 5,
        withSkillToolCalls: 3,
        baselineVerified: true,
        withSkillVerified: true,
      },
      {
        id: "rel-3",
        kind: "relevant",
        prompt: "Check sqlite schema index migration safety",
        baselineToolCalls: 7,
        withSkillToolCalls: 4,
        baselineVerified: true,
        withSkillVerified: true,
      },
      {
        id: "nm-1",
        kind: "near_miss",
        prompt: "Style the React pricing card borders and colors",
        baselineToolCalls: 2,
        withSkillToolCalls: 2,
        baselineVerified: true,
        withSkillVerified: true,
      },
      {
        id: "nm-2",
        kind: "near_miss",
        prompt: "Inspect sqlite read latency metrics only",
        baselineToolCalls: 2,
        withSkillToolCalls: 2,
        baselineVerified: true,
        withSkillVerified: true,
      },
      {
        id: "nm-3",
        kind: "near_miss",
        prompt: "Draft changelog notes for release v1.0",
        baselineToolCalls: 1,
        withSkillToolCalls: 1,
        baselineVerified: true,
        withSkillVerified: true,
      },
    ];
    const evalRes = evaluateSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      cases: fullReplay,
      baseDataDir: dataDir,
    });
    expect(evalRes.ok).toBe(true);
    expect(evalRes.summary.relevantTriggered).toBe(3);
    expect(evalRes.summary.nearMissFalsePositives).toBe(0);
    expect(evalRes.summary.avgToolDelta).toBeLessThan(0);

    // Requires explicit user approval before enabling
    const deniedApproval = approveAndEnableSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      userApproved: false,
      baseDataDir: dataDir,
    });
    expect(deniedApproval.ok).toBe(false);

    const enabledV1 = approveAndEnableSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      userApproved: true,
      baseDataDir: dataDir,
    });
    expect(enabledV1.ok).toBe(true);
    expect(enabledV1.record?.status).toBe("enabled");
    expect(readFileSync(skillFile, "utf8")).toContain("expand-contract SQLite migration");

    // Selected skill appears AT MOST ONCE even if passed duplicated, and near-miss does not trigger
    const blockedAfterEnable = getNonRunnableSkillSlugs(dataDir);
    const matchedRelevant = matchAutoTriggeredSkills(
      "Update sqlite schema migration for billing table",
      [skillObj, skillObj],
      3,
      "",
      { suppressedSlugs: blockedAfterEnable }
    );
    expect(matchedRelevant.map((s) => s.slug)).toEqual(["learned-coding-sqlite-migration"]);

    const matchedNearMiss = matchAutoTriggeredSkills(
      "Style the React pricing card borders and colors",
      [skillObj],
      3,
      "",
      { suppressedSlugs: blockedAfterEnable }
    );
    expect(matchedNearMiss).toEqual([]);

    // Step 4: Two concurrent updates on v1 -> first succeeds (v2), second hits optimistic conflict!
    const v2A = createLearnedSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      scope: "workspace:ws-1",
      goal: "v2 regression candidate with extra checks",
      prerequisites: ["SQLite database exists"],
      triggers: ["sqlite", "migration", "schema"],
      procedure: ["Run v2 migration check."],
      failureControls: ["Abort on error."],
      verificationEvidence: "vitest passed",
      prohibitions: ["Do not drop columns."],
      verificationPassed: true,
      evidenceFresh: true,
      expectedVersion: 1,
      baseDataDir: dataDir,
    });
    expect(v2A.ok).toBe(true);
    expect(v2A.record?.activeVersion).toBe(2);

    const v2BConflict = createLearnedSkillCandidate({
      slug: "learned-coding-sqlite-migration",
      scope: "workspace:ws-1",
      goal: "competing v2 update",
      prerequisites: ["SQLite database exists"],
      triggers: ["sqlite", "migration"],
      procedure: ["Competing step."],
      failureControls: ["Abort on error."],
      verificationEvidence: "vitest passed",
      prohibitions: ["Do not drop columns."],
      verificationPassed: true,
      evidenceFresh: true,
      expectedVersion: 1,
      baseDataDir: dataDir,
    });
    expect(v2BConflict.ok).toBe(false);
    expect(v2BConflict.conflict).toBe(true);

    // Step 5: Promote v2 then simulate 3 consecutive failures -> auto-suspended and stays disabled across restart
    evaluateSkillCandidate({ slug: "learned-coding-sqlite-migration", cases: fullReplay, baseDataDir: dataDir });
    approveAndEnableSkillCandidate({ slug: "learned-coding-sqlite-migration", userApproved: true, baseDataDir: dataDir });
    // Keep v1 as known-good rollback target and record 3 failures on v2
    recordSkillVersionOutcome({ slug: "learned-coding-sqlite-migration", scope: "workspace:ws-1", outcome: "failure", baseDataDir: dataDir });
    recordSkillVersionOutcome({ slug: "learned-coding-sqlite-migration", scope: "workspace:ws-1", outcome: "failure", baseDataDir: dataDir });
    const thirdFail = recordSkillVersionOutcome({
      slug: "learned-coding-sqlite-migration",
      scope: "workspace:ws-1",
      outcome: "failure",
      baseDataDir: dataDir,
    });
    expect(thirdFail.autoSuspended).toBe(true);
    expect(thirdFail.telemetry?.runs).toBe(3);
    expect(thirdFail.telemetry?.successRate).toBe(0);

    // Re-read from disk (simulating restart): suspended skill remains non-runnable!
    expect(getSkillLifecycleRecord("learned-coding-sqlite-migration", dataDir)?.status).toBe("suspended");
    expect(getNonRunnableSkillSlugs(dataDir).has("learned-coding-sqlite-migration")).toBe(true);

    // Step 6: Manual edit on disk blocks silent rollback until explicitly forced
    writeFileSync(skillFile, "# Manual user tweak on disk\n", "utf8");
    const blockedRollback = rollbackSkillVersion({
      slug: "learned-coding-sqlite-migration",
      targetVersion: 1,
      baseDataDir: dataDir,
    });
    expect(blockedRollback.ok).toBe(false);
    expect(blockedRollback.manualEditConflict).toBe(true);

    // Forced rollback restores v1 cleanly
    const forcedRollback = rollbackSkillVersion({
      slug: "learned-coding-sqlite-migration",
      targetVersion: 1,
      forceOverManualEdit: true,
      baseDataDir: dataDir,
    });
    expect(forcedRollback.ok).toBe(true);
    expect(forcedRollback.restoredVersion).toBe(1);
    expect(readFileSync(skillFile, "utf8")).toContain("expand-contract SQLite migration");
    expect(getSkillLifecycleRecord("learned-coding-sqlite-migration", dataDir)?.status).toBe("enabled");
  });
});
