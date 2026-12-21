import { afterAll, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendMemoryNote,
  buildAutoMemoryPromptBlock,
  readMemoryContent,
  writeAgentPreferences,
} from "@/lib/agent-context";
import {
  buildRelevantHabitsPromptBlock,
  listGlobalHabits,
  observeTurnForHabits,
  upsertGlobalHabit,
} from "@/lib/habits-engine";
import { closeMemoryIndexDb } from "@/lib/memory/db";
import { buildEpisodicMemoryPromptBlock } from "@/lib/memory/episodic";
import {
  canonicalWorkspaceEpisodicScope as scopeFor,
  discoverLegacyWorkspaceMemory,
  listPendingLegacyOwnership,
  migrateLegacyWorkspaceMemory,
} from "@/lib/memory/workspace-identity";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { handleManageHabits } from "@/lib/chat/tools/memory-tools";
import { loadTurnContextBlocks } from "@/lib/chat/turn-context-blocks";

const root = mkdtempSync(join(tmpdir(), "bitter-ad01-mem-"));
const authMock = {
  userId: "local-owner",
  db: { from: () => ({}) },
};

vi.mock("@/lib/mcp-store", () => ({
  getBitterDataDir: () => root,
  readMcpServers: () => [],
}));
vi.mock("@/lib/auth", () => ({
  resolveAuth: async () => authMock,
}));
vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: () => true,
}));

afterAll(() => {
  closeMemoryIndexDb(root);
  rmSync(root, { recursive: true, force: true });
});

function makeTrace(workspaceScope: string, turnId: string, userPrompt: string) {
  return {
    turnId,
    conversationId: workspaceScope,
    workspaceScope,
    turnMode: "coding" as const,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 10,
    userPrompt,
    modelPrimary: "mock",
    modelUsed: "mock",
    phaseReached: "done" as const,
    outcome: "success" as const,
    stepsCount: 1,
    assistantChars: 2,
    skillsActivated: [],
    memoriesRecalled: 0,
    guardsTriggered: [],
    failovers: [],
    tools: [],
    recoveredErrors: 0,
    unrecoveredErrors: 0,
  };
}

it("A4 honors project scope in episodic recall, habits, and final turn context blocks", () => {
  const userMessage = "Di proyek ini saja, selalu pakai PrismaAtlas untuk migrasi.";
  const alphaDir = join(root, "alpha");
  const betaDir = join(root, "beta");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });

  const saved = reflectAndLearnFromTurn(makeTrace(scopeFor("alpha"), "t-a4-01", userMessage), {
    userMessage,
    assistantReply: "OK",
    baseDataDir: root,
    cwd: alphaDir,
    skillsDir: join(root, "skills"),
    autoMemoryEnabled: true,
  });
  expect(saved.correctionSaved).toBe(true);

  const recall = (project: string) =>
    buildEpisodicMemoryPromptBlock("PrismaAtlas", scopeFor(project), root).block;
  expect(recall("alpha")).toContain("PrismaAtlas");
  expect(recall("beta")).not.toContain("PrismaAtlas");

  const betaHabits = buildRelevantHabitsPromptBlock({
    cwd: betaDir,
    toolProfile: "coding",
    userMessage: "Periksa migrasi",
    baseDataDir: root,
  });
  expect(betaHabits.promptBlock).not.toContain("PrismaAtlas");

  const alphaHabits = buildRelevantHabitsPromptBlock({
    cwd: alphaDir,
    toolProfile: "coding",
    userMessage: "Periksa migrasi",
    baseDataDir: root,
  });
  expect(alphaHabits.promptBlock).toContain("PrismaAtlas");

  const betaTurnBlocks = loadTurnContextBlocks({
    liveCatalog: { models: [], live: false },
    isLocalMode: true,
    localCwd: betaDir,
    message: "Periksa migrasi PrismaAtlas",
    classifiedToolProfile: "coding",
    agentPrefs: {
      autoMemoryEnabled: true,
      autoSubagentsEnabled: true,
      defaultEffort: "high",
      outputStyle: "concise",
      customStylePrompt: "",
      personalization: {
        traits: [],
        responseLength: "balanced",
        language: "auto",
        liveUpdate: "brief",
        customInstructions: "",
      },
      localOnlyPrivacyMode: false,
      customLocalLlmUrl: "",
    },
    conversationId: "conv-beta",
    workspaceId: "beta",
    effectiveEffort: "high",
    isPlanMode: false,
    planTrigger: null,
    planLang: "id",
  });
  expect(betaTurnBlocks.relevantHabits.promptBlock).not.toContain("PrismaAtlas");
  expect(betaTurnBlocks.episodicMemoryRecall.block).not.toContain("PrismaAtlas");
});

