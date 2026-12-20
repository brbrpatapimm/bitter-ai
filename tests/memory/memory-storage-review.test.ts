import { afterAll, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readMemoryContent,
  writeMemoryContent,
  writeMemoryContentChecked,
} from "@/lib/agent-context";
import {
  migrateLegacyWorkspaceMemory,
  restoreLegacyBackup,
} from "@/lib/memory/workspace-identity";
import { handleSaveMemory } from "@/lib/chat/tools/memory-tools";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { redactSecrets } from "@/lib/secret-mask";

const root = mkdtempSync(join(tmpdir(), "bitter-mem-review-"));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => root }));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("07 separates workspace keys with identical display slugs", () => {
  writeMemoryContent("workspace", "Only for A", "demo.alpha");
  expect(readMemoryContent("workspace", "demo.alpha")).toContain("Only for A");
  expect(readMemoryContent("workspace", "demo-alpha")).not.toContain("Only for A");
});

it("07 prevents a known synthetic secret from persisting in Markdown", () => {
  const fake = "sk-" + "SYNTHETIC12345678";
  expect(redactSecrets(fake)).not.toContain(fake);
  writeMemoryContent("workspace", "Example " + fake, "temporary");
  expect(readMemoryContent("workspace", "temporary")).not.toContain(fake);
});

it("07 separates long workspace names sharing the first 64 characters and blocks empty workspace fallback to global", () => {
  const prefix = "workspace-long-prefix-".repeat(3);
  const wsA = `${prefix}alpha`;
  const wsB = `${prefix}bravo`;
  writeMemoryContent("workspace", "Note A", wsA);
  writeMemoryContent("workspace", "Note B", wsB);
  expect(readMemoryContent("workspace", wsA)).toBe("Note A");
  expect(readMemoryContent("workspace", wsB)).toBe("Note B");

  const emptyRes = writeMemoryContentChecked("workspace", "Should not land in global", "");
  expect(emptyRes.ok).toBe(false);
  expect(emptyRes.saved).toBe(false);
  expect(readMemoryContent("global")).not.toContain("Should not land in global");
});

it("07 migrates legacy slug files idempotently with backup, blocks ambiguous auto-copy, and supports restore", () => {
  const wsDir = join(root, "mig-ws");
  const bakDir = join(root, "mig-bak");
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, "demo-alpha.md"), "Legacy note for owner\n", "utf8");

  // Ambiguous when two workspaces map to demo-alpha
  const amb = migrateLegacyWorkspaceMemory({
    workspacesDir: wsDir,
    backupsDir: bakDir,
    workspaceKey: "demo.alpha",
    knownWorkspaceKeys: ["demo.alpha", "demo-alpha"],
  });
  expect(amb.status).toBe("ambiguous");
  expect(amb.candidates).toEqual(["demo.alpha", "demo-alpha"]);
  expect(existsSync(amb.targetPath)).toBe(false);

  // Explicit owner selection migrates once and saves a backup
  const mig = migrateLegacyWorkspaceMemory({
    workspacesDir: wsDir,
    backupsDir: bakDir,
    workspaceKey: "demo.alpha",
    knownWorkspaceKeys: ["demo.alpha", "demo-alpha"],
    chosenOwnerKey: "demo.alpha",
  });
  expect(mig.status).toBe("migrated");
  expect(mig.backupPath && existsSync(mig.backupPath)).toBe(true);
  expect(readFileSync(mig.targetPath, "utf8")).toContain("Legacy note for owner");

  // Idempotent on second call
  const second = migrateLegacyWorkspaceMemory({
    workspacesDir: wsDir,
    backupsDir: bakDir,
    workspaceKey: "demo.alpha",
  });
  expect(second.status).toBe("already_migrated");

  // Backup restore works cleanly
  const restoreTarget = join(root, "restored.md");
  expect(restoreLegacyBackup(mig.backupPath!, restoreTarget)).toBe(true);
  expect(readFileSync(restoreTarget, "utf8")).toContain("Legacy note for owner");
});

it("07 rejects secrets without wiping valid notes and honors autoMemoryEnabled=false across save_memory and learning", () => {
  const valid = writeMemoryContentChecked("workspace", "Keep existing rule", "ws-safe");
  expect(valid.ok).toBe(true);

  const fake = "sk-" + "SYNTHETIC99887766";
  const blocked = writeMemoryContentChecked("workspace", `Secret ${fake}`, "ws-safe");
  expect(blocked.ok).toBe(false);
  expect(blocked.saved).toBe(false);
  expect(readMemoryContent("workspace", "ws-safe")).toBe("Keep existing rule");

  // handleSaveMemory with autoMemoryEnabled=false never reports saved=true
  const sent: Array<{ event: string; payload: unknown }> = [];
  const msgsOff: Array<{ role: string; tool_call_id?: string; content: string }> = [];
  handleSaveMemory({
    args: { note: "Should be skipped", scope: "workspace" },
    agentPrefs: { autoMemoryEnabled: false },
    workspaceId: "ws-off",
    localCwd: "",
    send: (event: string, payload: unknown) => sent.push({ event, payload }),
    chatMessages: msgsOff,
    call: { id: "tc-off" },
  } as never);
  expect(JSON.parse(msgsOff[0].content)).toMatchObject({ saved: false, skipped: true });
  expect(readMemoryContent("workspace", "ws-off")).toBe("");

  // handleSaveMemory with synthetic secret redacts SSE preview and blocks persistence
  const sentSec: Array<{ event: string; payload: unknown }> = [];
  const msgsSec: Array<{ role: string; tool_call_id?: string; content: string }> = [];
  handleSaveMemory({
    args: { note: `Use token ${fake}`, scope: "workspace" },
    agentPrefs: { autoMemoryEnabled: true },
    workspaceId: "ws-safe",
    localCwd: "",
    send: (event: string, payload: unknown) => sentSec.push({ event, payload }),
    chatMessages: msgsSec,
    call: { id: "tc-sec" },
  } as never);
  expect(JSON.stringify(sentSec)).not.toContain(fake);
  expect(JSON.parse(msgsSec[0].content)).toMatchObject({ saved: false, blocked: true });
  expect(readMemoryContent("workspace", "ws-safe")).toBe("Keep existing rule");

  // reflectAndLearnFromTurn with autoMemoryEnabled=false does zero writes on success, error, and aborted
  for (const outcome of ["success", "error", "aborted"] as const) {
    const res = reflectAndLearnFromTurn(
      {
        turnId: `t-${outcome}`,
        conversationId: "c-off",
        workspaceScope: "ws-off",
        turnMode: "coding",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 100,
        userPrompt: "Jangan pakai var lagi di proyek ini",
        modelPrimary: "m",
        modelUsed: "m",
        phaseReached: outcome === "aborted" ? "aborted" : outcome === "error" ? "failed" : "done",
        outcome,
        stepsCount: 1,
        assistantChars: 50,
        skillsActivated: [],
        memoriesRecalled: 0,
        guardsTriggered: [],
        failovers: [],
        tools: [],
        recoveredErrors: 0,
        unrecoveredErrors: 0,
      },
      {
        userMessage: "Jangan pakai var lagi di proyek ini",
        assistantReply: "Siap.",
        baseDataDir: root,
        autoMemoryEnabled: false,
      }
    );
    expect(res.correctionSaved).toBe(false);
    expect(res.episodeIndexed).toBe(false);
    expect(res.repoRulesSaved).toBe(0);
    expect(res.habitPromoted).toBeNull();
  }
});
