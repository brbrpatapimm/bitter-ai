import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

test("v0.4.7 global efficiency: symbol manifest on compaction, shell output distiller, adaptive effort & batch tracker", async () => {
  const eff = (await import(
    "@/lib/efficiency-engine"
  )) as typeof import("@/lib/efficiency-engine");
  const cc = (await import(
    "@/lib/context-compactor"
  )) as typeof import("@/lib/context-compactor");

  // 1) Multi-language symbol manifest extraction (Java + TS + Python)
  const javaSrc = `package dev.mcmcp;
public class McpTool {
  public String getName() { return "x"; }
  public Object invoke(String args) { return null; }
}`;
  const javaSyms = eff.extractCodeSymbolManifest(javaSrc, "McpTool.java");
  assert.ok(javaSyms.includes("class McpTool"));
  assert.ok(javaSyms.includes("getName()"));
  assert.ok(javaSyms.includes("invoke(String args)"));

  const tsSyms = eff.extractCodeSymbolManifest(
    `export interface Config { port: number; }\nexport async function startServer(port: number) { return port; }`,
    "server.ts"
  );
  assert.ok(tsSyms.includes("interface Config"));
  assert.ok(tsSyms.includes("startServer(port: number)"));

  // 2) Phase-A compaction preserves symbol manifest inside pruned write_file body
  const longJava = `${javaSrc}\n${"// padding line\n".repeat(40)}`;
  const msgs: ChatCompressionMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "build mod" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "tc_java_1",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({ path: "src/McpTool.java", content: longJava }),
          },
        },
      ],
    },
    { role: "tool", tool_call_id: "tc_java_1", content: '{"ok":true}' },
    { role: "user", content: "next 1" },
    { role: "assistant", content: "ok 1" },
    { role: "user", content: "next 2" },
    { role: "assistant", content: "ok 2" },
    { role: "user", content: "next 3" },
    { role: "assistant", content: "ok 3" },
  ];
  const phaseA = hermes.compressConversationHistory(msgs, 500);
  const serializedA = JSON.stringify(phaseA);
  assert.ok(serializedA.includes("class McpTool"), "Pruned write_file must keep symbol manifest");
  assert.ok(serializedA.includes("invoke(String args)"));

  // Tier-2 semantic compaction retains symbols alongside edited file paths
  const sem = await cc.semanticCompactConversationHistory(msgs, {
    maxChars: 400,
    force: true,
    keepRecentGroups: 2,
  });
  assert.equal(sem.compacted, true);
  assert.ok(sem.summaryBlock.includes("src/McpTool.java"), "Edited file path preserved");
  assert.ok(sem.summaryBlock.includes("class McpTool"), "Symbol manifest preserved in semantic summary");

  // 3) Shell output distiller strips ANSI, collapses Gradle UP-TO-DATE noise & preserves errors
  const noisyGradle = [
    "\x1b[32m> Task :compileJava UP-TO-DATE\x1b[0m",
    "> Task :processResources UP-TO-DATE",
    "> Task :classes UP-TO-DATE",
    "> Task :remapJar UP-TO-DATE",
    "Progress 10%\rProgress 50%\rProgress 100%",
    "ERROR: src/Foo.java:42: cannot find symbol",
    "BUILD FAILED in 3s",
  ].join("\n");
  const distilled = eff.distillShellOutput(noisyGradle, { exitCode: 1 });
  assert.equal(distilled.includes("\x1b["), false, "ANSI codes stripped");
  assert.ok(distilled.includes("4 repetitive build/progress lines collapsed"));
  assert.ok(distilled.includes("Progress 100%"));
  assert.equal(distilled.includes("Progress 10%"), false);
  assert.ok(distilled.includes("ERROR: src/Foo.java:42: cannot find symbol"));
  assert.ok(distilled.includes("BUILD FAILED in 3s"));

  // 4) Adaptive effort scaling keeps full effort on step 0 & errors, dials down after clean verification
  assert.equal(
    eff.resolveAdaptiveStepEffort({
      baseEffort: "high",
      stepIndex: 0,
      hadRecentError: false,
      verificationPassedCleanly: true,
      isActiveDesktopContext: false,
    }),
    "high"
  );
  assert.equal(
    eff.resolveAdaptiveStepEffort({
      baseEffort: "high",
      stepIndex: 4,
      hadRecentError: true,
      verificationPassedCleanly: true,
      isActiveDesktopContext: false,
    }),
    "high"
  );
  assert.equal(
    eff.resolveAdaptiveStepEffort({
      baseEffort: "high",
      stepIndex: 4,
      hadRecentError: false,
      verificationPassedCleanly: true,
      isActiveDesktopContext: false,
    }),
    "medium"
  );

  // 5) SerialToolBatchTracker triggers on 4th single-tool turn & resets when batched
  const tracker = new eff.SerialToolBatchTracker();
  assert.equal(tracker.recordStep(["run_command"]), null);
  assert.equal(tracker.recordStep(["run_command"]), null);
  assert.equal(tracker.recordStep(["run_command"]), null);
  assert.ok(tracker.recordStep(["run_command"])?.includes("EFFICIENCY TIP"));
  assert.equal(tracker.recordStep(["read_file", "read_file"]), null);
  assert.equal(tracker.recordStep(["run_command"]), null);
});
