import { commandRecoveryCases } from "./fixtures/tool-recovery-command-cases";
import { guidanceRecoveryCases } from "./fixtures/tool-recovery-guidance-cases";
import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("v0.13.2-subagents-and-harness-iq: dynamic 1-8 sub-agents, timeout vs abort, PS 5.1 table-driven recovery & prompt flags", async () => {
  const hiq = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const subMod = (await import(
    "@/lib/subagents"
  )) as typeof import("@/lib/subagents");

  // 1. Sub-agent constants, pre-flight guards & dynamic cap
  assert.equal(subMod.MAX_PARALLEL_SUBAGENTS, 8);
  assert.equal(subMod.SUBAGENT_CONCURRENCY_LIMIT, 4);

  assert.equal(
    subMod.planAutoSubagents({
      message: "tolong spawn sub agent untuk review https://github.com/MegaProfGPN/OpenScreen secara menyeluruh",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      hasSourceCodeFiles: true,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null,
    "External GitHub URL + explicit spawn must skip generic local 2-scout pre-flight"
  );
  assert.equal(
    subMod.planAutoSubagents({
      message: "analisa mendalam repo ithub.com/MegaProfGPN/OpenScreen dan cek arsitekturnya",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      hasSourceCodeFiles: true,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null,
    "External repo typo (ithub.com/owner/repo) must skip local pre-flight scouts"
  );
  assert.equal(
    subMod.planAutoSubagents({
      message: "tolong spawn 5 sub-agent paralel untuk audit keamanan dan arsitektur modul ini",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      hasSourceCodeFiles: true,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null,
    "Explicit sub-agent request must let coordinator call spawn_subagents directly with exact dynamic count"
  );

  const routeSrc = readChatSource("automatic-subagents.ts", "tools/subagent-tools.ts", "tools/edit-file-tool.ts", "tools/fs-read-tools.ts", "verify-tool-step.ts");
  const subSrc = [
    "lib/subagents/runner.ts",
    "lib/subagents/parallel.ts",
    "lib/subagents/model-caller.ts",
  ]
    .map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8"))
    .join("\n");
  const toolDefsSrc = fs.readFileSync(path.resolve(root, "lib/chat/definitions/agents.ts"), "utf8");
  assert.ok(routeSrc.includes("rawTasks\n                .slice(0, MAX_PARALLEL_SUBAGENTS)") || routeSrc.includes("slice(0, MAX_PARALLEL_SUBAGENTS)"));
  assert.ok(routeSrc.includes("Pre-flight scout timed out after 60s") && !routeSrc.includes('autoSubPlan.reason !== "explicit_parallel"'));
  assert.ok(subSrc.includes("signal.reason instanceof Error") && subSrc.includes("SUBAGENT_CONCURRENCY_LIMIT"));
  assert.ok(toolDefsSrc.includes("Delegate 1 to 8 independent subtasks"));

  // 2. Prompt flag consistency (all 8 combinations with realistic 112-char OneDrive/monorepo Windows path), safeCwd sanitization, and dynamic sub-agent guidance
  const realisticLongCwd =
    "C:\\Users\\Administrator\\OneDrive - Engineering Workspace\\Projects\\FreeLLM - Software - Bitter\\packages\\desktop-app";
  for (const controlDeviceAuthorized of [false, true]) {
    for (const hasEnabledSkills of [false, true]) {
      for (const autoSubagentsEnabled of [false, true]) {
        const p = hiq.buildHighIqLocalSystemPrompt({
          localCwd: realisticLongCwd,
          controlDeviceAuthorized,
          hasEnabledSkills,
          autoSubagentsEnabled,
        });
        assert.ok(
          p.length <= 2800,
          `Prompt exceeded 2800 chars (${p.length}) for flags=${controlDeviceAuthorized}/${hasEnabledSkills}/${autoSubagentsEnabled}`
        );
        if (!controlDeviceAuthorized) {
          assert.ok(
            !p.includes("control_app") &&
            !p.includes("inspect_app_ui") &&
            !p.includes("Stop-Process") &&
            !p.includes("capture_screenshot") &&
            !p.includes("mouse_sequence") &&
            !p.includes("PC-control agent")
          );
        }
        if (!hasEnabledSkills) {
          assert.ok(!p.includes("read_skill"));
        } else {
          assert.ok(p.includes("read_skill"));
        }
        if (!autoSubagentsEnabled) {
          assert.ok(!p.includes("spawn_subagents") && !p.includes("6. SUB-AGENTS"));
        }
      }
    }
  }
  assert.ok(
    routeSrc.includes('withToolRecovery("edit_file", args, {') &&
    routeSrc.includes("error: readRes.error || \"Failed to read file\""),
    "route.ts must wire edit_file stale errors and read_file JSON errors into withToolRecovery"
  );

  const fullPrompt = hiq.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\Users\\Admin\\Repo\r\nInjected",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(fullPrompt.includes("Active workspace: C:\\Users\\Admin\\Repo Injected"), "safeCwd must strip control chars without doubling backslashes");
  assert.ok(!fullPrompt.includes("Apakah rencana ini sesuai?"), "Core prompt must stay language-neutral");
  assert.ok(fullPrompt.includes("finish in 1 turn when scope is clear & safe") && fullPrompt.includes("skip routine plan confirmations"));
  assert.ok(fullPrompt.includes("never narrate each tool") && fullPrompt.includes("weigh options when real trade-offs exist"));
  assert.ok(fullPrompt.includes("1-8") && fullPrompt.includes("3-5") && fullPrompt.includes("5-8") && !fullPrompt.includes("(2-3 specialists)"));
  assert.ok(fullPrompt.includes("pivot after 2x same error & obey retry cap"));
  assert.ok(
    hiq.buildHighIqLocalSystemPrompt({
      localCwd: realisticLongCwd,
      controlDeviceAuthorized: true,
      hasEnabledSkills: true,
      autoSubagentsEnabled: true,
    }).length <= 2750,
    "Prompt with 113-char Windows path must keep >=50 chars headroom below 2800"
  );

  // Adaptive error-class retry budget: environment blockers hard-stop at 2 attempts, code errors keep 6
  const sweDiag = (await import(
    "@/lib/swe-diagnostics"
  )) as typeof import("@/lib/swe-diagnostics");
  assert.equal(sweDiag.isVerificationCommand("run_command", "node --test tests/api.test.mjs"), true);
  assert.equal(
    sweDiag.classifyVerifyErrorKind("FetchError: connect ECONNREFUSED 127.0.0.1:3456"),
    "code",
    "Localhost dev-server ECONNREFUSED must remain a fixable 'code' error (not 2-attempt env stop)"
  );
  const verboseGradleErr = sweDiag.extractVerifyErrorWindow({
    exitCode: 1,
    output:
      "FAILURE: Build failed with an exception.\nAccess to the path 'C:\\mods\\foo.jar' is denied.\n" +
      "* Try:\n> Run with --stacktrace option to get the stack trace.\n".repeat(14) +
      "BUILD FAILED in 4s",
  });
  assert.equal(
    sweDiag.classifyVerifyErrorKind(verboseGradleErr),
    "environment",
    "Head+tail error window must preserve top-of-log env error past Gradle boilerplate footer"
  );
  const envTracker = new sweDiag.VerifyRetryBudgetTracker(2, 6);
  const e1 = envTracker.recordFailure(verboseGradleErr, "gradlew build");
  assert.equal(e1.errorKind, "environment");
  assert.equal(e1.effectiveMaxAttempts, 2);
  assert.equal(e1.status, "retry");
  assert.ok(e1.directive.includes("environment/access error"));
  const e2 = envTracker.recordFailure("running scripts is disabled on this system", "npm test");
  assert.equal(e2.errorKind, "environment");
  assert.equal(e2.status, "hard_stop");
  assert.ok(e2.directive.includes('error_kind="environment"') && e2.directive.includes('attempt="2/2"'));
  // Retrying post-hard-stop must clamp display counts (never "3/2")
  const e3 = envTracker.recordFailure("running scripts is disabled on this system", "npm test");
  assert.equal(e3.status, "hard_stop");
  assert.ok(e3.directive.includes('attempt="2/2"') && !e3.directive.includes("3/2"));
  // Interleaved env -> code -> same env must hard-stop (never emit "3/6" pivot)
  envTracker.recordPass();
  const inter1 = envTracker.recordFailure("EACCES: permission denied, open 'dist/out.js'", "npm run build");
  assert.equal(inter1.status, "retry");
  const inter2 = envTracker.recordFailure("src/app.ts:12: TS2322 Type 'string' is not assignable", "npx tsc");
  assert.equal(inter2.status, "retry");
  const inter3 = envTracker.recordFailure("EACCES: permission denied, open 'dist/out.js'", "npm run build");
  assert.equal(inter3.status, "hard_stop");
  assert.ok(inter3.directive.includes('attempt="2/2"') && !inter3.directive.includes("3/6"));
  // Passing verify resets env counter cleanly; code errors still get full 6 attempts
  envTracker.recordPass();
  const c1 = envTracker.recordFailure("src/app.ts:12: TS2322 Type 'string' is not assignable", "npx tsc");
  assert.equal(c1.errorKind, "code");
  assert.equal(c1.effectiveMaxAttempts, 6);
  assert.equal(c1.status, "retry");
  const c2 = envTracker.recordFailure("src/b.ts:8: TS2304 Cannot find name 'bar'", "npx tsc");
  const c3 = envTracker.recordFailure("src/c.ts:5: TS2345 Argument mismatch", "npx tsc");
  assert.equal(c2.status, "retry");
  assert.equal(c3.status, "retry");
  // Env error after 3 code errors must report 1/2 (never nonsensical 4/2)
  const eAfterCode = envTracker.recordFailure("EACCES: permission denied, open 'dist/out.js'", "npm run build");
  assert.equal(eAfterCode.errorKind, "environment");
  assert.equal(eAfterCode.status, "retry");
  assert.ok(eAfterCode.directive.includes('attempt="1/2"') && !eAfterCode.directive.includes("4/2"));
  assert.ok(
    routeSrc.includes("extractVerifyErrorWindow(obj)") && routeSrc.includes("verify_retry:env_cap_"),
    "route.ts must extract head+tail verify error window and distinguish env_cap telemetry"
  );

  // 3. Table-driven positive & negative tests for buildToolRecoveryHint
  const tableCases = [...commandRecoveryCases, ...guidanceRecoveryCases];

  for (const tc of tableCases) {
    const hint = hiq.buildToolRecoveryHint(tc.ctx);
    if (tc.expectNull) {
      assert.equal(hint, null, `[${tc.name}] expected null, got: ${hint}`);
      continue;
    }
    assert.ok(typeof hint === "string" && hint.length > 0, `[${tc.name}] expected non-empty hint`);
    for (const re of tc.mustMatch ?? []) {
      assert.match(hint, re, `[${tc.name}] hint "${hint}" failed to match ${re}`);
    }
    for (const re of tc.mustNotMatch ?? []) {
      assert.doesNotMatch(hint, re, `[${tc.name}] hint "${hint}" unexpectedly matched ${re}`);
    }
  }
});
