import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("v0.4.6 audit fixes: vertical auto-layout, context_summary filter, Bearer redaction, clean auto-skills & non-colliding stuck detector", async () => {
  const vf = (await import(
    "@/lib/visual-flow-parser"
  )) as typeof import("@/lib/visual-flow-parser");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const sm = (await import(
    "@/lib/secret-mask"
  )) as typeof import("@/lib/secret-mask");
  const ts = (await import(
    "@/lib/chat/turn-state"
  )) as typeof import("@/lib/chat/turn-state");
  const sl = (await import(
    "@/lib/self-learning"
  )) as typeof import("@/lib/self-learning");
  const swe = (await import(
    "@/lib/swe-diagnostics"
  )) as typeof import("@/lib/swe-diagnostics");

  // 1) Long Mermaid chain (>=5 tiers): no tier-6 pileup, auto-vertical width <= 680px, quotes stripped from edge labels
  const deepMermaid = `flowchart LR
      A["Step 1"] --> B{"Check"}
      B -- "Ya (Capture Frame ~30Hz)" --> C["Step 3"]
      C --> D["Step 4"]
      D --> E["Step 5"]
      E --> F["Step 6"]
      F --> G["Step 7"]
      G --> H["Step 8"]
      H --> I["Step 9"]
      B -- "Tidak (Skipped)" --> J["Skip Path"]`;
  const g = vf.parseVisualFlowBlock(deepMermaid, "mermaid");
  assert.ok(g, "Deep Mermaid should parse");
  const tierMap = new Map(g.nodes.map((n) => [n.id, n.tier]));
  assert.equal(tierMap.get("G"), 6);
  assert.equal(tierMap.get("H"), 7);
  assert.equal(tierMap.get("I"), 8);
  assert.equal(g.edges.find((e) => e.from === "B" && e.to === "C")?.label, "Ya (Capture Frame ~30Hz)");
  const layout = vf.computeVisualFlowLayout(g);
  assert.ok(layout.width <= 680, `Long chain should auto-switch to vertical layout <=680px, got ${layout.width}`);

  // 2) StreamSanitizer & stripMetaSelfTalk block leaked <context_summary> XML
  const sanitizer = new sg.StreamSanitizer();
  const leak =
    '<context_summary tier="semantic-llm">\n<goal>Find data</goal>\n</context_summary>\nFinal answer here.';
  const streamed = sanitizer.push(leak) + sanitizer.flush();
  assert.equal(streamed.includes("<context_summary"), false);
  assert.equal(streamed.trim(), "Final answer here.");
  assert.equal(
    sg.stripMetaSelfTalk('<context_summary tier="semantic-llm">secret</context_summary>'),
    ""
  );

  // 3) PowerShell/JSON Bearer & mcmcp_ tokens redacted in redactSecrets AND TurnTraceRecorder
  const psCmd =
    "$headers = @{ 'Authorization' = 'Bearer mcmcp_tNjC5IXYJnDyZfIJAC5qLIgbLMo3vjWO'; 'Accept' = 'application/json' }";
  const maskedPs = sm.redactSecrets(psCmd);
  assert.equal(maskedPs.includes("tNjC5IXYJnDyZfIJAC5qLIgbLMo3vjWO"), false);
  assert.ok(maskedPs.includes("••••vjWO"));

  const rec = new ts.TurnTraceRecorder({
    turnId: "sec-redact-test",
    conversationId: "conv-sec",
    workspaceScope: "ws-sec",
    turnMode: "general",
    userPrompt: "oke saya menemukan bug di exordium GUI kedip kedip",
    modelPrimary: "mock",
  });
  rec.recordTool({ name: "run_command", ok: false, durationMs: 200, target: psCmd, error: "exitCode=1" });
  rec.recordTool({ name: "run_command", ok: true, durationMs: 200, target: psCmd });
  rec.recordTool({ name: "run_command", ok: true, durationMs: 200, target: psCmd });
  rec.recordTool({ name: "run_command", ok: true, durationMs: 200, target: psCmd });
  const trace = rec.finalize({ outcome: "success", assistantChars: 500 });
  assert.equal(JSON.stringify(trace).includes("tNjC5IXYJnDyZfIJAC5qLIgbLMo3vjWO"), false);

  // 4) Ad-hoc general chat exploration with generic exitCode=1 must NOT mint spam learned-general-* skill
  const tmpSkills = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-skills-hygiene-"));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-data-hygiene-"));
  try {
    const refl = sl.reflectAndLearnFromTurn(trace, {
      userMessage: "oke saya menemukan bug di exordium GUI kedip kedip",
      assistantReply: "Akar masalahnya adalah tabrakan Exordium dan Meteor Client.",
      baseDataDir: tmpData,
      skillsDir: tmpSkills,
    });
    assert.equal(refl.distilledSkillName, null, "Ad-hoc general shell debug must not mint spam skill");
  } finally {
    try { fs.rmSync(tmpSkills, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch { /* Windows SQLite handle */ }
  }

  // 5) Distinct long scripts sharing boilerplate header AND footer must NOT trigger false oscillation_ab_loop
  const det = new swe.SemanticStuckDetector();
  const head = "$uri = 'http://127.0.0.1:25580/mcp'; $h = @{ Authorization = 'Bearer x' }; ";
  const tail = "; $res | ConvertTo-Json -Depth 6 | Write-Output";
  det.recordAction("run_command", `${head}Invoke-Mcp 'inspect_object' @{path='exordium.a'}${tail}`);
  det.recordAction("run_command", `${head}Invoke-Mcp 'inspect_class' @{name='GuiMixin'}${tail}`);
  det.recordAction("run_command", `${head}Invoke-Mcp 'inspect_object' @{path='meteor.hud'}${tail}`);
  det.recordAction("run_command", `${head}Invoke-Mcp 'inspect_class' @{name='InGameHudMixin'}${tail}`);
  assert.equal(det.checkOscillationOrReadLoop().stuck, false, "Distinct middle script bodies must not collide");
});
