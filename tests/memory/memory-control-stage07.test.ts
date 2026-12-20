import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeWorkspaceRow {
  id: string;
  name: string;
  user_id: string;
}

const fakeWorkspaces: FakeWorkspaceRow[] = [
  { id: "ws-alpha", name: "Project Alpha", user_id: "user-1" },
  { id: "ws-beta", name: "Project Beta", user_id: "user-1" },
  { id: "ws-foreign", name: "Other User Project", user_id: "user-2" },
];

function createFakeDb() {
  return {
    from(table: string) {
      const filters: Record<string, string> = {};
      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: string) {
          filters[col] = val;
          return builder;
        },
        async maybeSingle() {
          if (table !== "workspaces") return { data: null, error: null };
          const found =
            fakeWorkspaces.find(
              (w) =>
                (!filters.id || w.id === filters.id) &&
                (!filters.user_id || w.user_id === filters.user_id)
            ) ?? null;
          return { data: found ? { id: found.id, name: found.name } : null, error: null };
        },
      };
      return builder;
    },
  };
}

let activeUserId = "user-1";

vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({
    userId: activeUserId,
    email: `${activeUserId}@example.local`,
    db: createFakeDb(),
    via: "session" as const,
  })),
}));

vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: vi.fn(() => true),
}));

import { GET, POST } from "@/app/api/memory/route";
import { closeMemoryIndexDb } from "@/lib/memory/db";
import {
  MEMORY_TTL_MS,
  buildEpisodicMemoryPromptBlock,
  correctEpisodicMemory,
  deleteScopedMemoryById,
  invalidateStaleCodeFacts,
  listScopedEpisodicMemories,
  rebuildMemoryFtsIndex,
  recallRelevantMemories,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";

const tmpDirs: string[] = [];
const originalDataDir = process.env.BITTER_DATA_DIR;

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  activeUserId = "user-1";
});