it("keeps explicit global habits active across A and B, and refuses promoting project-only rules without a workspace", () => {
  const dirA = join(root, "global-a");
  const dirB = join(root, "global-b");
  mkdirSync(dirA, { recursive: true });
  mkdirSync(dirB, { recursive: true });

  const globalMsg = "Di semua proyek, selalu cek typecheck sebelum commit.";
  const savedGlobal = reflectAndLearnFromTurn(makeTrace(scopeFor("global-a"), "t-glob-1", globalMsg), {
    userMessage: globalMsg,
    assistantReply: "OK",
    baseDataDir: root,
    cwd: dirA,
    skillsDir: join(root, "skills"),
    autoMemoryEnabled: true,
  });
  expect(savedGlobal.correctionSaved).toBe(true);
  expect(savedGlobal.habitPromoted).toBeTruthy();

  const habitsA = buildRelevantHabitsPromptBlock({
    cwd: dirA,
    workspaceScope: scopeFor("global-a"),
    toolProfile: "coding",
    userMessage: "commit perubahan",
    baseDataDir: root,
  });
  const habitsB = buildRelevantHabitsPromptBlock({
    cwd: dirB,
    workspaceScope: scopeFor("global-b"),
    toolProfile: "coding",
    userMessage: "commit perubahan",
    baseDataDir: root,
  });
  expect(habitsA.promptBlock).toContain("typecheck");
  expect(habitsB.promptBlock).toContain("typecheck");

  // Project-only directive without trusted workspace must NOT promote to global
  const orphanObs = observeTurnForHabits({
    userMessage: "Di proyek ini saja, selalu pakai OrphanToolX untuk lint.",
    baseDataDir: root,
  });
  expect(orphanObs.promotedHabit).toBeNull();
  expect(listGlobalHabits(root).some((h) => h.action.includes("OrphanToolX"))).toBe(false);

  // Manual manage_habits tool enforces the same server scope policy
  const msgs: Array<{ role: string; tool_call_id?: string; content: string }> = [];
  handleManageHabits({
    args: {
      action: "save",
      scope: "global",
      action_text: "Di proyek ini saja, selalu pakai ManualOrphanTool",
    },
    isLocalMode: true,
    agentPrefs: { autoMemoryEnabled: true },
    workspaceId: "",
    activeWorkspaceId: "",
    localCwd: "",
    toolTurn: { currentLocalCwd: "" },
    send: () => {},
    chatMessages: msgs,
    call: { id: "tc-mh-1" },
  } as never);
  expect(JSON.parse(msgs[0].content).ok).toBe(false);
  expect(listGlobalHabits(root).some((h) => h.action.includes("ManualOrphanTool"))).toBe(false);
});

