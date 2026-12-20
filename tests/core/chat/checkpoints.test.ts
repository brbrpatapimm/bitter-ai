import { test } from "vitest";
import * as checkpoints from "@/lib/checkpoints";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("checkpoints: record, mutate, list, rollback restores existing & deletes newly created file", async () => {
  const tempWs = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-cp-ws-"));
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-cp-data-"));
  try {
    const existingFile = path.join(tempWs, "existing.txt");
    const createdFile = path.join(tempWs, "created.txt");
    fs.writeFileSync(existingFile, "original-content\n", "utf8");

    const cpId = "cp_test_turn_1";
    await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: cpId,
      cwd: tempWs,
      targetPath: existingFile,
      label: "Test pre-edit",
      baseDataDir: tempData,
    });
    await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: cpId,
      cwd: tempWs,
      targetPath: createdFile,
      label: "Test pre-create",
      baseDataDir: tempData,
    });

    fs.writeFileSync(existingFile, "mutated-content\n", "utf8");
    fs.writeFileSync(createdFile, "brand-new-file\n", "utf8");
    await checkpoints.completeFileCheckpointSnapshot({
      checkpointId: cpId,
      cwd: tempWs,
      targetPath: existingFile,
      baseDataDir: tempData,
    });
    await checkpoints.completeFileCheckpointSnapshot({
      checkpointId: cpId,
      cwd: tempWs,
      targetPath: createdFile,
      baseDataDir: tempData,
    });

    const listed = await checkpoints.listWorkspaceCheckpoints(tempWs, tempData);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, cpId);
    assert.equal(listed[0].fileCount, 2);

    const rb = await checkpoints.rollbackToCheckpoint({
      cwd: tempWs,
      checkpointId: cpId,
      baseDataDir: tempData,
    });
    assert.equal(rb.restored.length, 1);
    assert.equal(rb.deleted.length, 1);
    assert.equal(fs.readFileSync(existingFile, "utf8"), "original-content\n");
    assert.equal(fs.existsSync(createdFile), false);
  } finally {
    fs.rmSync(tempWs, { recursive: true, force: true });
    fs.rmSync(tempData, { recursive: true, force: true });
  }
});
