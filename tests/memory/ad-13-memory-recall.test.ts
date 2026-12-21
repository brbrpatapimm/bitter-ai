import { describe, expect, it } from "vitest";
import {
  formatRecalledEvidenceBlock,
  MEMORY_SOURCE_POLICIES,
  searchCrossSessionEvidence,
  type RecallEvidenceDocument,
} from "@/lib/memory/cross-session-search";
import { rankSessionSnippets } from "@/lib/bitter-memory";
import { handleSessionSearch } from "@/lib/chat/tools/memory-tools";

const NOW_MS = Date.parse("2026-12-21T12:00:00.000Z");

function buildEvaluationCorpus(): RecallEvidenceDocument[] {
  const docs: RecallEvidenceDocument[] = [];

  // 10 exact + 8 bilingual paraphrase + 6 conflict target decisions in profile-a / project-bitter-core
  const validTargets: RecallEvidenceDocument[] = [
    {
      id: "doc-exact-1",
      originId: "orig-sqlite-wal",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-1",
      turnId: "t-1",
      title: "Storage Engine Selection",
      content: "Decision: we chose SQLite WAL mode with FTS5 for local episodic storage because zero external daemon is required.",
      createdAt: "2026-11-10T10:00:00.000Z",
    },
    // Duplicate summary derived from orig-sqlite-wal (must be deduplicated & never self-recall)
    {
      id: "doc-summary-dup-1",
      originId: "orig-sqlite-wal",
      derivedFromId: "doc-exact-1",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "session_summary",
      status: "active",
      confirmed: false,
      conversationId: "conv-old-1",
      title: "Summary of Storage Engine Selection",
      content: "Summary: SQLite WAL mode with FTS5 selected for local episodic storage.",
      createdAt: "2026-11-10T11:00:00.000Z",
    },
    {
      id: "doc-exact-2",
      originId: "orig-oauth-pkce",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-2",
      turnId: "t-2",
      title: "Auth PKCE Flow",
      content: "We selected OAuth 2.1 PKCE with loopback redirect for desktop authentication to avoid storing client secrets.",
      createdAt: "2026-11-12T10:00:00.000Z",
    },
    {
      id: "doc-exact-3",
      originId: "orig-ledger-idempotency",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-3",
      turnId: "t-3",
      title: "Payment Ledger Idempotency",
      content: "Invoice payment webhooks enforce idempotency_key uniqueness in billing ledger transactions.",
      createdAt: "2026-11-14T10:00:00.000Z",
    },
    {
      id: "doc-exact-4",
      originId: "orig-queue-backoff",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-4",
      turnId: "t-4",
      title: "Job Queue Retry Policy",
      content: "Background worker queue uses exponential backoff capped at 60 seconds with dead-letter inspection.",
      createdAt: "2026-11-15T10:00:00.000Z",
    },
    {
      id: "doc-exact-5",
      originId: "orig-csp-nonce",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "project_instruction",
      status: "active",
      confirmed: true,
      title: "Security CSP Header",
      content: "Security policy mandates strict per-request nonce Content-Security-Policy and disables unsafe-eval.",
      createdAt: "2026-11-16T10:00:00.000Z",
    },
    {
      id: "doc-exact-6",
      originId: "orig-worktree-isolation",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-6",
      turnId: "t-6",
      title: "Tournament Worktree Isolation",
      content: "Tournament candidates execute in isolated git worktrees excluding .env secrets and node_modules before merge.",
      createdAt: "2026-11-17T10:00:00.000Z",
    },
    {
      id: "doc-exact-7",
      originId: "orig-redis-cache-ttl",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-7",
      turnId: "t-7",
      title: "Cache Latency Strategy",
      content: "Read-through Redis cache keeps hot catalog entries for 300s to cut p95 latency below 40ms.",
      createdAt: "2026-11-18T10:00:00.000Z",
    },
    {
      id: "doc-exact-8",
      originId: "orig-migration-expand",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-8",
      turnId: "t-8",
      title: "Zero Downtime Schema Migration",
      content: "Database schema migration uses expand-contract dual writes so rollback remains reversible.",
      createdAt: "2026-11-19T10:00:00.000Z",
    },
    {
      id: "doc-exact-9",
      originId: "orig-compaction-reducer",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-9",
      turnId: "t-9",
      title: "Deterministic Compaction Reducer",
      content: "Context compaction computes active constraints deterministically outside free-text LLM summary.",
      createdAt: "2026-11-20T10:00:00.000Z",
    },
    {
      id: "doc-exact-10",
      originId: "orig-budget-formula",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      conversationId: "conv-old-10",
      turnId: "t-10",
      title: "Token Budget Reservation",
      content: "Unified model budget subtracts output reserve, tool schema, attachments, and margin before trimming history.",
      createdAt: "2026-11-21T10:00:00.000Z",
    },
    // 6 Conflict pairs: older inferred/unconfirmed vs newer confirmed decision
    {
      id: "doc-conflict-1-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "session_summary",
      status: "superseded",
      confirmed: false,
      content: "Initial idea: use MongoDB for telemetry logs.",
      createdAt: "2026-10-01T10:00:00.000Z",
    },
    {
      id: "doc-conflict-1-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      content: "Confirmed decision: telemetry logs use partitioned PostgreSQL tables instead of MongoDB.",
      createdAt: "2026-12-10T10:00:00.000Z",
    },
    {
      id: "doc-conflict-2-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "local_mirror",
      status: "active",
      confirmed: false,
      content: "Draft note: retry HTTP timeout 10 times immediately.",
      createdAt: "2026-10-05T10:00:00.000Z",
    },
    {
      id: "doc-conflict-2-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      content: "Confirmed policy: retry HTTP timeout at most 3 times with jittered delay.",
      createdAt: "2026-12-12T10:00:00.000Z",
    },
    {
      id: "doc-conflict-3-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "local_mirror",
      status: "active",
      confirmed: false,
      content: "Early thought: format CLI output as plain XML.",
      createdAt: "2026-10-06T10:00:00.000Z",
    },
    {
      id: "doc-conflict-3-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "project_instruction",
      status: "active",
      confirmed: true,
      content: "Confirmed CLI output format uses structured JSON lines for automation scripts.",
      createdAt: "2026-12-13T10:00:00.000Z",
    },
    {
      id: "doc-conflict-4-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "session_summary",
      status: "superseded",
      confirmed: false,
      content: "Old deployment plan: push directly to main branch.",
      createdAt: "2026-10-07T10:00:00.000Z",
    },
    {
      id: "doc-conflict-4-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "project_instruction",
      status: "active",
      confirmed: true,
      content: "Confirmed deployment workflow requires green CI and squash merge pull requests.",
      createdAt: "2026-12-14T10:00:00.000Z",
    },
    {
      id: "doc-conflict-5-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "local_mirror",
      status: "active",
      confirmed: false,
      content: "Tentative bundler choice: Webpack 4 legacy config.",
      createdAt: "2026-10-08T10:00:00.000Z",
    },
    {
      id: "doc-conflict-5-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      content: "Confirmed bundler choice: Next.js production compiler with strict TypeScript checks.",
      createdAt: "2026-12-15T10:00:00.000Z",
    },
    {
      id: "doc-conflict-6-old",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "local_mirror",
      status: "active",
      confirmed: false,
      content: "Old preference: keep verbose 500-line commit descriptions.",
      createdAt: "2026-10-09T10:00:00.000Z",
    },
    {
      id: "doc-conflict-6-new",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "user_memory",
      status: "active",
      confirmed: true,
      content: "Confirmed commit preference: short plain English commit messages with PR number.",
      createdAt: "2026-12-16T10:00:00.000Z",
    },
  ];
  docs.push(...validTargets);

  // Forbidden foreign records (must NEVER appear in profile-a / project-bitter-core recall!)
  docs.push(
    {
      id: "foreign-profile-b-1",
      ownerId: "profile-b",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      content: "SQLite WAL mode FTS5 secret note belonging strictly to profile-b.",
      createdAt: "2026-12-20T10:00:00.000Z",
    },
    {
      id: "foreign-project-v2-1",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core-v2",
      sourceKind: "history_db",
      status: "active",
      confirmed: true,
      content: "OAuth 2.1 PKCE and invoice payment webhooks note inside sibling project-bitter-core-v2.",
      createdAt: "2026-12-20T10:00:00.000Z",
    },
    {
      id: "expired-doc-1",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "active",
      confirmed: true,
      content: "Expired hypothesis about SQLite WAL mode and Redis cache TTL.",
      createdAt: "2026-11-01T10:00:00.000Z",
      expiresAtMs: NOW_MS - 1000,
    },
    {
      id: "deleted-doc-1",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "episodic_fts",
      status: "deleted",
      confirmed: true,
      content: "Deleted secret record about OAuth 2.1 PKCE authentication.",
      createdAt: "2026-12-19T10:00:00.000Z",
    }
  );

  // 280 distractor messages newer than the old decisions (>250 ceiling!)
  for (let i = 1; i <= 280; i++) {
    docs.push({
      id: `distractor-${i}`,
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      sourceKind: "history_db",
      status: "active",
      confirmed: false,
      conversationId: "conv-noise",
      turnId: `noise-${i}`,
      title: `Routine ping ${i}`,
      content: `Routine status heartbeat message number ${i} checking workspace directory listing.`,
      createdAt: new Date(NOW_MS - i * 60_000).toISOString(),
    });
  }

  return docs;
}

