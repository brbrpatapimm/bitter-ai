import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics/runner";

describe("beta.21 remaining BOM-safe JSON reads", () => {
  it("strips UTF-8 BOM in all 5 remaining JSON.parse(fs.readFileSync) modules", () => {
    const root = process.cwd();
    const files = [
      "lib/file-batch/safe-refactor.ts",
      "lib/learning/heldout-eval.ts",
      "lib/lsp-diagnostics/runner.ts",
      "lib/visual-doc/pdf-to-pptx.ts",
      "lib/project-intel.ts",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(content, `Raw JSON.parse(fs.readFileSync) without BOM strip in ${rel}`).not.toMatch(
        /JSON\.parse\(fs\.readFileSync\([^)]+,\s*"utf8"\)\)/
      );
    }
  });

  it("reads BOM-prefixed JSON files cleanly via readJsonFileSync and getFileDiagnostics", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-bom-test-"));
    try {
      const jsonPath = path.join(tmpDir, "config.json");
      fs.writeFileSync(jsonPath, '\uFEFF{"ok":true,"name":"bom-test"}', "utf8");
      expect(readJsonFileSync<{ ok: boolean; name: string }>(jsonPath)).toEqual({
        ok: true,
        name: "bom-test",
      });

      const diag = await getFileDiagnostics("config.json", tmpDir);
      expect(diag.ok).toBe(true);
      expect(diag.diagnostics).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
