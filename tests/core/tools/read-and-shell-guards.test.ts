import { test } from "vitest";
import * as localFs from "@/lib/local-fs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("mc-mod-audit-hardening: read cap, web budget, anti-thrash compaction, shell abort kill, run_command alias & clean auto-distill", async () => {
  const bg = (await import(
    "@/lib/bitter-guards"
  )) as typeof import("@/lib/bitter-guards");
  const cc = (await import(
    "@/lib/context-compactor"
  )) as typeof import("@/lib/context-compactor");
  const sd = (await import(
    "@/lib/swe-diagnostics"
  )) as typeof import("@/lib/swe-diagnostics");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const sl = (await import(
    "@/lib/self-learning"
  )) as typeof import("@/lib/self-learning");
  const ss = (await import(
    "@/lib/skills-store"
  )) as typeof import("@/lib/skills-store");
  const hiq = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const memIdx = (await import(
    "@/lib/memory-index"
  )) as typeof import("@/lib/memory-index");

  // 1) Per-file read cap (4 slices max on temp/log dumps, 6 on source; read-only shell does NOT reset pure-read counter)
  const readCapBreaker = new bg.ToolLoopBreaker(3, 5, 4, 6, 8, 14, 12, 6);
  const dumpPath = "C:\\Users\\Administrator\\AppData\\Local\\Temp\\nicknameopti_clean.txt";
  for (let i = 0;i < 4;i++) {
    const r = readCapBreaker.checkAndRecord(
      "read_file",
      JSON.stringify({ path: dumpPath, start_line: i * 400 + 1, end_line: (i + 1) * 400 }),
      dumpPath
    );
    assert.equal(r.allowed, true, `Temp dump read #${i + 1} should be allowed`);
  }
  const fifthDumpRead = readCapBreaker.checkAndRecord(
    "read_file",
    JSON.stringify({ path: dumpPath, start_line: 1601, end_line: 2000 }),
    dumpPath
  );
  assert.equal(fifthDumpRead.allowed, false, "5th slice read on temp dump must be hard-blocked");
  assert.equal(fifthDumpRead.reason, "exploration_budget");
  assert.match(fifthDumpRead.message || "", /search_code/i);

  // Editing a different file must NOT unlock dumpPath's read cap
  assert.equal(
    readCapBreaker.checkAndRecord(
      "edit_file",
      JSON.stringify({ path: "ConfigScreen.java", target: "a", replacement: "b" }),
      "C:\\Temp\\ConfigScreen.java"
    ).allowed,
    true
  );
  assert.equal(
    readCapBreaker.checkAndRecord(
      "read_file",
      JSON.stringify({ path: dumpPath, start_line: 2001, end_line: 2400 }),
      dumpPath
    ).allowed,
    false,
    "Editing an unrelated file must NOT reset per-file read cap for dumpPath"
  );

  // Alternating read_file + read-only javap run_command must NOT reset consecutivePureReads
  const inspectBreaker = new bg.ToolLoopBreaker(3, 5, 4, 6, 8, 6, 12, 6);
  for (let i = 0;i < 3;i++) {
    assert.equal(
      inspectBreaker.checkAndRecord("read_file", JSON.stringify({ path: `src/File${i}.java` }), `src/File${i}.java`).allowed,
      true
    );
    assert.equal(
      inspectBreaker.checkAndRecord("run_command", JSON.stringify({ command: `javap -p -cp mc.jar net.minecraft.Class${i}` })).allowed,
      true
    );
  }
  const seventhInspect = inspectBreaker.checkAndRecord(
    "read_file",
    JSON.stringify({ path: "src/File3.java" }),
    "src/File3.java"
  );
  assert.equal(seventhInspect.allowed, false, "Read-only javap commands must not reset exploration budget");
  assert.equal(seventhInspect.reason, "exploration_budget");

  // 2) Web research total cap & exact deduplication
  const webBreaker = new bg.ToolLoopBreaker(3, 5, 4, 6, 8, 14, 4, 6);
  assert.equal(webBreaker.checkAndRecord("web_search", JSON.stringify({ query: "baritone spawner 1.21.11" })).allowed, true);
  const dupSearch = webBreaker.checkAndRecord("web_search", JSON.stringify({ query: "baritone spawner 1.21.11" }));
  assert.equal(dupSearch.allowed, false, "Duplicate web_search query must be deduped immediately");
  assert.equal(dupSearch.reason, "exact_repeat");
  assert.equal(webBreaker.checkAndRecord("scrape_url", JSON.stringify({ url: "https://github.com/cabaletta/baritone" })).allowed, true);
  const dupScrape = webBreaker.checkAndRecord("scrape_url", JSON.stringify({ url: "https://github.com/cabaletta/baritone" }));
  assert.equal(dupScrape.allowed, false, "Duplicate scrape_url must be deduped immediately");
  assert.equal(webBreaker.checkAndRecord("web_search", JSON.stringify({ query: "baritone blocksToAvoidBreaking" })).allowed, true);
  assert.equal(webBreaker.checkAndRecord("scrape_url", JSON.stringify({ url: "https://github.com/cabaletta/baritone/issues/3576" })).allowed, true);
  assert.equal(webBreaker.getWebCallCount(), 4);
  const overWebBudget = webBreaker.checkAndRecord("web_search", JSON.stringify({ query: "baritone extra query 5" }));
  assert.equal(overWebBudget.allowed, false, "5th web call over maxTotalWebCalls=4 must be hard-blocked");
  assert.equal(overWebBudget.reason, "web_budget");

  // 3) Context compactor: Tier-1 prunes stale exit=0 run_command (keeps exit!=0) & Tier-2 trims oversized tail below maxChars
  const bigOkCmd = JSON.stringify({ executed: true, exitCode: 0, output: "HEAD_MARKER " + "A".repeat(4000) + " TAIL_MARKER" });
  const bigFailCmd = JSON.stringify({ executed: true, exitCode: 1, output: "ERROR_KEEP_ME " + "E".repeat(3000) });
  const compMsgs: import("@/lib/bitter-guards").ChatCompressionMessage[] = [
    { role: "system", content: "System prompt" },
    { role: "user", content: "Fix MC mod crash" },
    { role: "assistant", content: null, tool_calls: [{ id: "rc_ok", type: "function", function: { name: "run_command", arguments: '{"command":"javap -c ClassA"}' } }] },
    { role: "tool", tool_call_id: "rc_ok", content: bigOkCmd },
    { role: "assistant", content: null, tool_calls: [{ id: "rc_fail", type: "function", function: { name: "run_command", arguments: '{"command":"javac Mod.java"}' } }] },
    { role: "tool", tool_call_id: "rc_fail", content: bigFailCmd },
    { role: "assistant", content: "Inspecting..." },
    { role: "user", content: "next" },
    { role: "assistant", content: null, tool_calls: [{ id: "rc_tail", type: "function", function: { name: "read_file", arguments: '{"path":"big.txt"}' } }] },
    { role: "tool", tool_call_id: "rc_tail", content: "TAIL_START " + "Z".repeat(12_000) + " TAIL_END" },
    { role: "assistant", content: "Almost done" },
    { role: "user", content: "finish" },
  ];
  const micro = cc.microCompactConversationHistory(compMsgs, { keepRecentMessages: 6, minToolCharsToPrune: 650 });
  assert.ok(String(micro.messages[3]?.content).startsWith("[Micro-Compacted run_command"), "Stale exit=0 run_command must be micro-compacted");
  assert.ok(String(micro.messages[3]?.content).includes("HEAD_MARKER") && String(micro.messages[3]?.content).includes("TAIL_MARKER"), "Micro-compacted run_command must keep head+tail preview");
  assert.ok(String(micro.messages[5]?.content).includes("ERROR_KEEP_ME"), "Failing exit!=0 run_command must NEVER be micro-compacted");

  const sem = await cc.semanticCompactConversationHistory(compMsgs, { maxChars: 8_000, force: false, keepRecentGroups: 3 });
  assert.equal(sem.compacted, true);
  assert.ok(sem.afterChars <= 8_000, `Tier-2 semantic compaction must bring afterChars (${sem.afterChars}) <= maxChars (8000) to prevent thrashing`);

  // 4) SemanticStuckDetector: distinct long scripts with same prefix must NOT false-trigger oscillation
  const detector = new sd.SemanticStuckDetector();
  const prefix = "Add-Type -AssemblyName UIAutomationClient; Add-Type -TypeDefinition @\" using System; ";
  detector.recordAction("capture_screenshot", "KRNLGame");
  detector.recordAction("run_command", `${prefix} FindWindowA("KRNLGame")`);
  detector.recordAction("capture_screenshot", "KRNLGame");
  detector.recordAction("run_command", `${prefix} ClickAddButton("javaw.exe")`);
  assert.equal(detector.checkOscillationOrReadLoop().stuck, false, "Distinct long PowerShell scripts with shared header must not false-trigger oscillation");

  // 5) run_command parameter normalization (`CommandLine`, `cmd`, `script`)
  const normalizedCmds = sg.normalizeToolCalls([
    { id: "c1", name: "run_command", arguments: JSON.stringify({ CommandLine: "Get-Process javaw" }) },
    { id: "c2", name: "run_command", arguments: JSON.stringify({ cmd: "echo ok" }) },
  ]);
  assert.equal(JSON.parse(normalizedCmds[0]!.arguments).command, "Get-Process javaw");
  assert.equal(JSON.parse(normalizedCmds[1]!.arguments).command, "echo ok");

  // 6) Shell AbortSignal cleanly kills child process tree on abort (no orphan background Gradle/build processes)
  const preAborted = new AbortController();
  preAborted.abort();
  const preRes = await localFs.executeLocalShellCommand("echo hi", root, { signal: preAborted.signal });
  assert.equal(preRes.exitCode, 130, "Pre-aborted shell command must immediately return exitCode 130");

  const liveAbort = new AbortController();
  const t0 = Date.now();
  setTimeout(() => liveAbort.abort(), 350);
  const liveRes = await localFs.executeLocalShellCommand("Start-Sleep -Seconds 20; Write-Host LATE", root, {
    timeoutMs: 25_000,
    signal: liveAbort.signal,
  });
  const abortElapsed = Date.now() - t0;
  assert.equal(liveRes.exitCode, 130, "Aborted running shell command must exit with 130");
  assert.ok(abortElapsed < 5_000, `Aborted shell command must terminate quickly (took ${abortElapsed}ms)`);
  assert.ok(!liveRes.output.includes("LATE"), "Aborted process must not finish writing post-abort output");

  // 7) Self-learning auto-distillation rejects pure web Q&A / empty command errors & learned-* matching requires >=2 domain matches
  const tmpLearnDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-learn-clean-"));
  const tmpSkillsDir = path.join(tmpLearnDir, "skills");
  try {
    const qaReflect = sl.reflectAndLearnFromTurn(
      {
        turnId: "t_qa_1",
        conversationId: "c_qa_1",
        workspaceScope: "scope_1",
        turnMode: "general",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 20_000,
        userPrompt: "carikan saya link baritone dan meteor suport versi 1.21.11",
        modelPrimary: "m1",
        modelUsed: "m1",
        phaseReached: "done",
        outcome: "success",
        stepsCount: 4,
        assistantChars: 800,
        skillsActivated: ["bitter-concise"],
        memoriesRecalled: 0,
        guardsTriggered: [],
        failovers: [],
        tools: [
          { name: "web_search", ok: false, durationMs: 10, error: "No relevant search results returned.", target: "baritone" },
          { name: "web_search", ok: true, durationMs: 10, target: "meteor" },
          { name: "scrape_url", ok: true, durationMs: 10, target: "https://meteorclient.com" },
          { name: "run_command", ok: false, durationMs: 0, error: "failed", target: "" },
        ],
        recoveredErrors: 2,
        unrecoveredErrors: 0,
      },
      {
        userMessage: "carikan saya link baritone dan meteor suport versi 1.21.11",
        assistantReply: "Berikut link resmi Meteor Client dan Baritone 1.21.11.",
        baseDataDir: tmpLearnDir,
        skillsDir: tmpSkillsDir,
      }
    );
    assert.equal(qaReflect.distilledSkillName, null, "Pure web Q&A + empty run_command error must NEVER distill a learned-* skill");

    const fakeLearnedSkill: import("@/lib/skills-store").InstalledSkill = {
      id: "bitter:learned:learned-general-baritone-meteor",
      slug: "learned-general-baritone-meteor",
      name: "learned-general-baritone-meteor",
      description: "Auto-distilled verified general workflow for baritone meteor links",
      sourceKind: "bitter",
      sourceLabel: "Bitter AI",
      filePath: path.join(tmpSkillsDir, "learned-general-baritone-meteor", "SKILL.md"),
      enabled: true,
      removable: true,
      content: "# test",
    };
    const weakMatch = ss.matchAutoTriggeredSkills("apakah baritone bisa break spawner?", [fakeLearnedSkill], 2, "", {
      turnMode: "general",
    });
    assert.equal(
      weakMatch.some((s) => s.slug === fakeLearnedSkill.slug),
      false,
      "1-token mention must NOT auto-trigger an auto-distilled learned-* skill"
    );
  } finally {
    memIdx.closeMemoryIndexDb(tmpLearnDir);
    try {
      fs.rmSync(tmpLearnDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows handle release lag
    }
  }

  // 8) Core prompt remains lean (< 2900 chars) while covering empty-folder version clarification & tight web Q&A
  const corePrompt = hiq.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\MC mod",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(corePrompt.length < 2900, `Core prompt must stay < 2900 chars (got ${corePrompt.length})`);
  assert.match(corePrompt, /incompatible target version\/loader/i);
  assert.match(corePrompt, /2-5 targeted searches/i);
});
