import { test } from "vitest";
import * as browserCdp from "@/lib/browser-cdp";
import * as localFs from "@/lib/local-fs";
import * as models from "@/lib/models";
import * as skillsStore from "@/lib/skills-store";
import * as webTools from "@/lib/web-tools";
import assert from "node:assert/strict";

test("regressions: browser-cdp, web-tools, skills-store, local-fs, and models", () => {
  assert.equal(browserCdp.isMatchingChatHeader("Budi Santoso", "budi santoso"), true);
  const ranked = browserCdp.rankFuzzyContactMatches("budi", [
    { name: "Budi Santoso", section: "chat" },
    { name: "Andi Wijaya", section: "chat" },
  ]);
  assert.equal(ranked.selected?.name, "Budi Santoso");

  assert.equal(
    webTools.isResultSetRelevant("typescript zod validation", [
      {
        title: "TypeScript schema validation with Zod",
        url: "https://zod.dev",
        snippet: "TypeScript first schema declaration and validation library.",
        source: "web",
      },
    ]),
    true
  );

  const parsedSkill = skillsStore.parseSkillMarkdown(
    [
      "---",
      "name: test-skill",
      "description: >-",
      "  Multi-line folded description",
      "  preserved cleanly.",
      "---",
      "# Skill Body",
    ].join("\n"),
    "fallback"
  );
  assert.equal(parsedSkill.name, "test-skill");
  assert.ok(parsedSkill.description.includes("Multi-line folded description"));

  const normalizedPs = localFs.normalizeWindowsPowerShellCommand("git status 2>/dev/null | head -n 5");
  assert.ok(normalizedPs.includes("2>$null"));
  assert.ok(normalizedPs.includes("Select-Object -First 5"));

  assert.ok(localFs.detectUnsupportedBashInWindows("dir C:\\Windows /s /b"));

  const chain = models.resolveModelChain("smartest", [
    { id: "deepseek-r1", name: "DeepSeek R1", available: true, executionStatus: "ready" },
  ]);
  assert.ok(chain.includes("deepseek-r1"));
});
