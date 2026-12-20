import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readChatEventStream } from "@/components/app/shell/read-chat-event-stream";
import { abortableSleep } from "@/lib/chat/abortable-sleep";
import { closeMemoryIndexDb, openMemoryIndexDb } from "@/lib/memory/db";
import { listScopedEpisodicMemories, upsertEpisodicMemory } from "@/lib/memory/episodic";
import {
  clearProviderRateLimit,
  getProviderRateLimitState,
  parseRetryAfterMs,
  recordProviderRateLimit,
} from "@/lib/provider-queue";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  clearProviderRateLimit("prov-t08", "synthetic-key-t08");
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    closeMemoryIndexDb(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 10 Failure Matrix — Mid-Stream Drop, 429 Retry/Stop & SQLite Lock Recovery", () => {
  it("T07: preserves partial streamed text, records error, and avoids fake completion on mid-stream disconnect", async () => {
    const encoder = new TextEncoder();
    let pullCount = 0;
    const flakyStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(
            encoder.encode(`event: delta\ndata: ${JSON.stringify({ text: "Partial answer " })}\n\n`)
          );
          return;
        }
        if (pullCount === 2) {
          controller.enqueue(
            encoder.encode(`event: delta\ndata: ${JSON.stringify({ text: "before drop." })}\n\n`)
          );
          return;
        }
        controller.error(new Error("ECONNRESET: upstream closed mid-stream"));
      },
    });

    let accumulated = "";
    let doneCount = 0;
    let streamErrored = false;

    try {
      await readChatEventStream(flakyStream, {
        delta(payload) {
          accumulated += String(payload.text ?? "");
        },
        done() {
          doneCount += 1;
        },
      });
    } catch (err) {
      streamErrored = err instanceof Error && err.message.includes("ECONNRESET");
    }

    expect(streamErrored).toBe(true);
    expect(doneCount).toBe(0);
    expect(accumulated).toBe("Partial answer before drop.");
  });

  it("T08: respects 429 Retry-After backoff with simulated clock and interrupts sleep immediately on Stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    const retryMs = parseRetryAfterMs({ headers: { "retry-after": "5" } });
    expect(retryMs).toBe(5_000);

    const hit1 = recordProviderRateLimit("prov-t08", "synthetic-key-t08", retryMs);
    expect(hit1.consecutiveHits).toBe(1);
    expect(hit1.waitMs).toBeGreaterThanOrEqual(5_000);

    const stateDuringWait = getProviderRateLimitState("prov-t08", "synthetic-key-t08");
    expect(stateDuringWait.limited).toBe(true);
    expect(stateDuringWait.remainingMs).toBeGreaterThan(0);

    // Stop (AbortSignal) breaks a 20s retry sleep immediately without waiting 20s
    const ac = new AbortController();
    let sleepDone = false;
    const waitPromise = abortableSleep(20_000, ac.signal).then(() => {
      sleepDone = true;
    });

    vi.advanceTimersByTime(100);
    await Promise.resolve();
    expect(sleepDone).toBe(false);

    ac.abort();
    await waitPromise;
    expect(sleepDone).toBe(true);

    // After cooldown expires, provider bucket clears cleanly
    vi.advanceTimersByTime(hit1.waitMs + 1_000);
    const stateAfter = getProviderRateLimitState("prov-t08", "synthetic-key-t08");
    expect(stateAfter.limited).toBe(false);
  });

  it("T11: handles SQLite lock contention without hanging or duplicating records once unlocked", () => {
    const dataDir = makeTempDir("bitter-t11-db-");

    // Initialize primary DB connection and lower busy_timeout for fast deterministic lock test
    const primaryDb = openMemoryIndexDb(dataDir);
    expect(primaryDb).not.toBeNull();
    primaryDb!.exec("PRAGMA busy_timeout = 100;");

    const dbPath = path.join(dataDir, "memory", "index.db");
    const req = createRequire(import.meta.url);
    const sqlite = req(["node", "sqlite"].join(":")) as {
      DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void };
    };
    const locker = new sqlite.DatabaseSync(dbPath);

    try {
      locker.exec("BEGIN EXCLUSIVE;");

      let lockError: Error | null = null;
      const t0 = Date.now();
      try {
        upsertEpisodicMemory({
          scope: "ws:t11",
          category: "fact",
          title: "Lock Recovery Fact",
          content: "Should not duplicate after lock release.",
          baseDataDir: dataDir,
        });
      } catch (err) {
        lockError = err instanceof Error ? err : new Error(String(err));
      }
      const lockElapsed = Date.now() - t0;

      // Did not hang; threw SQLite busy/locked error promptly
      expect(lockError).not.toBeNull();
      expect(lockError!.message).toMatch(/locked|busy/i);
      expect(lockElapsed).toBeLessThan(3_000);

      // Release lock -> retry writes cleanly once with zero duplicates
      locker.exec("ROLLBACK;");
    } finally {
      try {
        locker.close();
      } catch {
        // ignore
      }
    }

    const first = upsertEpisodicMemory({
      scope: "ws:t11",
      category: "fact",
      title: "Lock Recovery Fact",
      content: "Should not duplicate after lock release.",
      baseDataDir: dataDir,
    });
    const second = upsertEpisodicMemory({
      scope: "ws:t11",
      category: "fact",
      title: "Lock Recovery Fact",
      content: "Should not duplicate after lock release.",
      baseDataDir: dataDir,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.action).toBe("reinforced");
    const rows = listScopedEpisodicMemories("ws:t11", { baseDataDir: dataDir });
    expect(rows).toHaveLength(1);
  });
});
