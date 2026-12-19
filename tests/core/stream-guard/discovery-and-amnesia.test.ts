import { test } from "vitest";
import assert from "node:assert/strict";

test("anti-amnesia-and-discovery-loop: prunes old write_file bodies with path manifest & breaks Get-ChildItem spam", async () => {
  const bg = (await import(
    "@/lib/bitter-guards"
  )) as typeof import("@/lib/bitter-guards");

  // 1. Phase A compacts bulky write_file args while keeping exact file path intact
  const bigBody = "export const x = 1;\n".repeat(400); // ~8000 chars
  const msgs: import("@/lib/bitter-guards").ChatCompressionMessage[] = [
    { role: "system", content: "You are Bitter AI." },
    { role: "user", content: "Build Cadence Pomodoro + Kanban app" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "tc_1",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({ path: "src/lib/kanban.ts", content: bigBody }),
          },
        },
      ],
    },
    { role: "tool", tool_call_id: "tc_1", content: '{"ok":true}' },
    // Add 6 recent tail messages so tc_1 falls into Phase A
    { role: "assistant", content: "Step 2" },
    { role: "user", content: "continue" },
    { role: "assistant", content: "Step 3" },
    { role: "user", content: "ok" },
    { role: "assistant", content: "Step 4" },
    { role: "user", content: "next" },
  ];
  const phaseA = bg.compressConversationHistory(msgs, 5_000);
  const compactedTc = phaseA[2]?.tool_calls?.[0]?.function.arguments || "";
  assert.ok(compactedTc.includes("src/lib/kanban.ts"), "Phase A must preserve exact written path");
  assert.ok(compactedTc.includes("pruned"), "Phase A must prune huge write_file body");
  assert.ok(compactedTc.length < 400, "Compacted write_file arg should be tiny");

  // 2. Phase B preserves an explicit written-files manifest when tail exceeds budget
  const msgsForPhaseB: import("@/lib/bitter-guards").ChatCompressionMessage[] = [
    ...msgs.slice(0, 4),
    { role: "assistant", content: "Detailed intermediate analysis step A. ".repeat(15) },
    { role: "user", content: "Continue building the next component cleanly. ".repeat(10) },
    { role: "assistant", content: "Detailed intermediate analysis step B. ".repeat(15) },
    { role: "user", content: "Run tests and verify build output now. ".repeat(10) },
  ];
  const phaseB = bg.compressConversationHistory(msgsForPhaseB, 1_100);
  const digest = phaseB.find(
    (m) => m.role === "system" && typeof m.content === "string" && m.content.includes("Context Compressor Digest")
  );
  assert.ok(digest && typeof digest.content === "string", "Phase B must emit digest");
  assert.ok(
    digest!.content!.includes("src/lib/kanban.ts"),
    "Phase B digest must retain exact written file path manifest to prevent amnesia"
  );

  // 3. ToolLoopBreaker halts 5th consecutive read-only shell discovery command & resets after write_file
  const breaker = new bg.ToolLoopBreaker();
  assert.equal(breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-ChildItem -Name" })).allowed, true);
  assert.equal(breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-ChildItem -Force" })).allowed, true);
  assert.equal(breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-Content package.json" })).allowed, true);
  assert.equal(breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-ChildItem -Path src -Recurse" })).allowed, true);
  const fifth = breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-ChildItem -File" }));
  assert.equal(fifth.allowed, false);
  assert.equal(fifth.reason, "discovery_loop");

  // Mutating write_file resets discovery counter
  assert.equal(breaker.checkAndRecord("write_file", JSON.stringify({ path: "src/app/page.tsx", content: "x" }), "src/app/page.tsx").allowed, true);
  assert.equal(breaker.checkAndRecord("run_command", JSON.stringify({ command: "Get-ChildItem src" })).allowed, true);

  // 4. Node_modules rabbit-hole (including parenthesized Get-Content & Select-String) breaks after 3 calls
  const nmBreaker = new bg.ToolLoopBreaker();
  assert.equal(nmBreaker.checkAndRecord("run_command", JSON.stringify({ command: '(Get-Content "node_modules\\next\\dist\\build\\index.js")[839..905]' })).allowed, true);
  assert.equal(nmBreaker.checkAndRecord("run_command", JSON.stringify({ command: 'Select-String -Path "node_modules\\next\\dist\\server\\config.js" -Pattern "distDirRoot"' })).allowed, true);
  assert.equal(nmBreaker.checkAndRecord("run_command", JSON.stringify({ command: '(Get-Content "node_modules\\next\\dist\\server\\config.js")[1149..1219]' })).allowed, true);
  const fourthNm = nmBreaker.checkAndRecord("run_command", JSON.stringify({ command: 'Select-String -Path "node_modules\\next\\dist\\server\\config.js" -Pattern "assignDefaults"' }));
  assert.equal(fourthNm.allowed, false);
  assert.equal(fourthNm.reason, "discovery_loop");
  assert.match(fourthNm.message || "", /node_modules/i);

  // 5. Prefixed PowerShell Get-Content loops (`[Console]::OutputEncoding = ...; $lines = Get-Content ...`) must break after 2 shell file-reads
  const psBreaker = new bg.ToolLoopBreaker();
  for (let k = 0;k < 2;k++) {
    assert.equal(
      psBreaker.checkAndRecord(
        "run_command",
        JSON.stringify({
          command: `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $lines = Get-Content -Path "C:\\Demo\\index.html" -Encoding UTF8; for ($i = ${k * 200}; $i -lt ${(k + 1) * 200}; $i++) { $lines[$i] }`,
        })
      ).allowed,
      true
    );
  }
  const thirdPs = psBreaker.checkAndRecord(
    "run_command",
    JSON.stringify({
      command: `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $lines = Get-Content -Path "C:\\Demo\\index.html" -Encoding UTF8; Write-Host $lines.Count`,
    })
  );
  assert.equal(thirdPs.allowed, false);
  assert.equal(thirdPs.reason, "discovery_loop");
  assert.match(thirdPs.message || "", /Get-Content/i);
});
