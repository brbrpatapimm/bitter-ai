import { test } from "vitest";
import assert from "node:assert/strict";

test("token-optimizer: classifies casual/research/coding/desktop/full profiles, inherits short follow-up & cuts schema tokens", async () => {
  const to = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");

  const base = {
    isDesktopControlTurn: false,
    isActiveDesktopContext: false,
    isPlanMode: false,
    isDeepCoding: false,
    autoDeepResearch: false,
    hasAttachments: false,
    hasImageAttachments: false,
    hasDirectSkill: false,
    hasRelevantMcp: false,
  };

  assert.equal(to.classifyToolProfile({ ...base, message: "halo, apa itu DNS?" }), "casual");
  assert.equal(
    to.classifyToolProfile({ ...base, message: "cari berita terbaru tentang harga emas hari ini" }),
    "research"
  );
  assert.equal(
    to.classifyToolProfile({ ...base, message: "cari foto orang yang mirip dengan ini", hasAttachments: true, hasImageAttachments: true }),
    "research"
  );
  assert.equal(
    to.classifyToolProfile({ ...base, message: "perbaiki bug di app/api/chat/route.ts" }),
    "coding"
  );
  assert.equal(
    to.classifyToolProfile({ ...base, message: "buka brave lalu buka youtube" }),
    "desktop"
  );
  assert.equal(
    to.classifyToolProfile({ ...base, message: "buka brave cek localhost:3000 lalu fix bug css di globals.css" }),
    "full"
  );
  // Short follow-up inherits prior coding context so edit tools are never dropped
  assert.equal(
    to.classifyToolProfile({
      ...base,
      message: "oke coba",
      recentContext: "Kita bisa optimasi app/api/chat/route.ts supaya hemat token.",
    }),
    "coding"
  );

  const mockTools = [
    {
      type: "function" as const,
      function: {
        name: "web_search",
        description: "Search the live web across many engines. ".repeat(10),
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query string. ".repeat(10) },
            source: { type: "string", enum: ["all", "web", "news"] },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function" as const,
      function: {
        name: "control_app",
        description: "Massive desktop & CDP automation tool. ".repeat(20),
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["launch", "click", "batch"], description: "Action description. ".repeat(12) },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function" as const,
      function: {
        name: "edit_file",
        description: "Edit a local source file surgically.",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ];

  const fullSize = to.estimateToolsTokenFootprint(mockTools);
  const casualPruned = to.compactToolSchemas(to.pruneToolsForProfile(mockTools, "casual"));
  const codingPruned = to.compactToolSchemas(to.pruneToolsForProfile(mockTools, "coding"));

  assert.equal(casualPruned.length, 1);
  assert.equal(codingPruned.length, 2);
  assert.ok(
    to.estimateToolsTokenFootprint(casualPruned).chars < fullSize.chars * 0.35,
    "Casual pruning + compaction must slash schema footprint"
  );
  // Verify enum & required fields survive compaction intact
  const firstFn = casualPruned[0].type === "function" ? casualPruned[0].function : null;
  assert.deepEqual(
    (firstFn?.parameters as { required?: string[] })?.required,
    ["query"]
  );
});
