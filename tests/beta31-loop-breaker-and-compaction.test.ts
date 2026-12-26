import { describe, expect, it, vi } from "vitest";
import { ToolLoopBreaker } from "@/lib/guards/loop-breaker";
import { prepareStepContext } from "@/lib/chat/step-compaction";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { FileReadDedupCache } from "@/lib/efficiency-engine";

describe("beta.31 — loop breaker segment resets & budget-aware micro-compaction", () => {
  it("clears read caches after compaction while preserving file-churn write counts", () => {
    const breaker = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, 12, 6);
    const readArgs = JSON.stringify({ path: "src/App.java", start_line: 1, end_line: 100 });
    expect(breaker.checkAndRecord("read_file", readArgs, "C:\\ws\\src\\App.java").allowed).toBe(true);
    expect(breaker.checkAndRecord("read_file", readArgs, "C:\\ws\\src\\App.java").allowed).toBe(false);

    // Record writes before clearReadCaches
    for (let i = 0; i < 5; i++) {
      expect(
        breaker.checkAndRecord("edit_file", JSON.stringify({ path: "src/App.java", target: `a${i}`, replacement: `b${i}` }), "C:\\ws\\src\\App.java").allowed
      ).toBe(true);
    }

    breaker.clearReadCaches();
    // Re-reading is now permitted after compaction pruned the file
    expect(breaker.checkAndRecord("read_file", readArgs, "C:\\ws\\src\\App.java").allowed).toBe(true);
    // File churn cap is still preserved
    expect(
      breaker.checkAndRecord("edit_file", JSON.stringify({ path: "src/App.java", target: "x", replacement: "y" }), "C:\\ws\\src\\App.java").allowed
    ).toBe(false);
  });

  it("resets exhausted exploration budget between /goal segments without resetting web budget", () => {
    const breaker = new ToolLoopBreaker(3, 8, 6, 6, 8, 3, 2, 10);
    // Exhaust consecutive pure reads (cap 3)
    for (let i = 0; i < 3; i++) {
      expect(breaker.checkAndRecord("read_file", JSON.stringify({ path: `f${i}.java` }), `C:\\ws\\f${i}.java`).allowed).toBe(true);
    }
    const blocked = breaker.checkAndRecord("read_file", JSON.stringify({ path: "f3.java" }), "C:\\ws\\f3.java");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("exploration_budget");

    // Exhaust web budget
    expect(breaker.checkAndRecord("web_search", JSON.stringify({ query: "q1" })).allowed).toBe(true);
    expect(breaker.checkAndRecord("web_search", JSON.stringify({ query: "q2" })).allowed).toBe(true);
    expect(breaker.checkAndRecord("web_search", JSON.stringify({ query: "q3" })).allowed).toBe(false);

    breaker.resetSegmentCounters();
    // Next segment starts fresh on reads
    expect(breaker.checkAndRecord("read_file", JSON.stringify({ path: "f3.java" }), "C:\\ws\\f3.java").allowed).toBe(true);
    // Total web budget stays enforced
    expect(breaker.getWebCallCount()).toBe(2);
  });

  it("skips premature micro-compaction on high-context 420K models when usage is low", async () => {
    const bigReadPayload = "x".repeat(4_000);
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "fix bugs" },
      ...Array.from({ length: 10 }, (_, i) => [
        { role: "assistant", content: "", tool_calls: [{ id: `tc_${i}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `file_${i}.java` }) } }] },
        { role: "tool", tool_call_id: `tc_${i}`, content: bigReadPayload },
      ]).flat(),
    ];

    const send = vi.fn();
    const breaker = new ToolLoopBreaker();
    await prepareStepContext({
      computeStepBudgetChars: () => 420_000,
      step: 5,
      send,
      chatMessages: messages as never,
      turnProgress: createTurnRunProgress(null),
      fastSemanticSummarizer: undefined,
      fileReadDedupCache: new FileReadDedupCache(),
      loopBreaker: breaker,
      modelChain: ["antigravity::gemini-helium-high"],
      traceRecorder: { recordGuard: vi.fn() } as never,
    });

    // ~40K chars is < 40% of 420K -> zero reads should be pruned!
    expect(messages[3].content).toBe(bigReadPayload);
    expect(send).not.toHaveBeenCalledWith("context_compacted", expect.anything());
  });
});
