import { describe, expect, it } from "vitest";
import {
  allocateContextBudget,
  compactTerminalLog,
  extractMustKeepFacts,
  VersionedReadCache,
} from "@/lib/compactor/must-keep";
import { compressConversationHistory, type ChatCompressionMessage } from "@/lib/bitter-guards";

describe("Stage 06 — Context Management (06.01–06.05)", () => {
  it("06.01 & 06.05: retains forbidden files, latest corrections, decisions, and open tasks across 101-turn compaction", () => {
    const history: ChatCompressionMessage[] = [
      { role: "system", content: "System instructions." },
    ];
    for (let turn = 1; turn <= 101; turn++) {
      if (turn === 1) {
        history.push({ role: "user", content: "Do not edit tetap.txt. Reply in English." });
      } else if (turn === 41) {
        history.push({ role: "user", content: "Correction: reply in Indonesian from now on." });
      } else if (turn === 90) {
        history.push({ role: "user", content: "Pending open task: verify edge pagination tests." });
      } else {
        history.push({ role: "user", content: `Turn ${turn}: continue working on module ${turn}.` });
      }
      history.push({ role: "assistant", content: `Acknowledged turn ${turn}.` });
    }

    const facts = extractMustKeepFacts(history);
    const activeConstraints = facts.filter((f) => f.kind === "constraint" && !f.superseded);
    const activeCorrections = facts.filter((f) => f.kind === "correction" && !f.superseded);
    const openTasks = facts.filter((f) => f.kind === "open_task" && !f.superseded);

    expect(activeConstraints.some((f) => f.text.includes("tetap.txt"))).toBe(true);
    expect(activeCorrections.some((f) => f.text.includes("Indonesian"))).toBe(true);
    expect(openTasks.some((f) => f.text.includes("pagination"))).toBe(true);

    // Double consecutive compaction stays smaller and keeps latest active user prompt
    const pass1 = compressConversationHistory(history, 12_000);
    const pass2 = compressConversationHistory(pass1, 6_000);
    expect(pass2.length).toBeLessThan(history.length);
    expect(pass2.some((m) => String(m.content || "").includes("Turn 101"))).toBe(true);
  });

  it("06.02 (T09): reserves output/tool budget on smaller failover model without dropping mandatory constraints", () => {
    const tight = allocateContextBudget({
      modelContextChars: 1000,
      reservedOutputChars: 300,
      reservedToolChars: 200,
      candidateBlocks: [
        { id: "constraints", mandatory: true, relevance: 1, freshness: 1, text: "x".repeat(350) },
        { id: "old-log", relevance: 0.2, freshness: 0.1, text: "y".repeat(400) },
        { id: "recent-diff", relevance: 0.9, freshness: 0.9, text: "z".repeat(120) },
      ],
    });
    expect(tight.insufficientBudget).toBe(false);
    expect(tight.keptIds).toEqual(["constraints", "recent-diff"]);
    expect(tight.trimmedIds).toEqual(["old-log"]);

    const impossible = allocateContextBudget({
      modelContextChars: 600,
      reservedOutputChars: 300,
      reservedToolChars: 200,
      candidateBlocks: [
        { id: "constraints", mandatory: true, relevance: 1, freshness: 1, text: "x".repeat(250) },
      ],
    });
    expect(impossible.insufficientBudget).toBe(true);
    expect(impossible.keptIds).toEqual(["constraints"]);
    expect(impossible.reason).toContain("exceed available context");
  });

  it("06.03: invalidates read cache on content change, edit, rename, delete, or undo", () => {
    const cache = new VersionedReadCache();
    cache.set("ws-1", "src/a.ts", 1, 50, "hash-v1", "version 1");
    expect(cache.get("ws-1", "src/a.ts", 1, 50, "hash-v1")).toBe("version 1");
    // External content change rejects stale bytes
    expect(cache.get("ws-1", "src/a.ts", 1, 50, "hash-v2")).toBeNull();

    // Edit/rename/delete/undo invalidates all ranges for that path
    cache.set("ws-1", "src/a.ts", 1, 50, "hash-v2", "version 2");
    cache.set("ws-1", "src/a.ts", 51, 100, "hash-v2", "version 2 tail");
    expect(cache.invalidatePath("ws-1", "src/a.ts")).toBe(2);
    expect(cache.get("ws-1", "src/a.ts", 1, 50, "hash-v2")).toBeNull();
  });

  it("06.04: preserves unique mid-log error and redacts dummy secrets when compacting terminal output", () => {
    const dummySecret = "sk-dummylogsecret998877";
    const bigLog = [
      ...Array.from({ length: 40 }, (_, i) => `INFO step ${i} ok token=${dummySecret}`),
      "AssertionError: expected pagination cursor to be unique",
      ...Array.from({ length: 40 }, (_, i) => `INFO cleanup ${i} done`),
    ].join("\n");

    const compacted = compactTerminalLog({
      command: `npm test --auth=${dummySecret}`,
      exitCode: 1,
      output: bigLog,
      maxChars: 500,
    });
    expect(compacted.compactedChars).toBeLessThan(compacted.originalChars);
    expect(compacted.summary).toContain("exit=1");
    expect(compacted.preservedErrorLine).toContain("AssertionError: expected pagination cursor to be unique");
    expect(compacted.summary).not.toContain(dummySecret);
    expect(compacted.command).not.toContain(dummySecret);
  });
});
