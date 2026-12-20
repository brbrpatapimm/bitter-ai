import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDynamicSessionDocsBlock,
  createStarterBitterMd,
  listManagedDocs,
  MAX_DYNAMIC_DOCS_CONTEXT_CHARS,
  readSessionDoc,
  saveManagedDoc,
  syncSessionPlanDoc,
  syncSessionTaskDocFromTurn,
  toggleSessionTaskItem,
} from "@/lib/session-docs";
import { computeTaskProgress } from "@/lib/session-docs-types";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTrace(overrides?: Partial<TurnTraceRecord>): TurnTraceRecord {
  return {
    turnId: "turn-1",
    conversationId: "conv-alpha",
    workspaceScope: "ws-1",
    turnMode: "coding",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:02.000Z",
    durationMs: 2000,
    userPrompt: "Add unit tests for docs API",
    modelPrimary: "mock-model",
    modelUsed: "mock-model",
    phaseReached: "done",
    outcome: "success",
    stepsCount: 2,
    assistantChars: 42,
    skillsActivated: [],
    memoriesRecalled: 0,
    failovers: [],
    tools: [
      { name: "edit_file", ok: true, target: "components/app/right-panel.tsx", durationMs: 120 },
      { name: "run_command", ok: true, target: "npm run test:unit", durationMs: 420 },
    ],
    recoveredErrors: 0,
    unrecoveredErrors: 0,
    guardsTriggered: [],
    ...overrides,
  };
}

describe("lib/session-docs — live per-session & conditional project/global docs", () => {
  it("syncs plan.md and task.md together and preserves checked items on subsequent plan updates", () => {
    const dataDir = makeTempDir("bitter-docs-data-");
    const { planContent, taskContent } = syncSessionPlanDoc(
      "conv-plan",
      {
        title: "Unified Panel",
        summary: "Clean vertical overview with live markdown docs.",
        steps: [
          { title: "Build session docs API", status: "done" },
          { title: "Redesign right panel", status: "in_progress" },
          { title: "Run full E2E suite", status: "pending" },
        ],
        status: "in_progress",
      },
      dataDir
    );

    expect(planContent).toContain("# Unified Panel");
    expect(planContent).toContain("- [x] Build session docs API");
    expect(planContent).toContain("- [/] Redesign right panel");
    expect(taskContent).toContain("- [x] Build session docs API");
    expect(computeTaskProgress(taskContent)).toEqual({ done: 1, total: 3, pct: 33 });

    // User manually checks step 2 via toggleSessionTaskItem
    const toggled = toggleSessionTaskItem("conv-plan", 1, dataDir);
    expect(toggled.ok).toBe(true);
    expect(computeTaskProgress(toggled.content)).toEqual({ done: 2, total: 3, pct: 67 });

    // Agent re-syncs plan: step 2 checked state is preserved
    const resynced = syncSessionPlanDoc(
      "conv-plan",
      {
        steps: [
          { title: "Build session docs API", status: "done" },
          { title: "Redesign right panel", status: "in_progress" },
          { title: "Run full E2E suite", status: "pending" },
        ],
      },
      dataDir
    );
    expect(computeTaskProgress(resynced.taskContent)).toEqual({ done: 2, total: 3, pct: 67 });
  });

  it("updates task.md after turns without clobbering existing plan checklist", () => {
    const dataDir = makeTempDir("bitter-docs-turn-");
    syncSessionPlanDoc(
      "conv-alpha",
      {
        title: "Refactor",
        steps: [{ title: "Polish header", status: "pending" }],
      },
      dataDir
    );

    const updated = syncSessionTaskDocFromTurn(makeTrace(), {
      userMessage: "Add unit tests for docs API",
      assistantReply: "Added tests and verified.",
      baseDataDir: dataDir,
    });

    expect(updated).toContain("- [ ] Polish header");
    expect(updated).toContain("- [x] Add unit tests for docs API");
    expect(updated).toContain("right-panel.tsx");
    expect(updated).toContain("npm run test:unit: PASS");
  });

  it("lists Session docs always and Project/Global docs strictly conditionally", () => {
    const dataDir = makeTempDir("bitter-docs-cond-data-");
    const emptyWs = makeTempDir("bitter-docs-empty-ws-");
    const fullWs = makeTempDir("bitter-docs-full-ws-");

    // Empty workspace + empty data dir -> only session docs appear, no project/global docs
    const emptySnap = listManagedDocs({
      conversationId: "conv-1",
      cwd: emptyWs,
      baseDataDir: dataDir,
    });
    expect(emptySnap.sessionDocs.map((d) => d.name)).toEqual(["task.md", "plan.md", "session.md"]);
    expect(emptySnap.projectDocs).toEqual([]);
    expect(emptySnap.globalDocs).toEqual([]);
    expect(emptySnap.canCreateBitterMd).toBe(true);

    // Create project & global docs -> appear conditionally
    fs.writeFileSync(path.join(fullWs, "BITTER.md"), "# Project Rules\n", "utf8");
    fs.writeFileSync(path.join(fullWs, "AGENTS.md"), "# Agent Rules\n", "utf8");
    fs.mkdirSync(path.join(dataDir, "memory", "curated"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "memory", "curated", "MEMORY.md"), "MIT license\n", "utf8");

    const fullSnap = listManagedDocs({
      conversationId: "conv-1",
      cwd: fullWs,
      baseDataDir: dataDir,
    });
    expect(fullSnap.projectDocs.map((d) => d.name)).toEqual(["BITTER.md", "AGENTS.md"]);
    expect(fullSnap.globalDocs.map((d) => d.name)).toEqual(["MEMORY.md"]);
    expect(fullSnap.canCreateBitterMd).toBe(false);
  });

  it("validates allowlist and blocks secrets when saving managed docs", () => {
    const dataDir = makeTempDir("bitter-docs-save-data-");
    const wsDir = makeTempDir("bitter-docs-save-ws-");

    const unknown = saveManagedDoc({
      docId: "../../etc/passwd",
      content: "nope",
      conversationId: "conv-1",
      cwd: wsDir,
      baseDataDir: dataDir,
    });
    expect(unknown.ok).toBe(false);

    const secretBlocked = saveManagedDoc({
      docId: "global:memory",
      content: "My token is sk-1234567890abcdef1234567890",
      baseDataDir: dataDir,
    });
    expect(secretBlocked.ok).toBe(false);

    const created = createStarterBitterMd(wsDir);
    expect(created.ok).toBe(true);
    expect(fs.existsSync(path.join(wsDir, "BITTER.md"))).toBe(true);

    const saved = saveManagedDoc({
      docId: "session:plan",
      content: "# Custom Plan\n- Step 1",
      conversationId: "conv-1",
      baseDataDir: dataDir,
    });
    expect(saved.ok).toBe(true);
    expect(readSessionDoc("conv-1", "plan", dataDir)).toContain("# Custom Plan");

    const block = buildDynamicSessionDocsBlock("conv-1", dataDir);
    expect(block).toContain("<session_plan>");
    expect(block.length).toBeLessThanOrEqual(MAX_DYNAMIC_DOCS_CONTEXT_CHARS);
  });
});
