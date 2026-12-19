import { test } from "vitest";
import * as codeIntel from "@/lib/code-intel";
import * as lspDiag from "@/lib/lsp-diagnostics";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("opencode-dev: multi-tier surgical edit, FileTimeTracker stale guard & LSP/JSON diagnostics", async () => {
  const tempCodeDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-opencode-"));
  try {
    const sampleTs = path.join(tempCodeDir, "sample.ts");
    fs.writeFileSync(
      sampleTs,
      [
        "export function greet(name: string) {",
        "    const prefix = 'hi';",
        "    const middle = name.trim();",
        "    return `${prefix} ${middle}`;",
        "}",
      ].join("\n"),
      "utf8"
    );

    // Tier 2: line_trimmed
    const tier2 = codeIntel.editLocalFileSurgical(
      "sample.ts",
      "  const prefix = 'hi';\n  const middle = name.trim();",
      "  const prefix = 'hello';\n  const middle = name.trim();",
      tempCodeDir
    );
    assert.equal(tier2.ok, true);
    assert.equal(tier2.matchStrategy, "line_trimmed");

    // Tier 3: block_anchor (>=3 lines, different middle line)
    const tier3 = codeIntel.editLocalFileSurgical(
      "sample.ts",
      [
        "export function greet(name: string) {",
        "    const prefix = 'hello';",
        "    const differentMiddle = true;",
        "    return `${prefix} ${middle}`;",
        "}",
      ].join("\n"),
      [
        "export function greet(name: string) {",
        "    const prefix = 'welcome';",
        "    return `${prefix} ${name.trim()}`;",
        "}",
      ].join("\n"),
      tempCodeDir
    );
    assert.equal(tier3.ok, true);
    assert.equal(tier3.matchStrategy, "block_anchor");

    // FileTimeTracker stale guard
    const tracker = new codeIntel.FileTimeTracker();
    tracker.recordRead(sampleTs);
    assert.equal(tracker.checkFreshness(sampleTs).fresh, true);
    const future = new Date(Date.now() + 3000);
    fs.writeFileSync(sampleTs, "export const v = 2;\n", "utf8");
    fs.utimesSync(sampleTs, future, future);
    const staleCheck = tracker.checkFreshness(sampleTs);
    assert.equal(staleCheck.fresh, false);

    // parseTscDiagnostics
    const tscParsed = lspDiag.parseTscDiagnostics(
      "lib/sample.ts(12,5): error TS2345: Argument of type 'number' is not assignable.",
      tempCodeDir
    );
    assert.equal(tscParsed.length, 1);
    assert.equal(tscParsed[0].code, "TS2345");
    assert.equal(tscParsed[0].line, 12);

    // getFileDiagnostics JSON syntax check
    const badJson = path.join(tempCodeDir, "broken.json");
    fs.writeFileSync(badJson, '{\n  "a": 1,\n  "b": \n}', "utf8");
    const jsonDiag = await lspDiag.getFileDiagnostics("broken.json", tempCodeDir);
    assert.equal(jsonDiag.ok, false);
    assert.equal(jsonDiag.diagnostics.length, 1);
    assert.equal(jsonDiag.diagnostics[0].source, "json");
  } finally {
    fs.rmSync(tempCodeDir, { recursive: true, force: true });
  }
});