afterEach(() => {
  const currentEnvDir = process.env.BITTER_DATA_DIR;
  if (currentEnvDir) closeMemoryIndexDb(currentEnvDir);
  if (originalDataDir === undefined) delete process.env.BITTER_DATA_DIR;
  else process.env.BITTER_DATA_DIR = originalDataDir;

  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    closeMemoryIndexDb(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Stage 07 PR3 — Provenance, TTL, File-Hash Invalidation & Restart Durability", () => {
  it("distinguishes preference, project fact, and hypothesis; enforces TTL; and never updates confirmedAt on read", () => {
    const dataDir = makeTempDir("bitter-mem-prov-");
    const t0 = Date.now();

    const pref = upsertEpisodicMemory({
      scope: "ws:prov",
      category: "preference",
      memoryKind: "preference",
      sourceKind: "user_confirmed",
      title: "Testing Preference",
      content: "Always run focused vitest suites first.",
      nowMs: t0,
      baseDataDir: dataDir,
    });
    const fact = upsertEpisodicMemory({
      scope: "ws:prov",
      category: "fact",
      memoryKind: "fact",
      sourceKind: "code_verified",
      title: "Runtime Port",
      content: "Local server listens on port 3000.",
      nowMs: t0,
      baseDataDir: dataDir,
    });
    const hyp = upsertEpisodicMemory({
      scope: "ws:prov",
      category: "episode",
      memoryKind: "hypothesis",
      sourceKind: "inferred",
      title: "Flaky Hypothesis",
      content: "Vitest timeout might stem from port 3000 contention.",
      nowMs: t0,
      baseDataDir: dataDir,
    });
    expect(pref.ok && fact.ok && hyp.ok).toBe(true);

    const listed = listScopedEpisodicMemories("ws:prov", { baseDataDir: dataDir, nowMs: t0 + 1000 });
    const prefRec = listed.find((m) => m.id === pref.id)!;
    const factRec = listed.find((m) => m.id === fact.id)!;
    const hypRec = listed.find((m) => m.id === hyp.id)!;

    expect(prefRec.memoryKind).toBe("preference");
    expect(prefRec.sourceKind).toBe("user_confirmed");
    expect(prefRec.confirmedAt).toBe(t0);
    expect(prefRec.expiresAt).toBeNull();

    expect(factRec.memoryKind).toBe("fact");
    expect(factRec.sourceKind).toBe("code_verified");
    expect(factRec.confirmedAt).toBeNull();
    expect(factRec.expiresAt).toBe(t0 + MEMORY_TTL_MS.fact!);

    expect(hypRec.memoryKind).toBe("hypothesis");
    expect(hypRec.sourceKind).toBe("inferred");
    expect(hypRec.confirmedAt).toBeNull();
    expect(hypRec.expiresAt).toBe(t0 + MEMORY_TTL_MS.hypothesis!);

    // Reading updates hitCount/lastUsedAt but NEVER changes confirmedAt
    const readLater = t0 + 60_000;
    const recalled = recallRelevantMemories("vitest port 3000", {
      workspaceScope: "ws:prov",
      baseDataDir: dataDir,
      nowMs: readLater,
      touchHits: true,
    });
    expect(recalled.length).toBe(3);
    expect(recalled.every((m) => Boolean(m.recallReason))).toBe(true);

    const afterRead = listScopedEpisodicMemories("ws:prov", { baseDataDir: dataDir, nowMs: readLater + 1000 });
    expect(afterRead.find((m) => m.id === pref.id)?.confirmedAt).toBe(t0);
    expect(afterRead.find((m) => m.id === fact.id)?.confirmedAt).toBeNull();
    expect(afterRead.find((m) => m.id === hyp.id)?.confirmedAt).toBeNull();

    // Prompt block does NOT label all memories as verified
    const prompt = buildEpisodicMemoryPromptBlock("vitest port 3000", "ws:prov", dataDir);
    expect(prompt.count).toBeGreaterThanOrEqual(2);
    expect(prompt.block).not.toMatch(/Verified relevant memories/i);
    expect(prompt.block).toContain("confirmed-preference/workspace");
    expect(prompt.block).toContain("unconfirmed-hypothesis/workspace");

    // After 15 days, hypothesis expires while fact & preference remain active
    const after15Days = t0 + 15 * 24 * 60 * 60 * 1000;
    const midRecall = recallRelevantMemories("vitest port 3000", {
      workspaceScope: "ws:prov",
      baseDataDir: dataDir,
      nowMs: after15Days,
    });
    expect(midRecall.some((m) => m.id === hyp.id)).toBe(false);
    expect(midRecall.some((m) => m.id === fact.id)).toBe(true);
    expect(midRecall.some((m) => m.id === pref.id)).toBe(true);

    // After 91 days, fact also expires while preference stays durable
    const after91Days = t0 + 91 * 24 * 60 * 60 * 1000;
    const lateRecall = recallRelevantMemories("vitest port 3000", {
      workspaceScope: "ws:prov",
      baseDataDir: dataDir,
      nowMs: after91Days,
    });
    expect(lateRecall.some((m) => m.id === fact.id)).toBe(false);
    expect(lateRecall.some((m) => m.id === pref.id)).toBe(true);
  });

  it("invalidates stale code facts both explicitly and automatically on disk file change", () => {
    const dataDir = makeTempDir("bitter-mem-code-");
    const repoDir = makeTempDir("bitter-mem-repo-");
    const targetFile = path.join(repoDir, "src", "config.ts");
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, "export const PORT = 3000;\n", "utf8");
    const v1Hash = crypto.createHash("sha256").update(fs.readFileSync(targetFile)).digest("hex");

    const saved = upsertEpisodicMemory({
      scope: "ws:code",
      category: "fact",
      memoryKind: "fact",
      sourceKind: "code_verified",
      title: "Config Port",
      content: "src/config.ts exports PORT = 3000.",
      filePath: "src/config.ts",
      fileHash: v1Hash,
      baseDataDir: dataDir,
    });
    expect(saved.ok).toBe(true);

    // Matches v1 on disk -> recalled
    const freshHits = recallRelevantMemories("config port", {
      workspaceScope: "ws:code",
      workspaceRoot: repoDir,
      baseDataDir: dataDir,
    });
    expect(freshHits).toHaveLength(1);

    // Modify file on disk -> recall automatically supersedes stale code fact
    fs.writeFileSync(targetFile, "export const PORT = 4000;\n", "utf8");
    const staleHits = recallRelevantMemories("config port", {
      workspaceScope: "ws:code",
      workspaceRoot: repoDir,
      baseDataDir: dataDir,
    });
    expect(staleHits).toEqual([]);
    expect(listScopedEpisodicMemories("ws:code", { baseDataDir: dataDir })).toEqual([]);

    // Explicit invalidation also works directly when new hash is known
    const saved2 = upsertEpisodicMemory({
      scope: "ws:code",
      category: "fact",
      memoryKind: "fact",
      sourceKind: "code_verified",
      title: "Config Port v2",
      content: "src/config.ts exports PORT = 4000.",
      filePath: "src/config.ts",
      fileHash: "hash-v2",
      baseDataDir: dataDir,
    });
    expect(saved2.ok).toBe(true);
    expect(
      invalidateStaleCodeFacts({
        scope: "ws:code",
        filePath: "src/config.ts",
        currentFileHash: "hash-v2",
        baseDataDir: dataDir,
      })
    ).toBe(0);
    expect(
      invalidateStaleCodeFacts({
        scope: "ws:code",
        filePath: "src/config.ts",
        currentFileHash: "hash-v3",
        baseDataDir: dataDir,
      })
    ).toBe(1);
    expect(listScopedEpisodicMemories("ws:code", { baseDataDir: dataDir })).toEqual([]);
  });

  it("keeps corrections and deletions effective after DB restart and FTS index rebuild", () => {
    const dataDir = makeTempDir("bitter-mem-rebuild-");
    const first = upsertEpisodicMemory({
      scope: "ws:rebuild",
      category: "fact",
      title: "Build Tool",
      content: "Project builds with webpack legacy config.",
      baseDataDir: dataDir,
    });
    const toDelete = upsertEpisodicMemory({
      scope: "ws:rebuild",
      category: "fact",
      title: "Temporary Note",
      content: "DeleteMeTokenXYZ should never return after rebuild.",
      baseDataDir: dataDir,
    });
    expect(first.ok && toDelete.ok).toBe(true);

    const corrected = correctEpisodicMemory({
      id: first.id!,
      scope: "ws:rebuild",
      newContent: "Project builds with vite modern config.",
      baseDataDir: dataDir,
    });
    expect(corrected.ok).toBe(true);
    expect(deleteScopedMemoryById(toDelete.id!, "ws:rebuild", dataDir)).toBe(true);

    // Restart + rebuild FTS5 index
    closeMemoryIndexDb(dataDir);
    expect(rebuildMemoryFtsIndex(dataDir)).toBe(true);

    const buildRecall = recallRelevantMemories("builds webpack vite", {
      workspaceScope: "ws:rebuild",
      baseDataDir: dataDir,
    });
    expect(buildRecall).toHaveLength(1);
    expect(buildRecall[0].content).toContain("vite modern config");
    expect(buildRecall[0].sourceKind).toBe("user_confirmed");
    expect(buildRecall[0].confirmedAt).not.toBeNull();

    const deletedRecall = recallRelevantMemories("DeleteMeTokenXYZ", {
      workspaceScope: "ws:rebuild",
      baseDataDir: dataDir,
    });
    expect(deletedRecall).toEqual([]);
  });
});

