import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { matchAutoTriggeredSkills } from "@/lib/skills/matcher";
import type { InstalledSkill } from "@/lib/skills/types";

describe("QA Round 3 security, BOM, and modularity regressions", () => {
  it("R3-BUG-01..03: checkpoints, review-undo, and core workforce routes reject sensitive host config dirs", () => {
    const root = process.cwd();
    const guard = fs.readFileSync(path.join(root, "lib/workforce/workspace-guard.ts"), "utf8");
    expect(guard).toContain("isSensitiveHostConfigDir");
    expect(guard).toContain("status: 403");

    for (const rel of [
      "app/api/checkpoints/route.ts",
      "app/api/checkpoints/review-undo/route.ts",
    ]) {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      expect(text, `Missing sensitive-dir guard in ${rel}`).toMatch(
        /isSensitiveHostConfigDir|rejectSensitiveWorkspaceRoot/
      );
    }

    for (const rel of [
      "app/api/workforce/profiles/route.ts",
      "app/api/workforce/board/route.ts",
      "app/api/workforce/routines/route.ts",
      "app/api/workforce/handoffs/route.ts",
      "app/api/workforce/worker/route.ts",
      "app/api/workforce/messages/route.ts",
      "app/api/workforce/inbox/route.ts",
    ]) {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      expect(text, `Missing rejectSensitiveWorkspaceRoot in ${rel}`).toContain(
        "rejectSensitiveWorkspaceRoot"
      );
    }
  });

  it("R3-BUG-04..06: core stores use readJsonFileSync and atomic writes where mutated", () => {
    const root = process.cwd();
    for (const rel of [
      "lib/local-sessions.ts",
      "lib/mcp-store.ts",
      "lib/search-keys.ts",
      "lib/mcp-server/send-prompt.ts",
      "lib/llm/gateway.ts",
    ]) {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      expect(text, `Missing readJsonFileSync in ${rel}`).toContain("readJsonFileSync");
    }
    expect(fs.readFileSync(path.join(root, "lib/mcp-store.ts"), "utf8")).toContain(
      "writeFileAtomicSync"
    );
    expect(fs.readFileSync(path.join(root, "lib/local-sessions.ts"), "utf8")).toContain(
      "writeFileAtomicSync"
    );
    expect(
      fs.readFileSync(path.join(root, "lib/memory/workspace-identity.ts"), "utf8")
    ).toContain("replace(/^\\uFEFF/, \"\")");
  });

  it("R3-BUG-09: modularized matcher.ts stays under 300 lines and preserves skill precision gate", () => {
    const root = process.cwd();
    const matcherLines = fs
      .readFileSync(path.join(root, "lib/skills/matcher.ts"), "utf8")
      .split(/\r?\n/).length;
    expect(matcherLines).toBeLessThan(300);

    const skills: InstalledSkill[] = [
      {
        id: "user:type",
        slug: "type",
        name: "taste-style-type",
        description: "Use for type directions in Taste Skill and pages led by lettering.",
        sourceKind: "bitter",
        sourceLabel: "Bitter AI",
        removable: true,
        filePath: "skills/type/SKILL.md",
        enabled: true,
        content: "# Typography",
      },
    ];
    const hits = matchAutoTriggeredSkills('Create ESM package with "type": "module"', skills, 3, "", {
      turnMode: "coding",
    });
    expect(hits).toEqual([]);
  });
});
