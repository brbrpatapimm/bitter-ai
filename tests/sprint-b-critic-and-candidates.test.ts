import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAdversarialCriticResponse } from "@/lib/adversarial-critic";
import {
  deleteSkillCandidateDir,
  isValidCandidateSlug,
  listSkillCandidates,
  promoteSkillCandidateDir,
} from "@/lib/skills/candidates";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sprint-b-"));

afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows temp cleanup tolerance
  }
});

describe("Sprint B: Spec-aware Adversarial Critic & candidate skill lifecycle", () => {
  it("drops spec-contradicting absolute path demands, speculative nitpicks, and ungrounded unknown findings", () => {
    const raw = JSON.stringify({
      verdict: "issues_found",
      criticalIssues: [
        {
          file: "multi/summary.json",
          line: 2,
          severity: "high",
          issue: "summary.json stores relative filenames instead of absolute paths.",
          fix: "Store full file paths for every entry.",
          evidence: "\"files\": [\"step1.txt\"]",
        },
        {
          file: "unknown",
          severity: "high",
          issue: "Consider adding extra logging for better readability.",
          fix: "You might want to add debug logs.",
        },
        {
          file: "src/auth.ts",
          line: 42,
          severity: "critical",
          issue: "Session token comparison bypasses timing-safe check and accepts undefined tokens.",
          fix: "Return false immediately when token is undefined and use timingSafeEqual.",
          evidence: "if (reqToken == storedToken) return true;",
        },
      ],
    });

    const parsed = parseAdversarialCriticResponse(raw, {
      userRequest: "Create summary.json listing all 4 filenames and verify contents match.",
    });

    expect(parsed.verdict).toBe("issues_found");
    expect(parsed.criticalIssues).toHaveLength(1);
    expect(parsed.criticalIssues[0]?.file).toBe("src/auth.ts");
    expect(parsed.criticalIssues[0]?.evidence).toBe("if (reqToken == storedToken) return true;");
  });

  it("lists, safely promotes, and deletes .candidates skills with path-traversal guards", () => {
    const skillsDir = path.join(tmpDir, "skills");
    const candDir = path.join(skillsDir, ".candidates", "learned-coding-relay-retry");
    fs.mkdirSync(candDir, { recursive: true });
    fs.writeFileSync(
      path.join(candDir, "SKILL.md"),
      [
        "---",
        "name: learned-coding-relay-retry",
        "description: Retry relay webhooks safely",
        "status: candidate",
        "triggers: [relay, webhook, retry]",
        "---",
        "",
        "Verify exit code 0 before finalizing.",
      ].join("\n"),
      "utf8"
    );

    expect(isValidCandidateSlug("learned-coding-relay-retry")).toBe(true);
    expect(isValidCandidateSlug("../escape")).toBe(false);
    expect(isValidCandidateSlug("foo/bar")).toBe(false);

    const listed = listSkillCandidates(skillsDir);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.slug).toBe("learned-coding-relay-retry");
    expect(listed[0]?.triggers).toEqual(["relay", "webhook", "retry"]);
    expect(listed[0]?.status).toBe("candidate");

    const promoted = promoteSkillCandidateDir("learned-coding-relay-retry", skillsDir);
    expect(promoted.ok).toBe(true);
    const activeSkillPath = path.join(skillsDir, "learned-coding-relay-retry", "SKILL.md");
    expect(fs.existsSync(activeSkillPath)).toBe(true);
    expect(fs.readFileSync(activeSkillPath, "utf8")).toContain("status: active");
    expect(listSkillCandidates(skillsDir)).toHaveLength(0);

    // Delete flow
    const cand2Dir = path.join(skillsDir, ".candidates", "learned-coding-temp");
    fs.mkdirSync(cand2Dir, { recursive: true });
    fs.writeFileSync(path.join(cand2Dir, "SKILL.md"), "---\nname: temp\nstatus: candidate\n---\n", "utf8");
    expect(listSkillCandidates(skillsDir)).toHaveLength(1);
    expect(deleteSkillCandidateDir("learned-coding-temp", skillsDir).ok).toBe(true);
    expect(listSkillCandidates(skillsDir)).toHaveLength(0);
    expect(deleteSkillCandidateDir("../secret", skillsDir).ok).toBe(false);
  });
});
