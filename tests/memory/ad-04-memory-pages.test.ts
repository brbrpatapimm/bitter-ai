import { afterAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeMemoryIndexDb, openMemoryIndexDb } from "@/lib/memory/db";
import {
  buildEpisodicMemoryPromptBlock,
  encodeEpisodicCursor,
  listScopedEpisodicMemoriesPage,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";
import { handleEpisodicControlPost } from "@/lib/memory/episodic-control";
import { canonicalWorkspaceEpisodicScope as scopeFor } from "@/lib/memory/workspace-identity";

const root = mkdtempSync(join(tmpdir(), "bitter-ad04-pages-"));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => root }));
afterAll(() => {
  closeMemoryIndexDb(root);
  rmSync(root, { recursive: true, force: true });
});

function authFor(id: string) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: { id, name: id }, error: null }),
  };
  return { userId: "local-owner", db: { from: () => query } } as never;
}

function seed(id: string, count: number, options?: { sameTimestamp?: number }) {
  const scope = scopeFor(id);
  for (let n = 1; n <= count; n++) {
    const res = upsertEpisodicMemory({
      scope,
      category: "fact",
      title: `Local fixture ${n}`,
      topicKey: `number-${n}`,
      content: `Sample record number ${n}`,
      baseDataDir: root,
      nowMs: options?.sameTimestamp,
    });
    expect(res.ok).toBe(true);
  }
  return scope;
}

it("A6 reaches item 101 via second episodic_list page without deleting or exporting anything", async () => {
  const id = "page-test";
  seed(id, 101);
  const auth = authFor(id);

  const list = async (offset: number, limit = 100) => {
    const response = await handleEpisodicControlPost(auth, {
      action: "episodic_list",
      scopeType: "workspace",
      workspaceId: id,
      offset,
      limit,
    });
    expect(response.status).toBe(200);
    return await response.json();
  };

  const first = await list(0);
  expect(first.totalCount).toBe(101);
  expect(first.items).toHaveLength(100);
  expect(first.hasMore).toBe(true);
  expect(first.nextOffset).toBe(100);
  expect(first.nextCursor).toBeTruthy();

  const second = await list(first.nextOffset);
  expect(second.items).toHaveLength(1);
  expect(second.hasMore).toBe(false);
  expect(second.nextOffset).toBeNull();

  const ids = new Set([...first.items, ...second.items].map((item: { id: number }) => item.id));
  expect(ids.size).toBe(101);
});

it.each([0, 1, 99, 100, 101, 250, 251])(
  "paginates boundary size %i completely with offset and stable cursor without duplicates",
  async (size) => {
    const id = `bound-${size}`;
    const fixedNow = Date.now();
    seed(id, size, { sameTimestamp: fixedNow });
    const auth = authFor(id);

    // Offset walk
    const offsetIds: number[] = [];
    let offset = 0;
    for (;;) {
      const res = await handleEpisodicControlPost(auth, {
        action: "episodic_list",
        scopeType: "workspace",
        workspaceId: id,
        offset,
        limit: 100,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.totalCount).toBe(size);
      offsetIds.push(...data.items.map((x: { id: number }) => x.id));
      if (!data.hasMore) break;
      offset = data.nextOffset;
    }
    expect(new Set(offsetIds).size).toBe(size);
    expect(offsetIds).toHaveLength(size);

    // Cursor walk with identical timestamps (tie-breaker by id DESC)
    const cursorIds: number[] = [];
    let cursor: string | undefined;
    for (;;) {
      const res = await handleEpisodicControlPost(auth, {
        action: "episodic_list",
        scopeType: "workspace",
        workspaceId: id,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      cursorIds.push(...data.items.map((x: { id: number }) => x.id));
      if (!data.hasMore) break;
      cursor = data.nextCursor;
    }
    expect(new Set(cursorIds).size).toBe(size);
    expect(cursorIds).toEqual(offsetIds);
  }
);

it("excludes expired rows, rejects foreign-scope cursors, handles recall reordering, and keeps deleted items gone", async () => {
  const id = "edge-pages";
  const fixedNow = Date.now();
  const scope = seed(id, 5, { sameTimestamp: fixedNow });

  // Insert 1 already-expired entry
  upsertEpisodicMemory({
    scope,
    category: "fact",
    title: "Expired entry",
    topicKey: "expired-only",
    content: "Should not appear in pages",
    baseDataDir: root,
    expiresAt: Date.now() - 10_000,
  });

  const page1 = listScopedEpisodicMemoriesPage(scope, { limit: 2, offset: 0, baseDataDir: root });
  expect(page1.totalCount).toBe(5);
  expect(page1.items).toHaveLength(2);
  expect(page1.hasMore).toBe(true);

  // Cursor bound to another scope is rejected with 400
  const foreignCursor = encodeEpisodicCursor({
    scope: scopeFor("other-ws"),
    lastUsedAt: 1_700_000_000_000,
    id: 999,
  });
  const foreignRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_list",
    scopeType: "workspace",
    workspaceId: id,
    cursor: foreignCursor,
  });
  expect(foreignRes.status).toBe(400);

  // Recall updates last_used_at / order on item 1; subsequent page walk still reaches all 5 unique IDs
  buildEpisodicMemoryPromptBlock("Sample record number 1", scope, root);
  const allSeen = new Set<number>();
  let nextOffset: number | null = 0;
  while (nextOffset !== null) {
    const p = listScopedEpisodicMemoriesPage(scope, { limit: 2, offset: nextOffset, baseDataDir: root });
    for (const item of p.items) allSeen.add(item.id);
    nextOffset = p.nextOffset;
  }
  expect(allSeen.size).toBe(5);

  // Deleting an item removes it permanently from every subsequent page
  const deletedId = page1.items[0].id;
  const delRes = await handleEpisodicControlPost(authFor(id), {
    action: "episodic_delete",
    scopeType: "workspace",
    workspaceId: id,
    id: deletedId,
  });
  expect(delRes.status).toBe(200);
  const delJson = await delRes.json();
  expect(delJson.totalCount).toBe(4);
  expect(delJson.items.some((x: { id: number }) => x.id === deletedId)).toBe(false);

  // Verify DB active non-expired count matches
  const row = openMemoryIndexDb(root)!
    .prepare(
      "SELECT COUNT(*) AS n FROM episodic_memories WHERE scope=? AND status='active' AND (expires_at IS NULL OR expires_at > ?)"
    )
    .get(scope, Date.now());
  expect(Number(row?.n)).toBe(4);
});
