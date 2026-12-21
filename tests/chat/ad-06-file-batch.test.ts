import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb, readSymbolSource } from "@/lib/code-graph";
import { disposeLspForWorkspace } from "@/lib/lsp-engine";
import { rollbackConversationCheckpoints } from "@/lib/checkpoints";
import { editLocalFileSurgical } from "@/lib/code-intel";
import {
  executeFileBatch,
  planFileBatch,
  recoverPendingFileBatches,
} from "@/lib/file-batch";

const tempDirs: string[] = [];

function createFixture(): { root: string; cwd: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad06-batch-"));
  tempDirs.push(root);
  const cwd = path.join(root, "workspace");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { root, cwd, dataDir };
}

function compileTsCheck(cwd: string, files: string[]): ts.Diagnostic[] {
  const program = ts.createProgram(
    files.map((f) => path.join(cwd, f)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
    }
  );
  return [...ts.getPreEmitDiagnostics(program)];
}

afterEach(() => {
  closeCodeGraphDb();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    disposeLspForWorkspace(path.join(dir, "workspace"));
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows cleanup lock
    }
  }
});

describe("Card 06 · Multi-file batch, rename, and safe refactor", () => {
  it("plans, executes a 3-file TS refactor with impact preview, compiles cleanly, refreshes code-graph, and Undo restores exact bytes", async () => {
    const { cwd, dataDir } = createFixture();
    const calcPath = path.join(cwd, "src/calc.ts");
    const appPath = path.join(cwd, "src/app.ts");
    const pricingPath = path.join(cwd, "src/pricing.ts");
    const summaryPath = path.join(cwd, "src/summary.ts");

    const origCalc = "export function calcTotal(a: number, b: number): number {\n  return a + b;\n}\n";
    const origApp = "import { calcTotal } from './calc';\n\nexport const result = calcTotal(2, 3);\n";
    fs.writeFileSync(calcPath, origCalc, "utf8");
    fs.writeFileSync(appPath, origApp, "utf8");

    const ops = [
      {
        id: "rename-calc",
        kind: "rename" as const,
        path: "src/calc.ts",
        toPath: "src/pricing.ts",
        target: "export function calcTotal(",
        replacement: "export function computeInvoiceTotal(",
      },
      {
        id: "update-app-import",
        kind: "edit" as const,
        path: "src/app.ts",
        target: "import { calcTotal } from './calc';\n\nexport const result = calcTotal(2, 3);",
        replacement: "import { computeInvoiceTotal } from './pricing';\n\nexport const result = computeInvoiceTotal(2, 3);",
        isImportUpdate: true,
      },
      {
        id: "create-summary",
        kind: "create" as const,
        path: "src/summary.ts",
        content: "import { computeInvoiceTotal } from './pricing';\nexport const summary = computeInvoiceTotal(10, 20);\n",
      },
    ];

    const plan = await planFileBatch({ cwd, operations: ops });
    expect(plan.ok).toBe(true);
    expect(plan.impact.renames).toEqual([{ from: "src/calc.ts", to: "src/pricing.ts", caseOnly: false }]);
    expect(plan.impact.edits).toEqual(["src/app.ts"]);
    expect(plan.impact.importUpdates).toEqual(["src/app.ts"]);
    expect(plan.impact.creates).toEqual(["src/summary.ts"]);

    const owner = { conversationId: "conv-ad06", userMessageId: "msg-refactor", workspaceCwd: cwd };
    const execRes = await executeFileBatch({
      cwd,
      operations: ops,
      owner,
      baseDataDir: dataDir,
      label: "Refactor calcTotal to computeInvoiceTotal",
    });
    expect(execRes.ok).toBe(true);
    expect(execRes.status).toBe("completed");
    expect(execRes.applied).toHaveLength(3);
    expect(execRes.restored).toEqual([]);
    expect(execRes.skipped).toEqual([]);
    expect(execRes.conflicted).toEqual([]);
    expect(fs.existsSync(calcPath)).toBe(false);
    expect(fs.existsSync(pricingPath)).toBe(true);
    expect(fs.existsSync(summaryPath)).toBe(true);

    // Real TypeScript compiler check passes with 0 diagnostics
    const diags = compileTsCheck(cwd, ["src/pricing.ts", "src/app.ts", "src/summary.ts"]);
    expect(diags).toHaveLength(0);

    // Code graph immediately reflects the renamed symbol
    const sym = readSymbolSource(cwd, "computeInvoiceTotal", { baseDataDir: dataDir });
    expect(sym.ok).toBe(true);
    expect(sym.file).toBe("src/pricing.ts");

    // Single checkpoint Undo restores original files byte-for-byte and deletes newly created files
    const undo = await rollbackConversationCheckpoints({
      cwd,
      baseDataDir: dataDir,
      conversationId: "conv-ad06",
      removedMessageIds: new Set(["msg-refactor"]),
      keptMessageIds: new Set(),
    });
    expect(undo.status).toBe("completed");
    expect(fs.existsSync(calcPath)).toBe(true);
    expect(fs.readFileSync(calcPath, "utf8")).toBe(origCalc);
    expect(fs.readFileSync(appPath, "utf8")).toBe(origApp);
    expect(fs.existsSync(pricingPath)).toBe(false);
    expect(fs.existsSync(summaryPath)).toBe(false);
  });

  it("preserves UTF-8 BOM, CRLF, and absence of final newline; rejects binary, UTF-16, ambiguous edits, forbidden paths, escapes, and case collisions", async () => {
    const { root, cwd, dataDir } = createFixture();
    const bomPath = path.join(cwd, "src/bom-crlf.ts");
    const bomOrig = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("export const title = 'old';\r\nexport const keep = 1;", "utf8"), // no trailing newline
    ]);
    fs.writeFileSync(bomPath, bomOrig);

    const owner = { conversationId: "conv-bom", userMessageId: "msg-bom", workspaceCwd: cwd };
    const res = await executeFileBatch({
      cwd,
      owner,
      baseDataDir: dataDir,
      operations: [
        {
          kind: "edit",
          path: "src/bom-crlf.ts",
          target: "export const title = 'old';",
          replacement: "export const title = 'new';",
        },
      ],
    });
    expect(res.ok).toBe(true);
    const updatedBuf = fs.readFileSync(bomPath);
    expect(updatedBuf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const bodyText = updatedBuf.subarray(3).toString("utf8");
    expect(bodyText).toBe("export const title = 'new';\r\nexport const keep = 1;");
    expect(bodyText.endsWith("\n")).toBe(false);

    // Undo restores exact original bytes
    const undo = await rollbackConversationCheckpoints({
      cwd,
      baseDataDir: dataDir,
      conversationId: "conv-bom",
      removedMessageIds: new Set(["msg-bom"]),
      keptMessageIds: new Set(),
    });
    expect(undo.status).toBe("completed");
    expect(Buffer.compare(fs.readFileSync(bomPath), bomOrig)).toBe(0);

    // Binary + UTF-16 rejection (batch & single-file surgical edit)
    const binPath = path.join(cwd, "src/blob.bin");
    fs.writeFileSync(binPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
    const utf16Path = path.join(cwd, "src/utf16.txt");
    fs.writeFileSync(utf16Path, Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]));
    const dupPath = path.join(cwd, "src/dup.ts");
    fs.writeFileSync(dupPath, "const x = 1;\nconst x = 1;\n", "utf8");

    expect(editLocalFileSurgical("src/blob.bin", "PNG", "JPG", cwd).ok).toBe(false);
    expect(editLocalFileSurgical("src/utf16.txt", "A", "B", cwd).ok).toBe(false);

    const badPlan = await planFileBatch({
      cwd,
      forbiddenTargets: ["src/bom-crlf.ts"],
      operations: [
        { kind: "edit", path: "src/blob.bin", target: "PNG", replacement: "JPG" },
        { kind: "edit", path: "src/utf16.txt", target: "A", replacement: "B" },
        { kind: "edit", path: "src/dup.ts", target: "const x = 1;", replacement: "const x = 2;" },
        { kind: "edit", path: "src/bom-crlf.ts", target: "old", replacement: "x" },
        { kind: "create", path: path.join(root, "outside.txt"), content: "nope" },
        { kind: "create", path: "src/CaseFile.ts", content: "1" },
        { kind: "create", path: "src/casefile.ts", content: "2" },
      ],
    });
    expect(badPlan.ok).toBe(false);
    const reasons = new Set(badPlan.preflightErrors.map((e) => e.reason));
    expect(reasons.has("binary_file")).toBe(true);
    expect(reasons.has("unsupported_encoding")).toBe(true);
    expect(reasons.has("ambiguous_match")).toBe(true);
    expect(reasons.has("forbidden_target")).toBe(true);
    expect(reasons.has("outside_workspace")).toBe(true);
    expect(reasons.has("case_insensitive_collision")).toBe(true);
  });

  it("rolls back cleanly on failure at positions 0, 1, and 2 (ENOSPC / EBUSY) and preserves concurrent external user edits as partial_conflict", async () => {
    const { cwd, dataDir } = createFixture();
    const f0 = path.join(cwd, "src/f0.ts");
    const f1 = path.join(cwd, "src/f1.ts");
    const f2 = path.join(cwd, "src/f2.ts");

    const resetFiles = () => {
      fs.writeFileSync(f0, "export const v0 = 'A';\n", "utf8");
      fs.writeFileSync(f1, "export const v1 = 'A';\n", "utf8");
      fs.writeFileSync(f2, "export const v2 = 'A';\n", "utf8");
    };

    const ops = [
      { kind: "edit" as const, path: "src/f0.ts", target: "'A'", replacement: "'B'" },
      { kind: "edit" as const, path: "src/f1.ts", target: "'A'", replacement: "'B'" },
      { kind: "edit" as const, path: "src/f2.ts", target: "'A'", replacement: "'B'" },
    ];

    // Failure at position 0 -> 0 writes, 2 skipped
    resetFiles();
    const fail0 = await executeFileBatch({
      cwd,
      operations: ops,
      baseDataDir: dataDir,
      beforeApplyOp: (_op, idx) => {
        if (idx === 0) throw Object.assign(new Error("EBUSY: file locked"), { code: "EBUSY" });
      },
    });
    expect(fail0.ok).toBe(false);
    expect(fail0.status).toBe("rolled_back");
    expect(fail0.restored).toEqual([]);
    expect(fail0.skipped).toEqual([f1, f2]);
    expect(fail0.failed).toHaveLength(1);
    expect(fs.readFileSync(f0, "utf8")).toContain("'A'");

    // Failure at position 1 (simulated ENOSPC) -> op 0 restored, op 2 skipped
    resetFiles();
    const fail1 = await executeFileBatch({
      cwd,
      operations: ops,
      baseDataDir: dataDir,
      beforeApplyOp: (_op, idx) => {
        if (idx === 1) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      },
    });
    expect(fail1.ok).toBe(false);
    expect(fail1.status).toBe("rolled_back");
    expect(fail1.restored).toEqual([f0]);
    expect(fail1.skipped).toEqual([f2]);
    expect(fail1.conflicted).toEqual([]);
    expect(fs.readFileSync(f0, "utf8")).toBe("export const v0 = 'A';\n");
    expect(fs.readFileSync(f1, "utf8")).toBe("export const v1 = 'A';\n");

    // Failure at position 2 -> ops 1 and 0 restored in reverse order
    resetFiles();
    const fail2 = await executeFileBatch({
      cwd,
      operations: ops,
      baseDataDir: dataDir,
      beforeApplyOp: (_op, idx) => {
        if (idx === 2) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      },
    });
    expect(fail2.ok).toBe(false);
    expect(fail2.status).toBe("rolled_back");
    expect(fail2.restored).toEqual([f1, f0]);
    expect(fail2.skipped).toEqual([]);
    expect(fs.readFileSync(f0, "utf8")).toBe("export const v0 = 'A';\n");
    expect(fs.readFileSync(f1, "utf8")).toBe("export const v1 = 'A';\n");
    expect(fs.readFileSync(f2, "utf8")).toBe("export const v2 = 'A';\n");

    // External editor modifies f0 after op 0 completes, then op 1 fails -> f0 preserved as conflict!
    resetFiles();
    const externalContent = "export const v0 = 'USER_HAND_EDIT';\n";
    const conflictRes = await executeFileBatch({
      cwd,
      operations: ops,
      baseDataDir: dataDir,
      beforeApplyOp: (_op, idx) => {
        if (idx === 1) {
          fs.writeFileSync(f0, externalContent, "utf8");
          throw new Error("simulated_failure_op1");
        }
      },
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.status).toBe("partial_conflict");
    expect(conflictRes.conflicted).toEqual([f0]);
    expect(conflictRes.restored).toEqual([]);
    expect(conflictRes.skipped).toEqual([f2]);
    // User's concurrent edit MUST remain untouched
    expect(fs.readFileSync(f0, "utf8")).toBe(externalContent);
  });

  it("handles case-only rename safely and recovers pending batch after crash between disk write and journal commit", async () => {
    const { cwd, dataDir } = createFixture();
    const upperPath = path.join(cwd, "src/OldCase.ts");
    const lowerPath = path.join(cwd, "src/oldcase.ts");
    fs.writeFileSync(upperPath, "export const k = 1;\n", "utf8");

    const caseRes = await executeFileBatch({
      cwd,
      baseDataDir: dataDir,
      operations: [
        {
          kind: "rename",
          path: "src/OldCase.ts",
          toPath: "src/oldcase.ts",
          target: "const k = 1;",
          replacement: "const k = 2;",
        },
      ],
    });
    expect(caseRes.ok).toBe(true);
    expect(caseRes.impact.renames[0]?.caseOnly).toBe(true);
    const dirEntries = fs.readdirSync(path.join(cwd, "src"));
    expect(dirEntries).toContain("oldcase.ts");
    expect(fs.readFileSync(lowerPath, "utf8")).toBe("export const k = 2;\n");

    // Simulate crash right after disk write before journal/checkpoint completion
    const crashFile = path.join(cwd, "src/crash.ts");
    fs.writeFileSync(crashFile, "export const c = 1;\n", "utf8");
    const crashRes = await executeFileBatch({
      cwd,
      baseDataDir: dataDir,
      batchId: "crash-sim-01",
      operations: [
        { kind: "edit", path: "src/crash.ts", target: "c = 1", replacement: "c = 99" },
      ],
      afterWriteOp: () => {
        // Simulate abrupt crash before journal commit by leaving file written and throwing
        throw new Error("SIMULATED_CRASH_BEFORE_JOURNAL_COMMIT");
      },
    });
    expect(crashRes.ok).toBe(false);

    // Create an explicit pending batch journal where disk already has expectedAfterHash (process died mid-batch)
    const pendingFile = path.join(cwd, "src/pending-after-crash.ts");
    fs.writeFileSync(pendingFile, "export const state = 'before';\n", "utf8");
    const pendingPlan = await planFileBatch({
      cwd,
      batchId: "pending-recover-01",
      operations: [
        { kind: "edit", path: "src/pending-after-crash.ts", target: "'before'", replacement: "'after'" },
      ],
    });
    expect(pendingPlan.ok).toBe(true);
    const op0 = pendingPlan.operations[0]!;
    // Write disk state as if crash occurred right after atomic rename before journal update
    fs.writeFileSync(pendingFile, op0.proposedBuf!);
    const cpDir = path.join(dataDir, "checkpoints");
    const wsDirs = fs.existsSync(cpDir) ? fs.readdirSync(cpDir) : [];
    expect(wsDirs.length).toBeGreaterThan(0);
    const pendingJournalPath = path.join(cpDir, wsDirs[0], "batch-pending-recover-01.json");
    fs.writeFileSync(
      pendingJournalPath,
      JSON.stringify({
        version: 1,
        batchId: "pending-recover-01",
        checkpointId: pendingPlan.checkpointId,
        cwd,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "pending",
        entries: [
          {
            opId: op0.id,
            kind: op0.kind,
            path: op0.path,
            baseExisted: op0.baseExisted,
            baseHash: op0.baseHash,
            expectedAfterExisted: op0.expectedAfterExisted,
            expectedAfterHash: op0.expectedAfterHash,
            state: "pending",
          },
        ],
      }),
      "utf8"
    );

    const recovery = await recoverPendingFileBatches({ cwd, baseDataDir: dataDir });
    expect(recovery.batchesChecked).toBe(1);
    expect(recovery.recoveredCommitted).toBe(1);
    expect(recovery.recoveredBatchIds).toContain("pending-recover-01");
    const recoveredJournal = JSON.parse(fs.readFileSync(pendingJournalPath, "utf8"));
    expect(recoveredJournal.status).toBe("recovered");
    expect(recoveredJournal.entries[0].state).toBe("committed");
  });
});
