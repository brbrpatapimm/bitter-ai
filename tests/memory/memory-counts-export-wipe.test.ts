import { afterAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeMemoryIndexDb, openMemoryIndexDb } from "@/lib/memory/db";
import {
  correctEpisodicMemory,
  countScopedActiveMemories,
  exportScopedMemories,
  listScopedEpisodicMemories,
  listScopedEpisodicMemoriesPage,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";
import { handleEpisodicControlPost } from "@/lib/memory/episodic-control";
import { canonicalWorkspaceEpisodicScope as scopeFor } from "@/lib/memory/workspace-identity";

const root = mkdtempSync(join(tmpdir(), "bitter-pr2-mem-"));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => root }));
afterAll(() => {
  closeMemoryIndexDb(root);
  rmSync(root, { recursive: true, force: true });
});

function populate(id: string, size: number) {
  const scope = scopeFor(id);
  for (let n = 1; n <= size; n++) {
    const saved = upsertEpisodicMemory({
      scope,
      category: "fact",
      title: `Example fact ${n}`,
      topicKey: `test-topic-${n}`,
      content: `A different observation for number ${n}`,
      baseDataDir: root,
    });
    expect(saved.ok).toBe(true);
  }
  const row = openMemoryIndexDb(root)!
    .prepare("SELECT COUNT(*) AS n FROM episodic_memories WHERE scope=? AND status='active'")
    .get(scope);
  expect(Number(row?.n)).toBe(size);
  return scope;
}

function authFor(id: string) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: { id, name: id }, error: null }),
  };
  return { userId: "test-owner", db: { from: () => query } } as never;
}

it("M4 separates active total count from pagination and lets Settings confirm a wipe of 101 active items", async () => {
  const id = "medium";
  const scope = populate(id, 101);

  const page = listScopedEpisodicMemoriesPage(scope, { limit: 100, offset: 0, baseDataDir: root });
  expect(page.items).toHaveLength(100);
  expect(page.totalCount).toBe(101);
  expect(page.hasMore).toBe(true);

  const listRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_list",
    scopeType: "workspace",
    workspaceId: id,
  });
  const listData = await listRes.json();
  expect(listData.items).toHaveLength(100);
  expect(listData.totalCount).toBe(101);
  expect(listData.hasMore).toBe(true);

  const shownCount = listScopedEpisodicMemories(scope, { baseDataDir: root }).length;
  const response = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_wipe_workspace",
    workspaceId: id,
    confirmWorkspaceName: id,
    expectedCount: shownCount,
  });
  const data = await response.json();
  expect({ shownCount, status: response.status, actualCount: data.actualCount }).toMatchObject({
    shownCount: 101,
    status: 200,
    actualCount: 101,
  });
  expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(0);
});

it.each([99, 100, 101, 249, 250, 251])(
  "M5 exports every active memory across boundaries (%i items) with exact ID set match",
  (size) => {
    const id = `export-size-${size}`;
    const scope = populate(id, size);
    const exported = exportScopedMemories(scope, root, { pageSize: 60 });
    expect(exported).toHaveLength(size);
    expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(size);

    const dbIds = openMemoryIndexDb(root)!
      .prepare("SELECT id FROM episodic_memories WHERE scope=? AND status='active' ORDER BY id ASC")
      .all(scope)
      .map((r) => Number(r.id));
    expect(exported.map((item) => item.id)).toEqual(dbIds);
  }
);

it("M6 refuses partial count 250 for 251 entries, blocks concurrent count drift, and separates active vs purged rows", async () => {
  const id = "large-wipe";
  const scope = populate(id, 251);

  // Add 1 superseded row so active=251 while total DB rows=252
  const firstId = exportScopedMemories(scope, root)[0].id;
  const corrected = correctEpisodicMemory({
    id: firstId,
    scope,
    newContent: "Updated observation for item 1",
    baseDataDir: root,
  });
  expect(corrected.ok).toBe(true);
  expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(251);

  // Refuses stale/partial count of 250 with zero deletions
  const staleRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_wipe_workspace",
    workspaceId: id,
    confirmWorkspaceName: id,
    expectedCount: 250,
  });
  const staleData = await staleRes.json();
  expect([400, 409], JSON.stringify({ status: staleRes.status, purgedRows: staleData.purgedRows })).toContain(
    staleRes.status
  );
  expect(staleData.actualCount).toBe(251);
  expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(251);

  // Simulate concurrent write after UI loaded count=251 -> now 252 active
  upsertEpisodicMemory({
    scope,
    category: "fact",
    title: "Concurrent addition",
    topicKey: "concurrent-252",
    content: "Added between list and confirm",
    baseDataDir: root,
  });
  const driftRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_wipe_workspace",
    workspaceId: id,
    confirmWorkspaceName: id,
    expectedCount: 251,
  });
  const driftData = await driftRes.json();
  expect(driftRes.status).toBe(400);
  expect(driftData.actualCount).toBe(252);
  expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(252);

  // Exact count 252 succeeds and distinguishes active deletedCount (252) from total purgedRows (253)
  const okRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_wipe_workspace",
    workspaceId: id,
    confirmWorkspaceName: id,
    expectedCount: 252,
  });
  const okData = await okRes.json();
  expect(okRes.status).toBe(200);
  expect(okData.deletedCount).toBe(252);
  expect(okData.purgedRows).toBe(253);
  expect(countScopedActiveMemories(scope, { baseDataDir: root })).toBe(0);
});
