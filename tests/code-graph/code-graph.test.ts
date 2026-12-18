import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeCodeGraphDb,
  findSymbolCallers,
  generateRepoMap,
  readSymbolSource,
  reindexFileInCodeGraph,
  syncCodeGraph,
} from "@/lib/code-graph";

const tempDirs: string[] = [];

function createTempWorkspace(): { workspaceDir: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-code-graph-test-"));
  tempDirs.push(base);
  const workspaceDir = path.join(base, "repo");
  const dataDir = path.join(base, "data");
  fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  fs.writeFileSync(
    path.join(workspaceDir, "src", "math.ts"),
    [
      "export function computeTotal(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
      "export class PriceCalculator {",
      "  calculate(x: number): number {",
      "    return computeTotal(x, 10);",
      "  }",
      "}",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    path.join(workspaceDir, "src", "app.ts"),
    [
      'import { computeTotal, PriceCalculator } from "./math";',
      "",
      "export function runCheckout(price: number): number {",
      "  const calc = new PriceCalculator();",
      "  return computeTotal(calc.calculate(price), 5);",
      "}",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    path.join(workspaceDir, "src", "helper.py"),
    [
      "import os",
      "",
      "def greet_user(name):",
      "    return format_greeting(name)",
      "",
      "def format_greeting(name):",
      '    return f"Hello {name}"',
    ].join("\n"),
    "utf8"
  );

  return { workspaceDir, dataDir };
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows file lock cleanup issues in temp dir
    }
  }
});

describe("lib/code-graph characterization", () => {
  it("syncs workspace files, symbols, import edges, and call refs incrementally", () => {
    const { workspaceDir, dataDir } = createTempWorkspace();

    const first = syncCodeGraph(workspaceDir, { force: true, baseDataDir: dataDir });
    expect(first.ok).toBe(true);
    expect(first.totalFiles).toBe(3);
    expect(first.indexedNow).toBe(3);
    expect(first.totalSymbols).toBeGreaterThanOrEqual(5);
    expect(first.totalEdges).toBeGreaterThanOrEqual(1);
    expect(first.totalCallRefs).toBeGreaterThanOrEqual(2);

    const second = syncCodeGraph(workspaceDir, { force: true, baseDataDir: dataDir });
    expect(second.ok).toBe(true);
    expect(second.indexedNow).toBe(0);
    expect(second.removedNow).toBe(0);
  });

  it("generates a ranked repo map with focusQuery boost", () => {
    const { workspaceDir, dataDir } = createTempWorkspace();
    const map = generateRepoMap(workspaceDir, {
      focusQuery: "PriceCalculator",
      baseDataDir: dataDir,
    });

    expect(map.ok).toBe(true);
    expect(map.rankedFiles.length).toBeGreaterThanOrEqual(2);
    expect(map.rankedFiles[0]?.file).toBe("src/math.ts");
    expect(map.formattedMap).toContain("# Repo Map");
    expect(map.formattedMap).toContain("src/math.ts");
  });

  it("finds exact symbol definitions, reverse importers, and callers", () => {
    const { workspaceDir, dataDir } = createTempWorkspace();
    const res = findSymbolCallers(workspaceDir, "computeTotal", { baseDataDir: dataDir });

    expect(res.ok).toBe(true);
    expect(res.definitions.length).toBe(1);
    expect(res.definitions[0]?.file).toBe("src/math.ts");
    expect(res.definitions[0]?.importedBy).toContain("src/app.ts");
    expect(res.totalCallers).toBeGreaterThanOrEqual(2);
    expect(res.callers.some((c) => c.callerFile === "src/app.ts")).toBe(true);
  });

  it("reads exact symbol source with hash anchors and handles single-file reindex", () => {
    const { workspaceDir, dataDir } = createTempWorkspace();
    syncCodeGraph(workspaceDir, { force: true, baseDataDir: dataDir });

    const read1 = readSymbolSource(workspaceDir, "computeTotal", { baseDataDir: dataDir });
    expect(read1.ok).toBe(true);
    expect(read1.file).toBe("src/math.ts");
    expect(read1.code).toContain("export function computeTotal");

    const mathPath = path.join(workspaceDir, "src", "math.ts");
    fs.appendFileSync(
      mathPath,
      "\nexport function addedHelper(v: number): number { return v * 2; }\n",
      "utf8"
    );
    expect(reindexFileInCodeGraph(workspaceDir, "src/math.ts", dataDir)).toBe(true);

    const read2 = readSymbolSource(workspaceDir, "addedHelper", { baseDataDir: dataDir });
    expect(read2.ok).toBe(true);
    expect(read2.qualifiedName).toBe("addedHelper");
    expect(read2.code).toContain("addedHelper");
  });

  it("indexes Python functions and calls via structural parser", () => {
    const { workspaceDir, dataDir } = createTempWorkspace();
    const callers = findSymbolCallers(workspaceDir, "format_greeting", { baseDataDir: dataDir });
    expect(callers.ok).toBe(true);
    expect(callers.definitions[0]?.file).toBe("src/helper.py");
    expect(callers.callers.some((c) => c.callerSymbol === "greet_user")).toBe(true);
  });
});
