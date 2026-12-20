import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempRoots: string[] = [];
let activeRoot = "";

vi.mock("@/lib/mcp-store", () => ({
  getBitterDataDir: () => activeRoot,
}));

import { installSkillFromGitHub } from "@/lib/skills/installer";

function setupTempRoot(): string {
  activeRoot = mkdtempSync(join(tmpdir(), "bitter-skill-inst-"));
  tempRoots.push(activeRoot);
  return activeRoot;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

function mockGitHubFetch(routes: Record<string, string | object>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const hit = routes[url];
    if (hit === undefined) {
      return new Response("Not Found", { status: 404 });
    }
    const body = typeof hit === "string" ? hit : JSON.stringify(hit);
    return new Response(body, { status: 200 });
  });
}

const NESTED_TREE = {
  tree: [
    { path: "README.md", type: "blob" },
    { path: ".changeset/perfect-docs-skill.md", type: "blob" },
    { path: "skills/engineering/tdd/SKILL.md", type: "blob" },
    { path: "skills/productivity/grill-me/SKILL.md", type: "blob" },
    { path: "skills/productivity/teach/SKILL.md", type: "blob" },
  ],
};

const GRILL_ME_MD = `---
name: grill-me
description: Interview the user relentlessly about a plan or design.
---

Ask clarifying questions one by one until every branch is resolved.
`;

const TDD_MD = `---
name: tdd
description: Test-driven development workflow.
---

Write a failing test first, then make it pass.
`;

const TEACH_MD = `---
name: teach
description: Explain concepts clearly.
---

Teach step by step.
`;

const REPO_INDEX_README = `# Skills For Real Engineers
[![skills.sh](https://skills.sh/b/mattpocock/skills)](https://skills.sh/mattpocock/skills)
\`\`\`bash
claude plugin install mattpocock-skills@claude-plugins-official
\`\`\`
`;

it("installs all nested SKILL.md entries from a multi-category repo without saving README as a fake skill", async () => {
  const root = setupTempRoot();
  mockGitHubFetch({
    "https://api.github.com/repos/mattpocock/skills/git/trees/main?recursive=1": NESTED_TREE,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/tdd/SKILL.md": TDD_MD,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/productivity/grill-me/SKILL.md": GRILL_ME_MD,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/productivity/teach/SKILL.md": TEACH_MD,
    "https://raw.githubusercontent.com/mattpocock/skills/main/README.md": REPO_INDEX_README,
  });

  const res = await installSkillFromGitHub({ sourceUrl: "https://github.com/mattpocock/skills" });
  expect(res.error).toBeUndefined();
  expect(res.installed.map((s) => s.slug).sort()).toEqual(["grill-me", "tdd", "teach"]);
  expect(existsSync(join(root, "skills", "grill-me", "SKILL.md"))).toBe(true);
  expect(readFileSync(join(root, "skills", "grill-me", "SKILL.md"), "utf8")).toContain("Interview the user");
  expect(existsSync(join(root, "skills", "skills", "SKILL.md"))).toBe(false);
});

it("resolves owner/repo/skill-slug shorthand to a deeply nested SKILL.md", async () => {
  const root = setupTempRoot();
  mockGitHubFetch({
    "https://api.github.com/repos/mattpocock/skills/git/trees/main?recursive=1": NESTED_TREE,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/productivity/grill-me/SKILL.md": GRILL_ME_MD,
  });

  const res = await installSkillFromGitHub({ sourceUrl: "mattpocock/skills/grill-me" });
  expect(res.error).toBeUndefined();
  expect(res.installed.map((s) => s.slug)).toEqual(["grill-me"]);
  expect(existsSync(join(root, "skills", "grill-me", "SKILL.md"))).toBe(true);
  expect(existsSync(join(root, "skills", "tdd", "SKILL.md"))).toBe(false);
});

it("installs only the targeted category subtree for GitHub tree URLs", async () => {
  setupTempRoot();
  mockGitHubFetch({
    "https://api.github.com/repos/mattpocock/skills/git/trees/main?recursive=1": NESTED_TREE,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/productivity/grill-me/SKILL.md": GRILL_ME_MD,
    "https://raw.githubusercontent.com/mattpocock/skills/main/skills/productivity/teach/SKILL.md": TEACH_MD,
  });

  const res = await installSkillFromGitHub({
    sourceUrl: "https://github.com/mattpocock/skills/tree/main/skills/productivity",
  });
  expect(res.error).toBeUndefined();
  expect(res.installed.map((s) => s.slug).sort()).toEqual(["grill-me", "teach"]);
});

it("rejects missing subpaths and repo-index README stubs instead of installing broken stubs", async () => {
  const root = setupTempRoot();
  mockGitHubFetch({
    "https://api.github.com/repos/mattpocock/skills/git/trees/main?recursive=1": NESTED_TREE,
    "https://raw.githubusercontent.com/mattpocock/skills/main/README.md": REPO_INDEX_README,
    "https://api.github.com/repos/demo/only-readme/git/trees/main?recursive=1": {
      tree: [{ path: "README.md", type: "blob" }],
    },
    "https://raw.githubusercontent.com/demo/only-readme/main/README.md": REPO_INDEX_README,
  });

  const missing = await installSkillFromGitHub({ sourceUrl: "mattpocock/skills/nonexistent-skill" });
  expect(missing.installed).toEqual([]);
  expect(missing.error).toMatch(/No SKILL\.md found/i);

  const readmeOnly = await installSkillFromGitHub({ sourceUrl: "demo/only-readme" });
  expect(readmeOnly.installed).toEqual([]);
  expect(readmeOnly.error).toMatch(/No SKILL\.md found/i);
  expect(existsSync(join(root, "skills", "only-readme"))).toBe(false);
});