describe("Stage 07 PR3 — API Ownership Validation, Isolation, Export & Confirmed Wipe", () => {
  async function postJson(payload: Record<string, unknown>) {
    const req = new Request("http://127.0.0.1:3000/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const res = await POST(req);
    const data = await res.json();
    return { status: res.status, data };
  }

  it("enforces server-side workspace ownership, isolates A vs B exports, and requires project name + count for bulk wipe", async () => {
    const dataDir = makeTempDir("bitter-mem-api-");
    process.env.BITTER_DATA_DIR = dataDir;

    // 1. Foreign workspace access is denied server-side on GET and POST
    const foreignGet = await GET(new Request("http://127.0.0.1:3000/api/memory?workspaceId=ws-foreign"));
    expect(foreignGet.status).toBe(403);

    const foreignAdd = await postJson({
      action: "episodic_add",
      scopeType: "workspace",
      workspaceId: "ws-foreign",
      category: "fact",
      title: "Intrusion",
      content: "Should be blocked",
    });
    expect(foreignAdd.status).toBe(403);

    // 2. Add memories to Workspace A and Workspace B; reject secret
    const addA1 = await postJson({
      action: "episodic_add",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
      category: "preference",
      memoryKind: "preference",
      title: "Alpha Pref",
      content: "Alpha prefers terse TypeScript diffs.",
    });
    expect(addA1.status).toBe(200);
    expect(addA1.data.ok).toBe(true);

    const addA2 = await postJson({
      action: "episodic_add",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
      category: "fact",
      memoryKind: "fact",
      title: "Alpha Port",
      content: "Alpha runs on port 4100.",
    });
    expect(addA2.status).toBe(200);

    const addB1 = await postJson({
      action: "episodic_add",
      scopeType: "workspace",
      workspaceId: "ws-beta",
      category: "fact",
      memoryKind: "fact",
      title: "Beta Secret-Free Fact",
      content: "Beta runs on port 5200.",
    });
    expect(addB1.status).toBe(200);

    const badSecret = await postJson({
      action: "episodic_add",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
      category: "fact",
      title: "Leaked Token",
      content: "API key is sk-SYNTHETIC1234567890abcdef",
    });
    expect(badSecret.status).toBe(400);
    expect(JSON.stringify(badSecret.data)).not.toContain("sk-SYNTHETIC1234567890abcdef");

    // 3. Cross-workspace correction is rejected (cannot mutate Beta item via Alpha scope)
    const crossCorrect = await postJson({
      action: "episodic_correct",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
      id: addB1.data.id,
      newContent: "Tampered beta note",
    });
    expect(crossCorrect.status).toBe(404);

    // 4. Valid correction in Alpha overrides old note
    const validCorrect = await postJson({
      action: "episodic_correct",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
      id: addA2.data.id,
      newContent: "Alpha runs on port 4200.",
    });
    expect(validCorrect.status).toBe(200);
    expect(validCorrect.data.items.some((i: { content: string }) => i.content.includes("4200"))).toBe(true);
    expect(validCorrect.data.items.some((i: { content: string }) => i.content.includes("4100"))).toBe(false);

    // 5. Export isolates Alpha from Beta
    const exportA = await postJson({
      action: "episodic_export",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
    });
    expect(exportA.status).toBe(200);
    expect(exportA.data.count).toBe(2);
    expect(exportA.data.items.every((i: { title: string }) => i.title.startsWith("Alpha"))).toBe(true);

    // 6. Bulk wipe rejects wrong project name OR wrong item count (zero rows deleted)
    const wrongNameWipe = await postJson({
      action: "episodic_wipe_workspace",
      workspaceId: "ws-alpha",
      confirmWorkspaceName: "Wrong Name",
      expectedCount: 2,
    });
    expect(wrongNameWipe.status).toBe(400);

    const wrongCountWipe = await postJson({
      action: "episodic_wipe_workspace",
      workspaceId: "ws-alpha",
      confirmWorkspaceName: "Project Alpha",
      expectedCount: 1,
    });
    expect(wrongCountWipe.status).toBe(400);

    // Still 2 items in Alpha
    const getA = await GET(new Request("http://127.0.0.1:3000/api/memory?workspaceId=ws-alpha"));
    const getAData = await getA.json();
    expect(getAData.episodicMemories).toHaveLength(2);
    expect(getAData.deletionNotice).toMatch(/conversation history/i);

    // 7. Exact name + count wipes ONLY Alpha and reports honest deletion notice
    const okWipe = await postJson({
      action: "episodic_wipe_workspace",
      workspaceId: "ws-alpha",
      confirmWorkspaceName: "Project Alpha",
      expectedCount: 2,
    });
    expect(okWipe.status).toBe(200);
    expect(okWipe.data.deletedCount).toBe(2);
    expect(okWipe.data.deletionNotice).toMatch(/conversation history/i);
    expect(okWipe.data.deletionNotice).toMatch(/backup/i);

    // Restart + verify Alpha stays empty while Beta stays untouched
    closeMemoryIndexDb(dataDir);
    expect(rebuildMemoryFtsIndex(dataDir)).toBe(true);

    const exportAAfter = await postJson({
      action: "episodic_export",
      scopeType: "workspace",
      workspaceId: "ws-alpha",
    });
    expect(exportAAfter.data.count).toBe(0);

    const exportBAfter = await postJson({
      action: "episodic_export",
      scopeType: "workspace",
      workspaceId: "ws-beta",
    });
    expect(exportBAfter.data.count).toBe(1);
    expect(exportBAfter.data.items[0].content).toContain("port 5200");
  });
});
