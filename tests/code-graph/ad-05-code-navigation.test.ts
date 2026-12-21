import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeCodeGraphDb,
  findSymbolCallers,
  readSymbolSource,
  reindexFileInCodeGraph,
  syncCodeGraph,
} from "@/lib/code-graph";
import {
  disposeLspForWorkspace,
  invalidateNavigationForPaths,
  queryLspSymbol,
  type StdioLspClientLike,
} from "@/lib/lsp-engine";
import { parseStdioLspLocations } from "@/lib/lsp/stdio-client";
import { handleFindCallers, handleReadSymbol } from "@/lib/chat/tools/code-symbol-tools";
import type { ToolExecutionContext } from "@/lib/chat/tools/context";
import {
  completeFileCheckpointSnapshot,
  recordFileCheckpointSnapshot,
  rollbackConversationCheckpoints,
} from "@/lib/checkpoints";

const tempDirs: string[] = [];

function createMonorepoFixture(): { workspaceDir: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad05-nav-"));
  tempDirs.push(base);
  const workspaceDir = path.join(base, "monorepo");
  const dataDir = path.join(base, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const write = (rel: string, lines: string[]) => {
    const abs = path.join(workspaceDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, lines.join("\n") + "\n", "utf8");
  };

  write("tsconfig.json", [
    "{",
    '  "compilerOptions": {',
    '    "target": "ES2022",',
    '    "module": "ESNext",',
    '    "moduleResolution": "Bundler",',
    '    "strict": true,',
    '    "noEmit": true',
    "  },",
    '  "include": ["packages/**/*", "apps/**/*"]',
    "}",
  ]);

  // Homonym #1: billing formatAmount
  write("packages/billing/src/format.ts", [
    "export function formatAmount(cents: number, currency = 'USD'): string {",
    "  return `${currency} ${(cents / 100).toFixed(2)}`;",
    "}",
  ]);

  // Overloaded function
  write("packages/billing/src/overload.ts", [
    "export function parseToken(input: string): string;",
    "export function parseToken(input: number): number;",
    "export function parseToken(input: string | number): string | number {",
    "  return typeof input === 'string' ? input.trim() : input;",
    "}",
  ]);

  // Default export
  write("packages/billing/src/summary.ts", [
    "import { formatAmount } from './format';",
    "",
    "export default function buildSummary(cents: number): string {",
    "  return formatAmount(cents);",
    "}",
  ]);

  // Barrel re-export
  write("packages/billing/src/index.ts", [
    "export { formatAmount } from './format';",
    "export { parseToken } from './overload';",
    "export { default as buildSummary } from './summary';",
  ]);

  // Direct consumer with alias + comment-like calls
  write("apps/web/src/invoice.ts", [
    "import { formatAmount as formatBillingAmount, parseToken } from '../../../packages/billing/src';",
    "import makeSummary from '../../../packages/billing/src/summary';",
    "",
    "export function renderInvoice(cents: number): string {",
    "  // formatAmount(999)",
    "  /* formatAmount(1234) */",
    "  const token = parseToken('INV-1');",
    "  const label = formatBillingAmount(cents);",
    "  return `${token}:${label}:${makeSummary(cents)}`;",
    "}",
  ]);

  // Homonym #2: analytics formatAmount (must NOT mix with billing)
  write("packages/analytics/src/format.ts", [
    "export function formatAmount(metric: number): string {",
    "  return `${metric.toFixed(1)}k`;",
    "}",
  ]);

  write("packages/analytics/src/report.ts", [
    "import { formatAmount } from './format';",
    "",
    "export function renderMetric(metric: number): string {",
    "  return formatAmount(metric);",
    "}",
  ]);

  // Ignored generated files (must never appear in index or references)
  write("packages/billing/src/generated/format.gen.ts", [
    "export function formatAmount(raw: number): string {",
    "  return String(raw);",
    "}",
    "export const genSample = formatAmount(42);",
  ]);
  write("packages/billing/src/legacy.generated.ts", [
    "import { formatAmount } from './format';",
    "export const legacyCall = formatAmount(7);",
  ]);

  // Parserless config file for text-hint fallback test
  write("config/settings.toml", [
    "# custom_flag_token = false",
    'custom_flag_token = "enabled"',
  ]);

  return { workspaceDir, dataDir };
}

function makeToolContext(cwd: string, args: Record<string, unknown>, name: string): {
  ctx: ToolExecutionContext;
  messages: Array<{ role: string; content: string }>;
} {
  const messages: Array<{ role: string; content: string }> = [];
  const ctx = {
    args,
    canUseLocalFs: true,
    preExecutedFindCallers: new Map(),
    preExecutedReadSymbol: new Map(),
    fileTimeTracker: { recordRead: () => {} },
    call: { id: `call-${name}`, function: { name, arguments: JSON.stringify(args) } },
    send: () => {},
    chatMessages: messages,
    toolTurn: { currentLocalCwd: cwd },
  } as unknown as ToolExecutionContext;
  return { ctx, messages };
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    disposeLspForWorkspace(path.join(dir, "monorepo"));
    disposeLspForWorkspace(path.join(dir, "ws-a"));
    disposeLspForWorkspace(path.join(dir, "ws-b"));
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows cleanup locks
    }
  }
});