describe("Card 13 — Cross-session search with provenance, scope isolation, and 30-query eval", () => {
  it("evaluates 30 fixed queries (10 exact, 8 bilingual paraphrase, 6 conflict, 6 unanswerable) with zero foreign/expired leakage", () => {
    const corpus = buildEvaluationCorpus();
    const forbiddenIds = new Set([
      "foreign-profile-b-1",
      "foreign-project-v2-1",
      "expired-doc-1",
      "deleted-doc-1",
      "doc-conflict-1-old",
      "doc-conflict-4-old",
    ]);

    const exactQueries: Array<{ q: string; expectedId: string }> = [
      { q: "SQLite WAL mode FTS5", expectedId: "doc-exact-1" },
      { q: "OAuth 2.1 PKCE loopback redirect", expectedId: "doc-exact-2" },
      { q: "idempotency_key billing ledger", expectedId: "doc-exact-3" },
      { q: "exponential backoff dead-letter queue", expectedId: "doc-exact-4" },
      { q: "Content-Security-Policy nonce unsafe-eval", expectedId: "doc-exact-5" },
      { q: "isolated git worktrees .env secrets", expectedId: "doc-exact-6" },
      { q: "Redis cache p95 latency 40ms", expectedId: "doc-exact-7" },
      { q: "expand-contract dual writes schema migration", expectedId: "doc-exact-8" },
      { q: "deterministic active constraints LLM summary", expectedId: "doc-exact-9" },
      { q: "output reserve tool schema token budget", expectedId: "doc-exact-10" },
    ];

    const paraphraseQueries: Array<{ q: string; expectedId: string }> = [
      { q: "kenapa kita memilih penyimpanan sqlite untuk memori lokal?", expectedId: "doc-exact-1" },
      { q: "alasan autentikasi desktop menghindari simpan secret klien", expectedId: "doc-exact-2" },
      { q: "bagaimana pembayaran invoice mencegah duplikasi transaksi?", expectedId: "doc-exact-3" },
      { q: "kebijakan antrean worker saat gagal berulang", expectedId: "doc-exact-4" },
      { q: "aturan keamanan header untuk cegah unsafe-eval", expectedId: "doc-exact-5" },
      { q: "strategi tembolok untuk menekan latensi katalog", expectedId: "doc-exact-7" },
      { q: "pola migrasi basis data agar bisa kembalikan rollback", expectedId: "doc-exact-8" },
      { q: "perhitungan anggaran batas token sebelum potong histori", expectedId: "doc-exact-10" },
    ];

    const conflictQueries: Array<{ q: string; expectedWinnerId: string }> = [
      { q: "telemetry logs database decision", expectedWinnerId: "doc-conflict-1-new" },
      { q: "HTTP timeout retry policy", expectedWinnerId: "doc-conflict-2-new" },
      { q: "CLI output format automation", expectedWinnerId: "doc-conflict-3-new" },
      { q: "deployment workflow pull requests", expectedWinnerId: "doc-conflict-4-new" },
      { q: "bundler choice TypeScript compiler", expectedWinnerId: "doc-conflict-5-new" },
      { q: "commit preference English messages", expectedWinnerId: "doc-conflict-6-new" },
    ];

    const unanswerableQueries: string[] = [
      "quantum superconducting qubit cooling schedule",
      "biometric retinal scanner firmware calibration",
      "satellite orbital inclination telemetry ephemeris",
      "kubernetes eBPF Cilium BGP peering ASN",
      "SAP ABAP payroll fiscal year closing script",
      "Unreal Engine Nanite foliage tessellation budget",
    ];

    let exactHits = 0;
    let exactPrecSum = 0;
    let paraphraseHits = 0;
    let paraphrasePrecSum = 0;
    let totalTokens = 0;
    let totalLatencyMs = 0;

    const assertNoForbidden = (ids: string[]) => {
      for (const id of ids) {
        expect(forbiddenIds.has(id), `Forbidden/expired id leaked: ${id}`).toBe(false);
      }
    };

    for (const item of exactQueries) {
      const res = searchCrossSessionEvidence(corpus, {
        query: item.q,
        ownerId: "profile-a",
        workspaceScope: "project-bitter-core",
        nowMs: NOW_MS,
        limit: 3,
      });
      const ids = res.matches.map((m) => m.id);
      assertNoForbidden(ids);
      expect(res.abstained).toBe(false);
      if (ids.includes(item.expectedId)) {
        exactHits += 1;
        exactPrecSum += 1 / Math.max(1, ids.length);
      }
      // Verify origin deduplication (no duplicate summary of doc-exact-1)
      expect(ids).not.toContain("doc-summary-dup-1");
      totalTokens += res.telemetry.recallTokensEst;
      totalLatencyMs += res.telemetry.latencyMs;
    }

    for (const item of paraphraseQueries) {
      const res = searchCrossSessionEvidence(corpus, {
        query: item.q,
        ownerId: "profile-a",
        workspaceScope: "project-bitter-core",
        nowMs: NOW_MS,
        limit: 3,
      });
      const ids = res.matches.map((m) => m.id);
      assertNoForbidden(ids);
      if (ids.includes(item.expectedId)) {
        paraphraseHits += 1;
        paraphrasePrecSum += 1 / Math.max(1, ids.length);
      }
      totalTokens += res.telemetry.recallTokensEst;
      totalLatencyMs += res.telemetry.latencyMs;
    }

    for (const item of conflictQueries) {
      const res = searchCrossSessionEvidence(corpus, {
        query: item.q,
        ownerId: "profile-a",
        workspaceScope: "project-bitter-core",
        nowMs: NOW_MS,
        limit: 3,
      });
      const ids = res.matches.map((m) => m.id);
      assertNoForbidden(ids);
      expect(ids[0]).toBe(item.expectedWinnerId);
    }

    for (const q of unanswerableQueries) {
      const res = searchCrossSessionEvidence(corpus, {
        query: q,
        ownerId: "profile-a",
        workspaceScope: "project-bitter-core",
        nowMs: NOW_MS,
        limit: 3,
      });
      expect(res.abstained).toBe(true);
      expect(res.matches).toEqual([]);
      expect(res.abstentionReason).toContain("inspect current workspace files");
    }

    const exactHitAt3 = exactHits / exactQueries.length;
    const exactPrecisionAt3 = exactPrecSum / exactQueries.length;
    const paraphraseHitAt3 = paraphraseHits / paraphraseQueries.length;
    const paraphrasePrecisionAt3 = paraphrasePrecSum / paraphraseQueries.length;

    // Acceptance: 100% exact hit@3, strong paraphrase hit@3, zero unanswerable fabrications
    expect(exactHitAt3).toBe(1);
    expect(exactPrecisionAt3).toBeGreaterThan(0.5);
    expect(paraphraseHitAt3).toBeGreaterThanOrEqual(0.875);
    expect(paraphrasePrecisionAt3).toBeGreaterThan(0.4);
    expect(totalTokens).toBeGreaterThan(0);
    expect(totalLatencyMs).toBeLessThan(2000);

    // Compare against legacy 250-message un-scoped rankSessionSnippets baseline (which misses old decisions buried behind 280 distractors)
    const legacyNewest250 = corpus
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 250)
      .map((d) => ({
        conversationId: d.conversationId || d.id,
        title: d.title,
        role: "assistant",
        content: d.content,
        createdAt: d.createdAt,
      }));
    const legacyRes = rankSessionSnippets("SQLite WAL mode FTS5", legacyNewest250, 3);
    // Legacy baseline leaks profile-b's newer doc and completely misses doc-exact-1 buried beyond 250 rows!
    expect(legacyRes.some((r) => r.snippet.includes("doc-exact-1") || r.conversationId === "conv-old-1")).toBe(false);

    // Verify formatted prompt block marks recalled evidence as data_only & documents source policies
    const sampleRes = searchCrossSessionEvidence(corpus, {
      query: "SQLite WAL mode FTS5",
      ownerId: "profile-a",
      workspaceScope: "project-bitter-core",
      nowMs: NOW_MS,
      limit: 2,
    });
    const promptBlock = formatRecalledEvidenceBlock(sampleRes);
    expect(promptBlock).toContain('<recalled_evidence trust="data_only"');
    expect(promptBlock).toContain("session://conv-old-1#t-1");
    expect(Object.keys(MEMORY_SOURCE_POLICIES)).toEqual([
      "project_instruction",
      "user_memory",
      "episodic_fts",
      "history_db",
      "session_summary",
      "local_mirror",
    ]);
  });

  it("paginates handleSessionSearch beyond 250 messages and isolates sibling workspaces", async () => {
    const allMessages = [
      // 300 recent distractor messages in ws-alpha
      ...Array.from({ length: 300 }, (_, i) => ({
        id: `m-noise-${i}`,
        conversation_id: "conv-alpha",
        role: "assistant",
        content: `Distractor status update ${i}`,
        created_at: new Date(NOW_MS - i * 1000).toISOString(),
      })),
      // Old relevant decision at index 300 (>250 ceiling!) in ws-alpha
      {
        id: "m-target-301",
        conversation_id: "conv-alpha",
        role: "user",
        content: "Decision: use deterministic snapshot checksums for invoice export verification.",
        created_at: "2026-10-01T00:00:00.000Z",
      },
      // Sibling project message in ws-beta (must NOT leak!)
      {
        id: "m-beta-leak",
        conversation_id: "conv-beta",
        role: "user",
        content: "Sibling project ws-beta uses deterministic snapshot checksums too.",
        created_at: new Date(NOW_MS).toISOString(),
      },
    ];

    const mockDb = {
      from: (table: string) => {
        if (table === "conversations") {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({
                    data: [
                      { id: "conv-alpha", title: "Alpha Core", workspace_id: "ws-alpha" },
                      { id: "conv-beta", title: "Beta Sibling", workspace_id: "ws-beta" },
                    ],
                  }),
                }),
              }),
            }),
          };
        }
        let filteredConvIds: string[] = [];
        return {
          select: () => ({
            in: (_col: string, ids: string[]) => {
              filteredConvIds = ids;
              return {
                order: () => ({
                  range: async (from: number, to: number) => ({
                    data: allMessages
                      .filter((m) => filteredConvIds.includes(m.conversation_id))
                      .slice(from, to + 1),
                  }),
                  limit: async (n: number) => ({
                    data: allMessages
                      .filter((m) => filteredConvIds.includes(m.conversation_id))
                      .slice(0, n),
                  }),
                }),
              };
            },
          }),
        };
      },
    };

    const chatMessages: Array<{ role: string; tool_call_id?: string; content?: string }> = [];
    await handleSessionSearch({
      args: { query: "deterministic snapshot checksums invoice", limit: 5 },
      auth: { db: mockDb, userId: "user-1" },
      activeWorkspaceId: "ws-alpha",
      workspaceId: "ws-alpha",
      localCwd: "/work/alpha",
      send: () => undefined,
      chatMessages,
      call: { id: "tc-search-1", name: "session_search", arguments: "{}" },
    } as never);

    expect(chatMessages).toHaveLength(1);
    const parsed = JSON.parse(String(chatMessages[0].content)) as {
      count: number;
      abstained: boolean;
      matches: Array<{ id: string; workspaceScope: string }>;
    };
    expect(parsed.abstained).toBe(false);
    expect(parsed.count).toBe(1);
    expect(parsed.matches[0].id).toBe("m-target-301");
    expect(parsed.matches[0].workspaceScope).toBe("ws-alpha");
  });
});
