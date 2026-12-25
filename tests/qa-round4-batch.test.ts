import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";

describe("QA Round 4 full workforce guard coverage, BOM sweep, and XML stress checks", () => {
  it("R4-BUG-01..06: every workforce API route enforces rejectSensitiveWorkspaceRoot", () => {
    const root = process.cwd();
    const workforceDir = path.join(root, "app/api/workforce");
    const routeFiles = fs
      .readdirSync(workforceDir, { recursive: true })
      .map((f) => String(f))
      .filter((f) => f.endsWith("route.ts"));
    expect(routeFiles.length).toBeGreaterThanOrEqual(13);
    for (const rel of routeFiles) {
      const content = fs.readFileSync(path.join(workforceDir, rel), "utf8");
      expect(content, `Missing rejectSensitiveWorkspaceRoot in app/api/workforce/${rel}`).toContain(
        "rejectSensitiveWorkspaceRoot"
      );
    }
  });

  it("R4-BUG-07..15: migration, provider, testing, workforce, and workflow JSON reads strip UTF-8 BOM", () => {
    const root = process.cwd();
    const files = [
      "lib/migration/scope-migration.ts",
      "lib/migration/startup-preflight.ts",
      "lib/providers/cli-env.ts",
      "lib/providers/codex-desktop.ts",
      "lib/providers/local-import.ts",
      "lib/testing/impact-verification.ts",
      "lib/testing/journey-evidence.ts",
      "lib/workforce/native-resident-lifecycle.ts",
      "lib/workflow/stages/verification.ts",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(content, `Raw JSON.parse(fs.readFileSync) without BOM strip in ${rel}`).not.toMatch(
        /JSON\.parse\(fs\.readFileSync\([^)]+,\s*"utf8"\)\)/
      );
    }
  });

  it("XML <content> stress check: preserves matched <content>...</content> tags inside parallel write_file calls", () => {
    const raw = [
      '<tool_call><function=write_file><parameter=path>xml-card.js</parameter><parameter=content>export function renderCard(t, b) {\n  return `<card><content>${b}</content></card>`;\n}</parameter></function></tool_call>',
      '<tool_call><function=write_file><parameter=path>empty-dropped.js</parameter></function></tool_call>',
      '<tool_call><function=write_file><parameter=path>plain.txt</parameter><parameter=content>hello world\n</content></parameter></function></tool_call>',
    ].join("\n");

    const calls = extractFallbackToolCalls(raw);
    expect(calls.length).toBe(3);

    const cardArgs = JSON.parse(calls[0].arguments) as { path: string; content: string };
    expect(cardArgs.path).toBe("xml-card.js");
    expect(cardArgs.content).toContain("<content>${b}</content>");

    const droppedArgs = JSON.parse(calls[1].arguments) as { path: string; content?: string };
    expect(droppedArgs.path).toBe("empty-dropped.js");
    expect("content" in droppedArgs).toBe(false);

    const plainArgs = JSON.parse(calls[2].arguments) as { path: string; content: string };
    expect(plainArgs.path).toBe("plain.txt");
    expect(plainArgs.content).toBe("hello world");
  });
});
