import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb, findSymbolCallers } from "@/lib/code-graph";
import {
  buildCanonicalSymbolId,
  describeSemanticCapability,
  verifySymbolRangeAgainstDisk,
} from "@/lib/code-graph/symbol-provenance";
import {
  disposeLspForWorkspace,
  queryLspSymbol,
  type StdioLspClientLike,
} from "@/lib/lsp-engine";

const roots: string[] = [];

function mkMonorepo(): { cwd: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk41-"));
  roots.push(base);
  const cwd = path.join(base, "repo");
  const dataDir = path.join(base, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const write = (rel: string, content: string) => {
    const abs = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  };

  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, noEmit: true },
      include: ["packages/**/*", "apps/**/*"],
    })
  );
  write(
    "packages/core/src/parser.ts",
    "export function parseVersion(raw: string): number {\n  return Number(raw.trim());\n}\n"
  );
  write(
    "packages/core/src/index.ts",
    'export { parseVersion } from "./parser";\n'
  );
  write(
    "packages/legacy/src/parser.ts",
    "export function parseVersion(raw: string): string {\n  return raw;\n}\n"
  );
  write(
    "apps/cli/src/main.ts",
    [
      'import { parseVersion as coreParse } from "../../../packages/core/src";',
      "export function run(input: string): number {",
      "  // parseVersion('commented-out')",
      "  return coreParse(input);",
      "}",
    ].join("\n") + "\n"
  );
  write("notes/readme.txt", "parseVersion is mentioned here.\n");

  return { cwd, dataDir };
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of roots.splice(0, roots.length)) {
    disposeLspForWorkspace(path.join(dir, "repo"));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 41 — Symbol provenance, alias resolution & LSP fallback hygiene (FK41A–FK41C)", () => {
  it("FK41A: resolves cross-package alias to the exact definition and verifies live range + canonical identity", async () => {
    const { cwd, dataDir } = mkMonorepo();
    const defRes = await queryLspSymbol({
      cwd,
      action: "definition",
      filePath: "apps/cli/src/main.ts",
      line: 4,
      column: 10,
      baseDataDir: dataDir,
    });
    expect(defRes.ok).toBe(true);
    expect(defRes.source).toBe("lsp");
    const loc = defRes.locations?.[0];
    expect(loc?.relPath).toBe("packages/core/src/parser.ts");

    const rangeCheck = verifySymbolRangeAgainstDisk({
      cwd,
      file: loc!.relPath,
      startLine: loc!.line,
      endLine: loc!.endLine,
      expectedSymbol: "parseVersion",
      expectedContentHash: loc!.contentHash,
    });
    expect(rangeCheck.valid).toBe(true);

    const idA = buildCanonicalSymbolId({
      root: cwd,
      file: "packages/core/src/parser.ts",
      startLine: 1,
      endLine: 3,
      kind: "function",
      versionHash: rangeCheck.currentContentHash!,
    });
    const idB = buildCanonicalSymbolId({
      root: cwd,
      file: "packages/legacy/src/parser.ts",
      startLine: 1,
      endLine: 3,
      kind: "function",
      versionHash: rangeCheck.currentContentHash!,
    });
    expect(idA.id).not.toBe(idB.id);
    expect(idA.packageName).toBe("packages/core");
    expect(idB.packageName).toBe("packages/legacy");
  });

  it("FK41B: excludes homonyms and commented mentions from proven caller evidence and marks unsupported languages non-exhaustive", async () => {
    const { cwd, dataDir } = mkMonorepo();
    const refs = await queryLspSymbol({
      cwd,
      action: "references",
      filePath: "packages/core/src/parser.ts",
      line: 1,
      column: 17,
      baseDataDir: dataDir,
    });
    expect(refs.ok).toBe(true);
    const refPaths = (refs.locations ?? []).map((l) => l.relPath);
    expect(refPaths).toContain("apps/cli/src/main.ts");
    expect(refPaths).not.toContain("packages/legacy/src/parser.ts");
    // Line 3 is a comment `// parseVersion('commented-out')` and must not appear
    expect((refs.locations ?? []).some((l) => l.relPath === "apps/cli/src/main.ts" && l.line === 3)).toBe(false);

    // Ambiguous symbol lookup without file hint reports ambiguity & blocks blind write
    const ambig = findSymbolCallers(cwd, "parseVersion", { baseDataDir: dataDir });
    expect(ambig.definitions.length).toBeGreaterThanOrEqual(2);
    expect(ambig.writeTargetSafe).toBe(false);

    const cap = describeSemanticCapability("notes/readme.txt");
    expect(cap.level).toBe("textual_only");
    expect(cap.completeCallersGuaranteed).toBe(false);
  });

  it("FK41C: labels fallback on LSP timeout, discards stale response after file edit, and rejects stale disk hash", async () => {
    const { cwd, dataDir } = mkMonorepo();
    const pyPath = path.join(cwd, "helper.py");
    fs.writeFileSync(pyPath, "def parse_ver(s):\n    return s.strip()\n", "utf8");

    const timeoutClient: StdioLspClientLike = {
      syncDocument: (fp: string) => `file:///${fp.replace(/\\/g, "/")}`,
      request: async () => {
        throw new Error("lsp_timeout waiting for server");
      },
      dispose: () => {},
    } as unknown as StdioLspClientLike;
    const timedOut = await queryLspSymbol({
      cwd,
      action: "definition",
      filePath: "helper.py",
      line: 1,
      column: 5,
      symbol: "parse_ver",
      stdioClientOverride: timeoutClient,
      baseDataDir: dataDir,
    });
    expect(timedOut.source).not.toBe("lsp");
    expect(timedOut.fallbackReason).toBe("lsp_timeout");

    // Mutate file mid-request -> stale LSP result must be discarded
    const oldHashCheck = verifySymbolRangeAgainstDisk({
      cwd,
      file: "helper.py",
      startLine: 1,
      expectedSymbol: "parse_ver",
    });
    const staleClient: StdioLspClientLike = {
      syncDocument: (fp: string) => `file:///${fp.replace(/\\/g, "/")}`,
      request: async () => {
        fs.writeFileSync(pyPath, "def parse_ver(s):\n    return int(s.strip())\n", "utf8");
        return { uri: `file:///${pyPath.replace(/\\/g, "/")}`, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 13 } } };
      },
      dispose: () => {},
    } as unknown as StdioLspClientLike;
    const staleRes = await queryLspSymbol({
      cwd,
      action: "definition",
      filePath: "helper.py",
      line: 1,
      column: 5,
      symbol: "parse_ver",
      stdioClientOverride: staleClient,
      baseDataDir: dataDir,
    });
    expect(staleRes.staleResponseDiscarded).toBe(true);
    expect(staleRes.fallbackReason).toBe("stale_after_edit");

    const afterEditCheck = verifySymbolRangeAgainstDisk({
      cwd,
      file: "helper.py",
      startLine: 1,
      expectedSymbol: "parse_ver",
      expectedContentHash: oldHashCheck.currentContentHash,
    });
    expect(afterEditCheck.valid).toBe(false);
    expect(afterEditCheck.reason).toBe("content_hash_mismatch");
  });
});