it("isolates two different folders named app, preserves stack habits, and blocks ambiguous legacy basename habits", () => {
  const appOne = join(root, "org-one", "app");
  const appTwo = join(root, "org-two", "app");
  mkdirSync(appOne, { recursive: true });
  mkdirSync(appTwo, { recursive: true });
  writeFileSync(join(appTwo, "package.json"), '{"name":"app-two"}', "utf8");

  const oneSaved = observeTurnForHabits({
    userMessage: "Di proyek ini saja, selalu pakai EngineOneOnly untuk build.",
    cwd: appOne,
    baseDataDir: root,
  });
  expect(oneSaved.promotedHabit).not.toBeNull();
  expect(oneSaved.promotedHabit!.rootHash).toBeTruthy();

  const stackSaved = upsertGlobalHabit(
    {
      scope: "stack:node",
      trigger: "always",
      action: "Prefer npm test for Node workspaces",
      status: "confirmed",
    },
    root
  );
  expect(stackSaved.ok).toBe(true);

  const blockOne = buildRelevantHabitsPromptBlock({
    cwd: appOne,
    toolProfile: "coding",
    userMessage: "build project",
    baseDataDir: root,
  });
  const blockTwo = buildRelevantHabitsPromptBlock({
    cwd: appTwo,
    toolProfile: "coding",
    userMessage: "build project",
    baseDataDir: root,
  });

  expect(blockOne.promptBlock).toContain("EngineOneOnly");
  expect(blockTwo.promptBlock).not.toContain("EngineOneOnly");
  expect(blockTwo.promptBlock).toContain("Prefer npm test for Node workspaces");

  // Legacy basename-only [project:app] without rootHash is ignored when two `app` roots exist
  const habitsPath = join(root, "HABITS.md");
  const existingMd = readFileSync(habitsPath, "utf8");
  writeFileSync(
    habitsPath,
    `${existingMd}\n- [project:app | trigger:always | safety:auto | status:confirmed | id:h_legacy_app] LegacyAmbiguousAppRule\n`,
    "utf8"
  );

  const blockTwoAfterLegacy = buildRelevantHabitsPromptBlock({
    cwd: appTwo,
    knownWorkspaceRoots: [appOne, appTwo],
    toolProfile: "coding",
    userMessage: "build project",
    baseDataDir: root,
  });
  expect(blockTwoAfterLegacy.promptBlock).not.toContain("LegacyAmbiguousAppRule");
  expect(blockTwoAfterLegacy.ambiguousLegacyHabits.some((h) => h.id === "h_legacy_app")).toBe(true);
});

it("A5 keeps ambiguous legacy note unclaimed in both Settings->Chat and Chat->Settings orders, and persists needs_owner", () => {
  const wsDir = join(root, "memory", "workspaces");
  mkdirSync(wsDir, { recursive: true });

  // Order 1: Settings first -> Chat prompt
  const legacy1 = join(wsDir, "demo-alpha.md");
  writeFileSync(legacy1, "AMBIGUOUS_NOTE_09", "utf8");
  const knownWorkspaceKeys = ["demo.alpha", "demo-alpha"];
  expect(readMemoryContent("workspace", "demo.alpha", { knownWorkspaceKeys })).toBe("");
  expect(existsSync(legacy1)).toBe(true);

  // Persistent needs_owner blocks even a subsequent bare readMemoryContent without knownWorkspaceKeys
  expect(readMemoryContent("workspace", "demo.alpha")).toBe("");
  expect(existsSync(legacy1)).toBe(true);

  const prompt1 = buildAutoMemoryPromptBlock("demo.alpha");
  expect(prompt1).not.toContain("AMBIGUOUS_NOTE_09");
  expect(existsSync(legacy1)).toBe(true);
  expect(
    listPendingLegacyOwnership(join(root, "memory")).some((e) => e.legacySlug === "demo-alpha")
  ).toBe(true);

  // Order 2: Chat prompt & append first -> Settings
  const legacy2 = join(wsDir, "order-two.md");
  writeFileSync(legacy2, "AMBIGUOUS_CHAT_FIRST", "utf8");
  const promptBeforeSettings = buildAutoMemoryPromptBlock("order.two");
  expect(promptBeforeSettings).not.toContain("AMBIGUOUS_CHAT_FIRST");
  expect(existsSync(legacy2)).toBe(true);

  appendMemoryNote("New safe note", "workspace", "order.two");
  expect(existsSync(legacy2)).toBe(true);
  expect(readMemoryContent("workspace", "order.two", { allowLegacyMigration: false })).not.toContain(
    "AMBIGUOUS_CHAT_FIRST"
  );

  const discovery = discoverLegacyWorkspaceMemory({
    workspacesDir: wsDir,
    workspaceKey: "order-two",
    knownWorkspaceKeys: ["order.two", "order-two"],
  });
  expect(discovery.status).toBe("needs_owner");
  expect(discovery.preview).toContain("AMBIGUOUS_CHAT_FIRST");
});

