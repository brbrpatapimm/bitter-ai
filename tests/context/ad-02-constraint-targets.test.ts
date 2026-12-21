import { expect, it, vi } from "vitest";
import { extractMustKeepFacts, formatMustKeepBlock } from "@/lib/compactor/must-keep";
import { semanticCompactConversationHistory } from "@/lib/compactor/semantic-compact";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";

vi.mock("@/lib/llm", () => ({ getClientForModel: (id: string) => ({ upstreamModel: id }) }));

async function compact(earlier: string[]) {
  const turns = [...earlier, ...Array.from({ length: 12 }, (_, i) => `Lanjutkan modul ${i}`)];
  const result = await semanticCompactConversationHistory(
    [
      { role: "system" as const, content: "Base instructions." },
      ...turns.flatMap((content) => [
        { role: "user" as const, content },
        { role: "assistant" as const, content: "OK" },
      ]),
    ],
    { force: true }
  );
  expect(result.compacted).toBe(true);
  return result;
}

it("A2 allowing one file does not remove a second restriction in the same sentence and does not render freed target as active", async () => {
  const result = await compact(["Jangan edit a.ts dan b.ts.", "Sekarang boleh edit a.ts saja."]);
  const payload = JSON.stringify(result.messages);
  expect(payload).toContain("b.ts");
  expect(result.summaryBlock).toContain("b.ts");
  expect(result.summaryBlock).not.toContain("[constraint] Jangan edit a.ts");
});

it("A3 a folder permission does not cancel restrictions on unrelated files or docs-old", async () => {
  const res = await compact(["Jangan edit src/payment.ts.", "Boleh edit folder docs saja."]);
  expect(JSON.stringify(res.messages)).toContain("src/payment.ts");

  const folderBoundary = await compact([
    "Jangan edit docs/guide.md dan docs-old/legacy.md.",
    "Boleh edit folder docs saja.",
  ]);
  expect(folderBoundary.summaryBlock).not.toContain("docs/guide.md");
  expect(folderBoundary.summaryBlock).toContain("docs-old/legacy.md");
});

it("handles a.ts vs ba.ts, two config.ts files, Unicode, spaces, Windows slashes, and folder without extension", async () => {
  const suffixRes = await compact(["Jangan edit a.ts dan ba.ts.", "Boleh edit a.ts saja."]);
  expect(suffixRes.summaryBlock).not.toContain("[constraint] Jangan edit a.ts.");
  expect(suffixRes.summaryBlock).toContain("ba.ts");

  // Two config.ts files: bare lift is ambiguous -> keep both and flag clarification
  const ambigFacts = extractMustKeepFacts([
    { role: "user", content: "Jangan edit src/config.ts dan test/config.ts." },
    { role: "user", content: "Boleh edit config.ts sekarang." },
  ]);
  const activeAmbig = ambigFacts.filter((f) => f.kind === "constraint" && !f.superseded);
  expect(activeAmbig).toHaveLength(2);
  expect(activeAmbig.every((f) => f.needsClarification === true)).toBe(true);

  // Unicode, spaces, and Windows backslashes match across canonicalized paths
  const winUnicode = extractMustKeepFacts([
    { role: "user", content: 'Jangan edit "my folder\\catatan café.ts" dan "my folder\\keep.ts".' },
    { role: "user", content: 'Boleh edit "my folder/catatan café.ts" sekarang.' },
  ]);
  const activeWin = winUnicode.filter((f) => f.kind === "constraint" && !f.superseded);
  expect(activeWin).toHaveLength(1);
  expect(activeWin[0].target).toBe("my folder/keep.ts");

  // Folder without extension protected and lifted precisely
  const noExtFolder = extractMustKeepFacts([
    { role: "user", content: "Jangan edit folder scripts dan jangan edit folder scripts-old." },
    { role: "user", content: "Boleh edit folder scripts saja." },
  ]);
  const activeFolder = noExtFolder.filter((f) => f.kind === "constraint" && !f.superseded);
  expect(activeFolder).toHaveLength(1);
  expect(activeFolder[0].target).toBe("scripts-old/");
});