describe("Card 05 · Verifiable symbol navigation, callers, and LSP", () => {
  it("resolves monorepo homonyms, aliases, barrels, overloads, default exports, and excludes comments & generated files", async () => {
    const { workspaceDir, dataDir } = createMonorepoFixture();

    const coldStart = performance.now();
    const coldSync = syncCodeGraph(workspaceDir, { force: true, baseDataDir: dataDir });
    const coldMs = performance.now() - coldStart;
    expect(coldSync.ok).toBe(true);
    expect(coldSync.complete).toBe(true);
    // 7 real TS source files (generated/*.gen.ts and *.generated.ts ignored)
    expect(coldSync.totalFiles).toBe(7);

    const warmStart = performance.now();
    const warmSync = syncCodeGraph(workspaceDir, { baseDataDir: dataDir });
    const warmMs = performance.now() - warmStart;
    expect(warmSync.ok).toBe(true);
    expect(warmSync.indexedNow).toBe(0);
    expect(warmMs).toBeLessThanOrEqual(coldMs + 50);

    // 1. Billing formatAmount with fileHint resolves unambiguously and scopes callers through barrel + alias
    const billingCallers = findSymbolCallers(workspaceDir, "formatAmount", {
      fileHint: "packages/billing/src/format.ts",
      baseDataDir: dataDir,
    });
    expect(billingCallers.ok).toBe(true);
    expect(billingCallers.ambiguous).toBe(false);
    expect(billingCallers.clarificationRequired).toBe(false);
    expect(billingCallers.writeTargetSafe).toBe(true);
    expect(billingCallers.source).toBe("ast");
    expect(billingCallers.confidence).toBe("high");
    expect(billingCallers.definitions).toHaveLength(1);
    expect(billingCallers.definitions[0]?.file).toBe("packages/billing/src/format.ts");
    expect(billingCallers.definitions[0]?.contentHash).toMatch(/^[a-f0-9]{16}$/);

    const billingCallerFiles = new Set(billingCallers.callers.map((c) => c.callerFile));
    // Expected real callers: summary.ts (direct) and apps/web/src/invoice.ts (via barrel + alias)
    expect(billingCallerFiles.has("packages/billing/src/summary.ts")).toBe(true);
    expect(billingCallerFiles.has("apps/web/src/invoice.ts")).toBe(true);
    // Excluded: analytics homonym caller, generated files, and commented lines 5-6 in invoice.ts
    expect(billingCallerFiles.has("packages/analytics/src/report.ts")).toBe(false);
    expect(Array.from(billingCallerFiles).some((f) => f.includes("generated"))).toBe(false);
    const invoiceCallLines = billingCallers.callers
      .filter((c) => c.callerFile === "apps/web/src/invoice.ts")
      .map((c) => c.line);
    expect(invoiceCallLines).toEqual([8]);

    // 2. Analytics formatAmount with fileHint scopes ONLY to analytics/report.ts
    const analyticsCallers = findSymbolCallers(workspaceDir, "formatAmount", {
      fileHint: "packages/analytics/src/format.ts",
      baseDataDir: dataDir,
    });
    expect(analyticsCallers.ambiguous).toBe(false);
    expect(analyticsCallers.callers.map((c) => c.callerFile)).toEqual(["packages/analytics/src/report.ts"]);

    // 3. Function overloads collapse into a single definition covering lines 1-5
    const overloadRes = findSymbolCallers(workspaceDir, "parseToken", { baseDataDir: dataDir });
    expect(overloadRes.ok).toBe(true);
    expect(overloadRes.ambiguous).toBe(false);
    expect(overloadRes.definitions).toHaveLength(1);
    expect(overloadRes.definitions[0]?.startLine).toBe(1);
    expect(overloadRes.definitions[0]?.endLine).toBe(5);
    expect(overloadRes.callers.some((c) => c.callerFile === "apps/web/src/invoice.ts")).toBe(true);

    // 4. Default export resolves cleanly
    const defaultSym = readSymbolSource(workspaceDir, "buildSummary", { baseDataDir: dataDir });
    expect(defaultSym.ok).toBe(true);
    expect(defaultSym.file).toBe("packages/billing/src/summary.ts");
    expect(defaultSym.ambiguous).toBe(false);
    expect(defaultSym.writeTargetSafe).toBe(true);

    // 5. Real TypeScript Language Service resolves aliased call site in invoice.ts -> billing/src/format.ts (1-based)
    const lspDef = await queryLspSymbol({
      cwd: workspaceDir,
      action: "definition",
      filePath: "apps/web/src/invoice.ts",
      line: 8,
      symbol: "formatBillingAmount",
      baseDataDir: dataDir,
    });
    expect(lspDef.ok).toBe(true);
    expect(lspDef.source).toBe("lsp");
    expect(lspDef.confidence).toBe("high");
    expect(lspDef.writeTargetSafe).toBe(true);
    expect(lspDef.contentHash).toMatch(/^[a-f0-9]{16}$/);
    expect(lspDef.locations?.[0]?.relPath).toBe("packages/billing/src/format.ts");
    expect(lspDef.locations?.[0]?.line).toBe(1);
    expect(lspDef.locations?.[0]?.col).toBeGreaterThanOrEqual(1);
    expect(lspDef.locations?.[0]?.endLine).toBeGreaterThanOrEqual(1);

    // 6. Real TS Language Service references from billing/src/format.ts never include analytics or generated files
    const lspRefs = await queryLspSymbol({
      cwd: workspaceDir,
      action: "references",
      filePath: "packages/billing/src/format.ts",
      line: 1,
      symbol: "formatAmount",
      baseDataDir: dataDir,
    });
    expect(lspRefs.ok).toBe(true);
    const refPaths = new Set((lspRefs.locations ?? []).map((l) => l.relPath));
    expect(refPaths.has("packages/billing/src/format.ts")).toBe(true);
    expect(refPaths.has("packages/billing/src/summary.ts")).toBe(true);
    expect(refPaths.has("apps/web/src/invoice.ts")).toBe(true);
    expect(refPaths.has("packages/analytics/src/format.ts")).toBe(false);
    expect(refPaths.has("packages/analytics/src/report.ts")).toBe(false);
    expect(Array.from(refPaths).some((p) => p.includes("generated"))).toBe(false);
  });

  it("propagates homonym ambiguity to tool consumers and refuses unsafe write target without file_hint", () => {
    const { workspaceDir } = createMonorepoFixture();

    const callersTool = makeToolContext(workspaceDir, { symbol: "formatAmount" }, "find_callers");
    handleFindCallers(callersTool.ctx);
    const callersPayload = JSON.parse(callersTool.messages[0].content);
    expect(callersPayload.ok).toBe(true);
    expect(callersPayload.ambiguous).toBe(true);
    expect(callersPayload.clarificationRequired).toBe(true);
    expect(callersPayload.writeTargetSafe).toBe(false);
    expect(callersPayload.clarificationPrompt).toContain("file_hint");
    expect(callersPayload.definitions.length).toBe(2);

    const readTool = makeToolContext(workspaceDir, { symbol: "formatAmount" }, "read_symbol");
    handleReadSymbol(readTool.ctx);
    const readPayload = JSON.parse(readTool.messages[0].content);
    expect(readPayload.ok).toBe(true);
    expect(readPayload.ambiguous).toBe(true);
    expect(readPayload.clarificationRequired).toBe(true);
    expect(readPayload.writeTargetSafe).toBe(false);
    expect(readPayload.source).toBe("ast");
    expect(readPayload.contentHash).toMatch(/^[a-f0-9]{16}$/);
  });

  it("handles dead LSP, timeout, late response after file edit, coordinate conversion, and parserless text-hint fallback", async () => {
    const { workspaceDir, dataDir } = createMonorepoFixture();
    const billingFormatAbs = path.join(workspaceDir, "packages/billing/src/format.ts");

    // 0-based LSP range -> 1-based API boundary conversion
    const parsedLocs = parseStdioLspLocations(
      [
        {
          uri: pathToFileURL(billingFormatAbs).href,
          range: {
            start: { line: 0, character: 16 },
            end: { line: 0, character: 28 },
          },
        },
      ],
      workspaceDir
    );
    expect(parsedLocs).toHaveLength(1);
    expect(parsedLocs[0]).toMatchObject({
      relPath: "packages/billing/src/format.ts",
      line: 1,
      col: 17,
      endLine: 1,
      endCol: 29,
      source: "lsp",
      confidence: "high",
      writeTargetSafe: true,
    });

    // Dead LSP -> clean AST fallback
    const deadClient: StdioLspClientLike = {
      syncDocument: (f) => pathToFileURL(f).href,
      request: () => Promise.reject(new Error("LSP process exited")),
    };
    const deadRes = await queryLspSymbol({
      cwd: workspaceDir,
      action: "definition",
      filePath: "packages/billing/src/format.ts",
      line: 1,
      symbol: "formatAmount",
      disableTsService: true,
      stdioClientOverride: deadClient,
      baseDataDir: dataDir,
    });
    expect(deadRes.ok).toBe(true);
    expect(deadRes.engine).toBe("ast-fallback");
    expect(deadRes.source).toBe("ast");
    expect(deadRes.fallbackReason).toBe("lsp_dead");

    // Slow / timed-out LSP -> clean AST fallback within timeoutMs
    const slowClient: StdioLspClientLike = {
      syncDocument: (f) => pathToFileURL(f).href,
      request: () => new Promise(() => {}),
    };
    const timeoutRes = await queryLspSymbol({
      cwd: workspaceDir,
      action: "definition",
      filePath: "packages/billing/src/format.ts",
      line: 1,
      symbol: "formatAmount",
      timeoutMs: 60,
      disableTsService: true,
      stdioClientOverride: slowClient,
      baseDataDir: dataDir,
    });
    expect(timeoutRes.ok).toBe(true);
    expect(timeoutRes.engine).toBe("ast-fallback");
    expect(timeoutRes.fallbackReason).toBe("lsp_timeout");

    // Late LSP response after concurrent file edit -> stale response discarded!
    const lateClient: StdioLspClientLike = {
      syncDocument: (f) => pathToFileURL(f).href,
      request: async () => {
        await new Promise((r) => setTimeout(r, 25));
        fs.writeFileSync(
          billingFormatAbs,
          [
            "// inserted header line 1",
            "// inserted header line 2",
            "export function formatAmount(cents: number, currency = 'USD'): string {",
            "  return `${currency} ${(cents / 100).toFixed(2)}`;",
            "}",
          ].join("\n") + "\n",
          "utf8"
        );
        return {
          uri: pathToFileURL(billingFormatAbs).href,
          range: { start: { line: 0, character: 16 }, end: { line: 0, character: 28 } },
        };
      },
    };
    const staleRes = await queryLspSymbol({
      cwd: workspaceDir,
      action: "definition",
      filePath: "packages/billing/src/format.ts",
      line: 1,
      symbol: "formatAmount",
      disableTsService: true,
      stdioClientOverride: lateClient,
      baseDataDir: dataDir,
    });
    expect(staleRes.ok).toBe(true);
    expect(staleRes.staleResponseDiscarded).toBe(true);
    expect(staleRes.fallbackReason).toBe("stale_after_edit");
    // Must reflect NEW line 3 from AST fallback, NOT stale line 1 from late LSP!
    expect(staleRes.locations?.[0]?.line).toBe(3);

    // Parserless file (.toml) -> labeled text-hint, never writeTargetSafe, comments skipped
    const textHintRes = await queryLspSymbol({
      cwd: workspaceDir,
      action: "references",
      filePath: "config/settings.toml",
      symbol: "custom_flag_token",
      baseDataDir: dataDir,
    });
    expect(textHintRes.ok).toBe(true);
    expect(textHintRes.engine).toBe("text-hint");
    expect(textHintRes.source).toBe("text-hint");
    expect(textHintRes.confidence).toBe("low");
    expect(textHintRes.writeTargetSafe).toBe(false);
    expect(textHintRes.locations).toHaveLength(1);
    expect(textHintRes.locations?.[0]?.line).toBe(2);
    expect(textHintRes.locations?.[0]?.source).toBe("text-hint");
    expect(textHintRes.locations?.[0]?.writeTargetSafe).toBe(false);
  });

  it("invalidates stale entries on rename, external edit, Undo checkpoint rollback, workspace isolation, and aborted reindex", async () => {
    const { workspaceDir, dataDir } = createMonorepoFixture();
    const billingFormatAbs = path.join(workspaceDir, "packages/billing/src/format.ts");

    // Initial query + contentHash
    const before = readSymbolSource(workspaceDir, "formatAmount", {
      fileHint: "packages/billing/src/format.ts",
      baseDataDir: dataDir,
    });
    expect(before.ok).toBe(true);
    expect(before.startLine).toBe(1);
    const hashBefore = before.contentHash;

    // Create checkpoint before edit, then edit file and complete snapshot
    const owner = { conversationId: "conv-ad05-undo", userMessageId: "msg-1" };
    await recordFileCheckpointSnapshot({
      cwd: workspaceDir,
      baseDataDir: dataDir,
      checkpointId: "cp-ad05-undo",
      owner,
      targetPath: billingFormatAbs,
    });
    fs.writeFileSync(
      billingFormatAbs,
      [
        "// line 1",
        "// line 2",
        "export function formatAmount(cents: number, currency = 'USD'): string {",
        "  return `${currency} ${(cents / 100).toFixed(2)}`;",
        "}",
      ].join("\n") + "\n",
      "utf8"
    );
    await completeFileCheckpointSnapshot({
      cwd: workspaceDir,
      baseDataDir: dataDir,
      checkpointId: "cp-ad05-undo",
      owner,
      targetPath: billingFormatAbs,
    });
    const afterEdit = readSymbolSource(workspaceDir, "formatAmount", {
      fileHint: "packages/billing/src/format.ts",
      baseDataDir: dataDir,
    });
    expect(afterEdit.startLine).toBe(3);
    expect(afterEdit.contentHash).not.toBe(hashBefore);

    // Rollback checkpoint (Undo) -> must invalidate stale line 3 back to line 1 automatically!
    const undoRes = await rollbackConversationCheckpoints({
      cwd: workspaceDir,
      baseDataDir: dataDir,
      conversationId: "conv-ad05-undo",
      removedMessageIds: new Set(["msg-1"]),
      keptMessageIds: new Set(),
    });
    expect(undoRes.status).toBe("completed");
    expect(undoRes.restoredFiles).toContain(billingFormatAbs);

    const afterUndo = readSymbolSource(workspaceDir, "formatAmount", {
      fileHint: "packages/billing/src/format.ts",
      baseDataDir: dataDir,
    });
    expect(afterUndo.ok).toBe(true);
    expect(afterUndo.startLine).toBe(1);
    expect(afterUndo.contentHash).toBe(hashBefore);

    // Rename file -> old path disappears and new path appears immediately
    const renamedAbs = path.join(workspaceDir, "packages/billing/src/format-v2.ts");
    fs.renameSync(billingFormatAbs, renamedAbs);
    invalidateNavigationForPaths(workspaceDir, [billingFormatAbs, renamedAbs], dataDir);
    expect(reindexFileInCodeGraph(workspaceDir, billingFormatAbs, dataDir)).toBe(true);

    const afterRename = findSymbolCallers(workspaceDir, "formatAmount", {
      fileHint: "packages/billing/src/",
      baseDataDir: dataDir,
    });
    expect(afterRename.definitions.map((d) => d.file)).toEqual(["packages/billing/src/format-v2.ts"]);

    // Workspace isolation: two separate workspaces never share symbols
    const isoBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad05-iso-"));
    tempDirs.push(isoBase);
    const wsA = path.join(isoBase, "ws-a");
    const wsB = path.join(isoBase, "ws-b");
    fs.mkdirSync(path.join(wsA, "src"), { recursive: true });
    fs.mkdirSync(path.join(wsB, "src"), { recursive: true });
    fs.writeFileSync(path.join(wsA, "src/alpha.ts"), "export function alphaOnly() { return 1; }\n", "utf8");
    fs.writeFileSync(path.join(wsB, "src/beta.ts"), "export function betaOnly() { return 2; }\n", "utf8");

    expect(readSymbolSource(wsA, "alphaOnly", { baseDataDir: dataDir }).ok).toBe(true);
    expect(readSymbolSource(wsA, "betaOnly", { baseDataDir: dataDir }).ok).toBe(false);
    expect(readSymbolSource(wsB, "betaOnly", { baseDataDir: dataDir }).ok).toBe(true);
    expect(readSymbolSource(wsB, "alphaOnly", { baseDataDir: dataDir }).ok).toBe(false);

    // Aborted reindex must not mark incomplete index as complete
    const ac = new AbortController();
    ac.abort();
    const abortedStats = syncCodeGraph(wsA, { force: true, baseDataDir: dataDir, signal: ac.signal });
    expect(abortedStats.ok).toBe(false);
    expect(abortedStats.aborted).toBe(true);
    expect(abortedStats.complete).toBe(false);
  });
});