it("recovers an unambiguous legacy note across two restarts, blocks failed workspace list queries, and respects autoMemoryEnabled=false", async () => {
  const wsDir = join(root, "memory", "workspaces");
  const bakDir = join(root, "memory", "backups");
  mkdirSync(wsDir, { recursive: true });

  // Failed workspace list query in GET /api/memory must NOT treat workspace as single owner
  const failedLegacy = join(wsDir, "list-fail.md");
  writeFileSync(failedLegacy, "MUST_NOT_MIGRATE_ON_LIST_ERR", "utf8");
  authMock.db = {
    from: () => ({
      select: (cols: string) => ({
        eq: () =>
          cols === "id"
            ? Promise.reject(new Error("db list failure"))
            : {
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: "list.fail", name: "List Fail" }, error: null }),
                }),
              },
      }),
    }),
  };
  const { GET, POST } = await import("@/app/api/memory/route");
  const failRes = await GET(new Request("http://localhost/api/memory?workspaceId=list.fail"));
  expect(failRes.status).toBe(200);
  const failJson = await failRes.json();
  expect(failJson.workspaceMemory).toBe("");
  expect(existsSync(failedLegacy)).toBe(true);

  // Unambiguous note recovery + 2 simulated restarts stays idempotent with single backup
  const uniqLegacy = join(wsDir, "unique-restart.md");
  writeFileSync(uniqLegacy, "UNIQUE_NOTE_RESTART_OK", "utf8");
  const mig1 = migrateLegacyWorkspaceMemory({
    workspacesDir: wsDir,
    backupsDir: bakDir,
    workspaceKey: "unique-restart",
    knownWorkspaceKeys: ["unique-restart"],
  });
  expect(mig1.status).toBe("migrated");
  expect(existsSync(uniqLegacy)).toBe(false);
  const backups1 = readdirSync(bakDir).filter((f) => f.startsWith("unique-restart."));
  expect(backups1).toHaveLength(1);

  // Restart 1 & Restart 2 reads
  expect(buildAutoMemoryPromptBlock("unique-restart")).toContain("UNIQUE_NOTE_RESTART_OK");
  expect(readMemoryContent("workspace", "unique-restart")).toContain("UNIQUE_NOTE_RESTART_OK");
  expect(readdirSync(bakDir).filter((f) => f.startsWith("unique-restart."))).toHaveLength(1);

  // Explicit owner confirmation via POST /api/memory resolves demo-alpha cleanly
  authMock.db = {
    from: () => ({
      select: (cols: string) => ({
        eq: () =>
          cols === "id"
            ? Promise.resolve({ data: [{ id: "demo.alpha" }, { id: "demo-alpha" }], error: null })
            : {
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: "demo.alpha", name: "Demo Alpha" }, error: null }),
                }),
              },
      }),
    }),
  };
  const resolveRes = await POST(
    new Request("http://localhost/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "resolve_legacy_owner", workspaceId: "demo.alpha", kind: "markdown" }),
    })
  );
  expect(resolveRes.status).toBe(200);
  const resolveJson = await resolveRes.json();
  expect(resolveJson.markdown.status).toBe("migrated");
  expect(buildAutoMemoryPromptBlock("demo.alpha")).toContain("AMBIGUOUS_NOTE_09");
  expect(buildAutoMemoryPromptBlock("demo-alpha")).not.toContain("AMBIGUOUS_NOTE_09");

  // Disabling autoMemoryEnabled prevents automatic prompt injection and reflection writes
  writeAgentPreferences({ autoMemoryEnabled: false });
  expect(buildAutoMemoryPromptBlock("unique-restart")).toBe("");
  const offRes = reflectAndLearnFromTurn(makeTrace(scopeFor("alpha"), "t-off-1", "Selalu pakai OffTool"), {
    userMessage: "Selalu pakai OffTool untuk semua tugas",
    assistantReply: "OK",
    baseDataDir: root,
    cwd: join(root, "alpha"),
    skillsDir: join(root, "skills"),
    autoMemoryEnabled: false,
  });
  expect(offRes.correctionSaved).toBe(false);
  expect(offRes.habitPromoted).toBeNull();
  writeAgentPreferences({ autoMemoryEnabled: true });
});
