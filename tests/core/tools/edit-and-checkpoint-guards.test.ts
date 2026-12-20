import { test } from "vitest";
import * as checkpoints from "@/lib/checkpoints";
import * as hermes from "@/lib/bitter-guards";
import * as models from "@/lib/models";
import * as streamGuard from "@/lib/stream-guard";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("tier4-5-hardening: destructive overwrite guard, checkpoint containment/size guard, sub-agent XML fallback & model priority", async () => {
  const bigFile = Array.from({ length: 60 }, (_, i) => `export const line${i} = ${i};`).join("\n");
  const wipeRes = hermes.validateDestructiveOverwrite({
    targetPath: "app/api/chat/route.ts",
    existingContent: bigFile,
    proposedContent: "",
  });
  assert.equal(wipeRes.allowed, false);

  const shrinkRes = hermes.validateDestructiveOverwrite({
    targetPath: "app/api/chat/route.ts",
    existingContent: "a".repeat(3000),
    proposedContent: "a".repeat(200),
  });
  assert.equal(shrinkRes.allowed, false);

  assert.equal(
    hermes.validateDestructiveOverwrite({
      targetPath: "app/api/health/route.ts",
      existingContent: "",
      proposedContent: "export async function GET() { return new Response('ok'); }",
    }).allowed,
    true
  );
  assert.equal(
    hermes.validateDestructiveOverwrite({
      targetPath: "small.ts",
      existingContent: "export const a = 1;\nexport const b = 2;",
      proposedContent: "export const a = 10;",
    }).allowed,
    true
  );
  assert.equal(
    hermes.validateDestructiveOverwrite({
      targetPath: "small.ts",
      existingContent: "export const a = 1;\nexport const b = 2;",
      proposedContent: "",
    }).allowed,
    false
  );
  assert.equal(
    hermes.validateDestructiveOverwrite({
      targetPath: "app/api/chat/route.ts",
      existingContent: "x".repeat(3000),
      proposedContent: "y".repeat(1200),
    }).allowed,
    true
  );

  // Checkpoint workspace containment + rollback size cap
  const cpParent = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-cp-sec-"));
  const cpWs = path.join(cpParent, "ws");
  const cpData = path.join(cpParent, "data");
  const outsideFile = path.join(cpParent, "outside-secret.txt");
  fs.mkdirSync(cpWs, { recursive: true });
  fs.writeFileSync(outsideFile, "untouched-outside", "utf8");
  try {
    const outsideRec = await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: "cp_sec_1",
      cwd: cpWs,
      targetPath: outsideFile,
      baseDataDir: cpData,
    });
    assert.equal(outsideRec.recorded, false);
    assert.equal(outsideRec.reason, "outside_workspace");

    const insideGood = path.join(cpWs, "good.txt");
    const insideOversized = path.join(cpWs, "huge.txt");
    fs.writeFileSync(insideGood, "v1", "utf8");
    await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: "cp_sec_tamper",
      cwd: cpWs,
      targetPath: insideGood,
      baseDataDir: cpData,
    });
    fs.writeFileSync(insideGood, "v2", "utf8");
    await checkpoints.completeFileCheckpointSnapshot({
      checkpointId: "cp_sec_tamper",
      cwd: cpWs,
      targetPath: insideGood,
      baseDataDir: cpData,
    });

    const cpRoot = path.join(cpData, "checkpoints");
    const hashDirs = fs.readdirSync(cpRoot);
    assert.equal(hashDirs.length, 1);
    const cpFilePath = path.join(cpRoot, hashDirs[0], "cp_sec_tamper.json");
    const cpJson = JSON.parse(fs.readFileSync(cpFilePath, "utf8")) as {
      id: string;
      cwd: string;
      createdAt: string;
      label: string;
      files: Array<{ targetPath: string; existedBefore: boolean; previousContent: string | null }>;
    };
    cpJson.files.push(
      { targetPath: outsideFile, existedBefore: true, previousContent: "pwnd" },
      { targetPath: insideOversized, existedBefore: true, previousContent: "Z".repeat(600_000) }
    );
    fs.writeFileSync(cpFilePath, JSON.stringify(cpJson), "utf8");

    const rbSec = await checkpoints.rollbackToCheckpoint({
      cwd: cpWs,
      checkpointId: "cp_sec_tamper",
      baseDataDir: cpData,
    });
    assert.equal(rbSec.restored.length, 1);
    assert.equal(rbSec.skipped.length, 2);
    assert.equal(fs.readFileSync(insideGood, "utf8"), "v1");
    assert.equal(fs.readFileSync(outsideFile, "utf8"), "untouched-outside");
    assert.equal(fs.existsSync(insideOversized), false);
  } finally {
    fs.rmSync(cpParent, { recursive: true, force: true });
  }

  // Tier 4 Flow Planner XML <tool_call> fallback parsing
  const xmlCalls = streamGuard.extractFallbackToolCalls(
    "<tool_call>\n<function=search_code>\n<parameter=extension>\ntsx\n</parameter>\n<parameter=query>\nChatPane\n</parameter>\n</function>\n</tool_call>"
  );
  assert.equal(xmlCalls.length, 1);
  assert.equal(xmlCalls[0].name, "search_code");
  const parsedArgs = JSON.parse(xmlCalls[0].arguments) as { extension?: string; query?: string };
  assert.equal(parsedArgs.extension, "tsx");
  assert.equal(parsedArgs.query, "ChatPane");

  // Nemotron prioritized below Qwen3.5-397B & GPT-OSS-120B in Smartest ranking
  const priorityChain = models.resolveModelChain("smartest", [
    { id: "nemotron-3-ultra-550b", name: "Nemotron 3 Ultra 550B", available: true, executionStatus: "ready", supportsTools: true },
    { id: "qwen3.5-397b", name: "Qwen 3.5 397B", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true },
    { id: "gpt-oss-120b", name: "GPT OSS 120B", available: true, executionStatus: "ready", supportsTools: true },
  ]);
  assert.ok(priorityChain.indexOf("qwen3.5-397b") < priorityChain.indexOf("nemotron-3-ultra-550b"));
  assert.ok(priorityChain.indexOf("gpt-oss-120b") < priorityChain.indexOf("nemotron-3-ultra-550b"));
});
