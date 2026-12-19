import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("local-session-mirror: records, lists, and reads latest local Bitter AI conversation cleanly", async () => {
  const ls = (await import(
    "@/lib/local-sessions"
  )) as typeof import("@/lib/local-sessions");
  const mcpStore = (await import(
    "@/lib/mcp-store"
  )) as typeof import("@/lib/mcp-store");

  const testConvId = `verify_local_mcp_${Date.now()}`;
  const sessionFile = path.join(mcpStore.getBitterDataDir(), "sessions", `${testConvId}.json`);
  try {
    ls.recordLocalSessionMessage({
      conversationId: testConvId,
      title: "Test Editable PPTX",
      workspaceCwd: root,
      message: { role: "user", content: "jadikan ini ppt" },
    });
    ls.recordLocalSessionMessage({
      conversationId: testConvId,
      workspaceCwd: root,
      message: {
        role: "assistant",
        content: "Selesai membuat PPTX editable 14 slide.",
        modelUsed: "antigravity::gemini-4-hydrogen-high",
        toolCalls: [{ kind: "run_command", command: "python make_pptx.py", status: "executed", exitCode: 0 }],
      },
    });

    const list = ls.listLocalSessions(10);
    assert.ok(list.some((s) => s.id === testConvId), "New local session must appear in listLocalSessions");

    const rec = ls.readLocalSession(testConvId);
    assert.ok(rec && rec.messages.length === 2, "readLocalSession must return both user & assistant turns");
    assert.equal(rec!.messages[1].modelUsed, "antigravity::gemini-4-hydrogen-high");
    assert.equal(rec!.messages[1].toolSummary?.[0]?.command, "python make_pptx.py");
  } finally {
    try {
      if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
    } catch {
      // Ignore cleanup failure
    }
  }
});
