import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { executeSafeRefactorBatch } from "@/lib/file-batch/safe-refactor";

const roots: string[] = [];

function sha256(s: string): string {
  return crypto.createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
}

function mkFixture(): { cwd: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk43-"));
  roots.push(base);
  const cwd = path.join(base, "repo");
  const dataDir = path.join(base, "data");
  fs.mkdirSync(path.join(cwd, "packages/core"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "packages/cli"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "packages/other"), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { cwd, dataDir };
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of roots.splice(0, roots.length)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 43 — Safe cross-module refactor batch & rollback (FK43A–FK43C)", () => {
  it("FK43A: renames a symbol across two modules while leaving an identical homonym in another module untouched", async () => {
    const { cwd, dataDir } = mkFixture();
    const coreOrig = "export function parseVer(raw: string): number {\r\n  return Number(raw.trim());\r\n}\r\n";
    const cliOrig = 'import { parseVer } from "../core/parser";\r\nexport const run = (s: string) => parseVer(s);\r\n';
    const otherOrig = "export function parseVer(raw: string): string { return raw; }\n";

    fs.writeFileSync(path.join(cwd, "packages/core/parser.ts"), coreOrig, "utf8");
    fs.writeFileSync(path.join(cwd, "packages/cli/main.ts"), cliOrig, "utf8");
    fs.writeFileSync(path.join(cwd, "packages/other/legacy.ts"), otherOrig, "utf8");

    const res = await executeSafeRefactorBatch({
      cwd,
      batchId: "fk43a",
      checkpointId: "cp-43a",
      baseDataDir: dataDir,
      allowedScopeFiles: ["packages/core/parser.ts", "packages/cli/main.ts"],
      edits: [
        {
          file: "packages/core/parser.ts",
          expectedBeforeHash: sha256(coreOrig),
          expectedSymbol: "parseVer",
          nextContent: coreOrig.replace("parseVer", "parseSemanticVersion"),
        },
        {
          file: "packages/cli/main.ts",
          expectedBeforeHash: sha256(cliOrig),
          expectedSymbol: "parseVer",
          nextContent: cliOrig.replaceAll("parseVer", "parseSemanticVersion"),
        },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("applied");
    const updatedCore = fs.readFileSync(path.join(cwd, "packages/core/parser.ts"), "utf8");
    expect(updatedCore).toContain("parseSemanticVersion");
    // CRLF preserved
    expect(updatedCore).toContain("\r\n");
    expect(fs.readFileSync(path.join(cwd, "packages/cli/main.ts"), "utf8")).toContain("parseSemanticVersion");
    // Homonym in other module completely untouched
    expect(fs.readFileSync(path.join(cwd, "packages/other/legacy.ts"), "utf8")).toBe(otherOrig);

    // Out-of-scope edit rejected
    const outScope = await executeSafeRefactorBatch({
      cwd,
      batchId: "fk43a-scope",
      checkpointId: "cp-43a-scope",
      baseDataDir: dataDir,
      allowedScopeFiles: ["packages/core/parser.ts"],
      edits: [
        {
          file: "packages/other/legacy.ts",
          expectedBeforeHash: sha256(otherOrig),
          expectedSymbol: "parseVer",
          nextContent: "mutated",
        },
      ],
    });
    expect(outScope.ok).toBe(false);
    expect(outScope.status).toBe("scope_rejected");
    expect(fs.readFileSync(path.join(cwd, "packages/other/legacy.ts"), "utf8")).toBe(otherOrig);
  });

  it("FK43B: external edit before commit holds the entire batch with zero overwrites", async () => {
    const { cwd, dataDir } = mkFixture();
    const coreOrig = "export function parseVer() { return 1; }\n";
    const cliOrig = 'import { parseVer } from "../core/parser";\nexport const v = parseVer();\n';
    fs.writeFileSync(path.join(cwd, "packages/core/parser.ts"), coreOrig, "utf8");
    fs.writeFileSync(path.join(cwd, "packages/cli/main.ts"), cliOrig, "utf8");

    // External user edit touches cli/main.ts before refactor commits
    const userEdit = 'import { parseVer } from "../core/parser";\nexport const v = parseVer() + 100;\n';
    fs.writeFileSync(path.join(cwd, "packages/cli/main.ts"), userEdit, "utf8");

    const res = await executeSafeRefactorBatch({
      cwd,
      batchId: "fk43b",
      checkpointId: "cp-43b",
      baseDataDir: dataDir,
      allowedScopeFiles: ["packages/core/parser.ts", "packages/cli/main.ts"],
      edits: [
        {
          file: "packages/core/parser.ts",
          expectedBeforeHash: sha256(coreOrig),
          expectedSymbol: "parseVer",
          nextContent: "export function parseSemanticVersion() { return 1; }\n",
        },
        {
          file: "packages/cli/main.ts",
          expectedBeforeHash: sha256(cliOrig),
          expectedSymbol: "parseVer",
          nextContent: "export const v = parseSemanticVersion();\n",
        },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("conflict_held");
    expect(res.conflictedFiles).toEqual(["packages/cli/main.ts"]);
    // Neither file overwritten
    expect(fs.readFileSync(path.join(cwd, "packages/core/parser.ts"), "utf8")).toBe(coreOrig);
    expect(fs.readFileSync(path.join(cwd, "packages/cli/main.ts"), "utf8")).toBe(userEdit);
  });

  it("FK43C: mid-apply failure rolls back written files matching run hash while preserving unrelated files", async () => {
    const { cwd, dataDir } = mkFixture();
    const coreOrig = "export const parseVer = () => 1;\n";
    const cliOrig = "export const useCore = () => 2;\n";
    const thirdOrig = "export const unrelated = 'USER_KEEP';\n";
    fs.writeFileSync(path.join(cwd, "packages/core/parser.ts"), coreOrig, "utf8");
    fs.writeFileSync(path.join(cwd, "packages/cli/main.ts"), cliOrig, "utf8");
    fs.writeFileSync(path.join(cwd, "packages/other/legacy.ts"), thirdOrig, "utf8");

    const res = await executeSafeRefactorBatch({
      cwd,
      batchId: "fk43c",
      checkpointId: "cp-43c",
      baseDataDir: dataDir,
      allowedScopeFiles: ["packages/core/parser.ts", "packages/cli/main.ts"],
      failAfterCountForTest: 1,
      edits: [
        {
          file: "packages/core/parser.ts",
          expectedBeforeHash: sha256(coreOrig),
          expectedSymbol: "parseVer",
          nextContent: "export const parseSemanticVersion = () => 1;\n",
        },
        {
          file: "packages/cli/main.ts",
          expectedBeforeHash: sha256(cliOrig),
          expectedSymbol: "useCore",
          nextContent: "export const useCore = () => 99;\n",
        },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("rolled_back");
    expect(res.restoredFiles).toEqual(["packages/core/parser.ts"]);
    expect(fs.readFileSync(path.join(cwd, "packages/core/parser.ts"), "utf8")).toBe(coreOrig);
    expect(fs.readFileSync(path.join(cwd, "packages/cli/main.ts"), "utf8")).toBe(cliOrig);
    expect(fs.readFileSync(path.join(cwd, "packages/other/legacy.ts"), "utf8")).toBe(thirdOrig);
  });
});