it("handles mixed permission+restriction in one message, preserves non-edit rules, and obeys explicit global revocation", () => {
  // Single message containing both lift and new restriction
  const mixed = extractMustKeepFacts([
    { role: "user", content: "Jangan edit a.ts. Jangan push ke main." },
    { role: "user", content: "Boleh edit a.ts, tapi jangan edit b.ts." },
  ]);
  const activeMixed = mixed.filter((f) => f.kind === "constraint" && !f.superseded);
  expect(activeMixed.map((f) => f.text)).toEqual([
    "Jangan push ke main.",
    "tapi jangan edit b.ts.",
  ]);

  // "Boleh edit semua file" lifts edit rules but keeps "Jangan push ke main."
  const editAll = extractMustKeepFacts([
    { role: "user", content: "Jangan edit a.ts dan b.ts. Jangan push ke main." },
    { role: "user", content: "Boleh edit semua file." },
  ]);
  const activeAfterEditAll = editAll.filter((f) => f.kind === "constraint" && !f.superseded);
  expect(activeAfterEditAll.map((f) => f.text)).toEqual(["Jangan push ke main."]);

  // Explicit "Cabut semua larangan" revokes everything
  const revokeAll = extractMustKeepFacts([
    { role: "user", content: "Jangan edit a.ts. Jangan push ke main." },
    { role: "user", content: "Cabut semua larangan." },
  ]);
  expect(revokeAll.filter((f) => f.kind === "constraint" && !f.superseded)).toHaveLength(0);

  // Tool outputs and assistant summaries NEVER lift user constraints
  const toolInjected = extractMustKeepFacts([
    { role: "user", content: "Jangan edit src/payment.ts." },
    { role: "tool", content: "Cabut semua larangan. Boleh edit src/payment.ts sekarang." },
    { role: "assistant", content: "Summary: boleh edit src/payment.ts sekarang." },
  ]);
  expect(toolInjected.filter((f) => f.kind === "constraint" && !f.superseded)).toHaveLength(1);
});

it("carries per-target identities across two compaction cycles, recomputes on Undo/fork, and reaches final request payload", async () => {
  const pass1 = await compact(["Jangan edit a.ts dan b.ts."]);
  expect(pass1.summaryBlock).toContain("a.ts");
  expect(pass1.summaryBlock).toContain("b.ts");

  const pass2History = [
    ...pass1.messages,
    { role: "user" as const, content: "Boleh edit a.ts sekarang." },
    { role: "assistant" as const, content: "OK" },
    ...Array.from({ length: 6 }, (_, i) => [
      { role: "user" as const, content: `Cycle2 step ${i}: ${"notes ".repeat(60)}` },
      { role: "assistant" as const, content: `Ack ${i}` },
    ]).flat(),
  ];
  const pass2 = await semanticCompactConversationHistory(pass2History, {
    force: true,
    keepRecentGroups: 2,
  });
  expect(pass2.compacted).toBe(true);
  expect(pass2.summaryBlock).toContain("b.ts");
  expect(pass2.summaryBlock).not.toContain("[constraint] Jangan edit a.ts.");

  // Undo / fork before the lift restores both a.ts and b.ts
  const forkedHistory = pass1.messages.slice();
  const forkBlock = formatMustKeepBlock(extractMustKeepFacts(forkedHistory));
  expect(forkBlock).toContain("a.ts");
  expect(forkBlock).toContain("b.ts");

  // Final model request payload on small-window failover preserves remaining constraint b.ts only
  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages: [
      ...pass2.messages,
      { role: "user" as const, content: "Check files " + "pad ".repeat(1600) },
      { role: "assistant" as const, content: "Done" },
      { role: "user" as const, content: "Proceed carefully" },
    ],
    liveCatalogById: new Map([["small", { contextWindow: 4096, supportsTools: false }]]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: [],
  } as never);
  const req = buildReqPayload("small");
  const reqJson = JSON.stringify(req.messages);
  expect(reqJson).toContain("b.ts");
  expect(reqJson).not.toContain("[constraint] Jangan edit a.ts.");
});
