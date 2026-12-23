import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb, findSymbolCallers, readSymbolSource } from "@/lib/code-graph";
import { handleFindCallers, handleReadSymbol } from "@/lib/chat/tools/code-symbol-tools";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";
import { disposeLspForWorkspace, queryLspSymbol, type StdioLspClientLike } from "@/lib/lsp-engine";

const roots: string[] = [];

function createFixtureMonorepo(prefix: string, extraBody = ""): { cwd: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
    `export function parseVersion(raw: string): number {\n  return Number(raw.trim());\n}\n${extraBody}`
  );
  write("packages/core/src/index.ts", 'export { parseVersion } from "./parser";\n');
  write(
    "packages/legacy/src/parser.ts",
    "export function parseVersion(raw: string): string {\n  return raw;\n}\n"
  );
  write(
    "apps/cli/src/main.ts",
    [
      'import { parseVersion } from "../../../packages/core/src";',
      "export function run(input: string): number {",
      "  // parseVersion('comment-only')",
      "  return parseVersion(input);",
      "}",
    ].join("\n") + "\n"
  );
  write("scripts/helper.py", "def parse_helper(raw):\n    return raw.strip()\n");
  return { cwd, dataDir };
}

function makeChatToolContext(cwd: string, args: Record<string, unknown>) {
  const chatMessages: Array<{ role: string; tool_call_id?: string; content: string }> = [];
  const ctx = {
    args,
    canUseLocalFs: true,
    preExecutedFindCallers: new Map(),
    preExecutedReadSymbol: new Map(),
    fileTimeTracker: { recordRead: () => undefined },
    call: { id: "call_n70", name: "symbol_tool", arguments: JSON.stringify(args) },
    send: () => undefined,
    chatMessages,
    toolTurn: { currentLocalCwd: cwd },
  };
  return { ctx, chatMessages };
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of roots.splice(0, roots.length)) {
    disposeLspForWorkspace(path.join(dir, "repo"));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 70 · Runtime symbol provenance & disk range verification in user + subagent tools (N70A–N70C / Q01, Q02)", () => {
  it("N70A / Q01: user chat tools and subagent tools return identical canonical symbolId, packageName, verified disk range, callers, and exclude comment lines", async () => {
    const { cwd } = createFixtureMonorepo("bitter-n70a-");

    // 1. Disambiguated user tool call targeting packages/core
    const { ctx: callersCtx, chatMessages: callersMsgs } = makeChatToolContext(cwd, {
      symbol: "parseVersion",
      file_hint: "packages/core/src/parser.ts",
    });
    handleFindCallers(callersCtx as never);
    const userCallers = JSON.parse(callersMsgs[0].content);

    // 2. Identical subagent tool call
    const subCallersRaw = await executeSubagentToolCall(
      "find_callers",
      { symbol: "parseVersion", file_hint: "packages/core/src/parser.ts" },
      {
        canUseLocalFs: true,
        canWrite: false,
        canVerify: false,
        localCwd: cwd,
        fileMap: new Map(),
        role: "Explorer",
        subCheckpointId: "cp-n70",
        onFileEdited: () => undefined,
        onProjectVerified: () => undefined,
      }
    );
    const subCallers = JSON.parse(subCallersRaw);

    expect(userCallers.ok).toBe(true);
    expect(userCallers.verifiedOnDisk).toBe(true);
    expect(userCallers.nonExhaustive).toBe(false);
    expect(userCallers.writeTargetSafe).toBe(true);
    expect(userCallers.definitions).toHaveLength(1);
    expect(userCallers.definitions[0].packageName).toBe("packages/core");
    expect(userCallers.definitions[0].symbolId).toMatch(/^sym_[0-9a-f]{16}$/);
    expect(subCallers.definitions[0].symbolId).toBe(userCallers.definitions[0].symbolId);

    // Re-export chain & caller present, comment line 3 excluded
    expect(userCallers.definitions[0].importedBy).toContain("packages/core/src/index.ts");
    expect(userCallers.callers.some((c: { callerFile: string; line: number }) => c.callerFile === "apps/cli/src/main.ts" && c.line === 4)).toBe(true);
    expect(userCallers.callers.some((c: { callerFile: string; line: number }) => c.callerFile === "apps/cli/src/main.ts" && c.line === 3)).toBe(false);

    // read_symbol user tool vs subagent tool produce identical canonical symbolId
    const { ctx: readCtx, chatMessages: readMsgs } = makeChatToolContext(cwd, {
      symbol: "parseVersion",
      file_hint: "packages/core/src/parser.ts",
    });
    handleReadSymbol(readCtx as never);
    const userRead = JSON.parse(readMsgs[0].content);
    const subRead = JSON.parse(
      await executeSubagentToolCall(
        "read_symbol",
        { symbol: "parseVersion", file_hint: "packages/core/src/parser.ts" },
        {
          canUseLocalFs: true,
          canWrite: false,
          canVerify: false,
          localCwd: cwd,
          fileMap: new Map(),
          role: "Explorer",
          subCheckpointId: "cp-n70",
          onFileEdited: () => undefined,
          onProjectVerified: () => undefined,
        }
      )
    );
    expect(userRead.symbolId).toBe(userCallers.definitions[0].symbolId);
    expect(subRead.symbolId).toBe(userRead.symbolId);
    expect(userRead.verifiedOnDisk).toBe(true);
  });

  it("N70B: ambiguous homonyms, non-exhaustive Python language, and LSP timeout lower certainty and refuse blind writeTargetSafe", async () => {
    const { cwd, dataDir } = createFixtureMonorepo("bitter-n70b-");

    // 1. Ambiguous symbol across packages/core + packages/legacy without file_hint
    const ambig = findSymbolCallers(cwd, "parseVersion", { baseDataDir: dataDir });
    expect(ambig.ok).toBe(true);
    expect(ambig.ambiguous).toBe(true);
    expect(ambig.writeTargetSafe).toBe(false);
    expect(ambig.definitions.map((d) => d.packageName).sort()).toEqual(["packages/core", "packages/legacy"]);
    expect(ambig.definitions[0].symbolId).not.toBe(ambig.definitions[1].symbolId);

    // 2. Non-exhaustive Python file lowers certainty and marks nonExhaustive + writeTargetSafe=false
    const pyRead = readSymbolSource(cwd, "parse_helper", { baseDataDir: dataDir });
    expect(pyRead.ok).toBe(true);
    expect(pyRead.verifiedOnDisk).toBe(true);
    expect(pyRead.nonExhaustive).toBe(true);
    expect(pyRead.semanticCapability?.level).toBe("ast_only");
    expect(pyRead.writeTargetSafe).toBe(false);
    expect(pyRead.confidence).toBe("medium");

    // 3. LSP timeout falls back safely with degraded source label
    const timeoutClient: StdioLspClientLike = {
      syncDocument: (fp: string) => `file:///${fp.replace(/\\/g, "/")}`,
      request: async () => {
        throw new Error("lsp_timeout waiting for server");
      },
      dispose: () => undefined,
    } as unknown as StdioLspClientLike;
    const timedOut = await queryLspSymbol({
      cwd,
      action: "definition",
      filePath: "scripts/helper.py",
      line: 1,
      column: 5,
      symbol: "parse_helper",
      baseDataDir: dataDir,
      stdioClientOverride: timeoutClient,
    });
    expect(timedOut.writeTargetSafe).toBe(false);
    expect(timedOut.source).not.toBe("lsp");
    expect(timedOut.fallbackReason).toBe("lsp_timeout");
  });

  it("N70C: external same-length edit, rename, and Undo refresh exact live version without leaking control workspace", () => {
    const wsA = createFixtureMonorepo("bitter-n70c-a-");
    const wsControl = createFixtureMonorepo("bitter-n70c-ctrl-", "export function controlOnlyFn() { return 42; }\n");

    const before = readSymbolSource(wsA.cwd, "parseVersion", {
      fileHint: "packages/core/src/parser.ts",
      baseDataDir: wsA.dataDir,
    });
    expect(before.ok).toBe(true);
    const originalHash = before.contentHash;
    const originalId = before.symbolId;

    // External same-length content edit (replaces `raw.trim()` with `raw.trim()`) -> rename to parseVersi0n (same length!)
    const parserAbs = path.join(wsA.cwd, "packages/core/src/parser.ts");
    const origText = fs.readFileSync(parserAbs, "utf8");
    const renamedText = origText.replace("parseVersion", "parseVersi0n");
    expect(renamedText.length).toBe(origText.length);
    fs.writeFileSync(parserAbs, renamedText, "utf8");

    // Querying inside throttle window triggers automatic bounded reindex and finds the renamed symbol
    const afterRename = readSymbolSource(wsA.cwd, "parseVersi0n", {
      fileHint: "packages/core/src/parser.ts",
      baseDataDir: wsA.dataDir,
    });
    expect(afterRename.ok).toBe(true);
    expect(afterRename.verifiedOnDisk).toBe(true);
    expect(afterRename.contentHash).not.toBe(originalHash);
    expect(afterRename.symbolId).not.toBe(originalId);

    // Undo (restore original bytes) -> next lookup immediately restores original contentHash & symbolId
    fs.writeFileSync(parserAbs, origText, "utf8");
    const afterUndo = readSymbolSource(wsA.cwd, "parseVersion", {
      fileHint: "packages/core/src/parser.ts",
      baseDataDir: wsA.dataDir,
    });
    expect(afterUndo.ok).toBe(true);
    expect(afterUndo.verifiedOnDisk).toBe(true);
    expect(afterUndo.contentHash).toBe(originalHash);
    expect(afterUndo.symbolId).toBe(originalId);

    // Control workspace isolation: querying wsA NEVER sees controlOnlyFn from wsControl
    const ctrlCheck = readSymbolSource(wsControl.cwd, "controlOnlyFn", { baseDataDir: wsControl.dataDir });
    expect(ctrlCheck.ok).toBe(true);
    const leakCheck = readSymbolSource(wsA.cwd, "controlOnlyFn", { baseDataDir: wsA.dataDir });
    expect(leakCheck.ok).toBe(false);
  });
});
