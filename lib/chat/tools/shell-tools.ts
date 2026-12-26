import { readAliasedValue } from "@/lib/chat/tools/arguments";
import { readOptionalNumber, isOneOf } from "@/lib/chat/tools/arguments";
import fs from "node:fs";
import path from "node:path";
import { evaluateCommandPolicy, evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { executeWorkspaceCommand } from "@/lib/workspace-command";
import { redactSecrets } from "@/lib/secret-mask";
import { shouldAutoEscalateToTournament } from "@/lib/adversarial-critic";
import { validatePowerShell51Command } from "@/lib/chat/ps51-validator";
import { executeSandboxedCommand, type SandboxMode } from "@/lib/sandbox-exec";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { formatTestFailureDigestBlock, parseTestFailureDigest } from "@/lib/swe-diagnostics";
import { inspectTurnPatchEvidence } from "@/lib/chat/turn-diff";
import { computeVerificationStepLists, parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { extractTerminalEvidence } from "@/lib/terminal-evidence";
import type { CommandRequest } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleRunCommand(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    chatMessages,
    call,
    knownSecrets,
    isLocalMode,
    collectedToolItems,
    send,
    canUseLocalFs,
    request,
    fileMap,
    workspaceName,
    stuckDetector,
    traceRecorder,
    isPlanMode,
    isDesktopControlTurn,
    pendingSystemNudges,
    toolStep,
    toolTurn,
   } = context;
  const command = String(
    readAliasedValue(args, ["command", "CommandLine", "cmd", "script"]) ?? ""
  ).trim();

  // Reject malformed empty run_command calls cleanly as schema validation feedback
  // instead of emitting a bogus security-denied `exitCode: 126` command card.
  if (!command) {
    toolStep.blockedCallsInStep += 1;
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        executed: false,
        invalidArguments: true,
        error:
          'Invalid run_command arguments: missing non-empty "command" string. Pass {"command": "<PowerShell command>"} or use web_search/scrape_url/read_file.',
      }),
    });
    return "continue";
  }

  const ps51Check = process.platform === "win32" ? validatePowerShell51Command(command) : { valid: true, warnings: [] };
  const safeCommand = redactSecrets(command, knownSecrets);
  const check = isLocalMode
    ? evaluateLocalCommandPolicy(command)
    : evaluateCommandPolicy(command);

  if (!check.allowed) {
    const blockedReq: CommandRequest = {
      id: call.id,
      kind: "run_command",
      command: safeCommand,
      allowed: false,
      reason: check.reason,
      output: check.reason ?? "Command blocked.",
      exitCode: 126,
      status: "denied",
    };
    collectedToolItems.push(blockedReq);
    send("command_request", blockedReq);
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        executed: false,
        blocked: true,
        reason: check.reason,
      }),
    });
  } else {
    const preRunPatchSnap = inspectTurnPatchEvidence(
      collectedToolItems,
      toolTurn.currentLocalCwd,
      canUseLocalFs
    );
    const startedFingerprint = preRunPatchSnap.manifest.contentFingerprint;
    let output = "";
    let rawOutputForEvidence = "";
    let exitCode = 0;
    let timedOut = false;
    let aborted = false;
    const cmdStartedAt = Date.now();

    if (canUseLocalFs) {
      const explicitTimeoutMs =
        readOptionalNumber(args.timeout_ms);
      const rawSandbox = String(args.sandbox ?? "local").toLowerCase();
      const sandboxMode: SandboxMode =
        isOneOf(rawSandbox, ["docker", "wsl", "auto"])
          ? rawSandbox
          : "local";
      const res =
        sandboxMode !== "local"
          ? await executeSandboxedCommand(command, toolTurn.currentLocalCwd, {
              sandbox: sandboxMode,
              timeoutMs: explicitTimeoutMs,
              signal: request.signal,
            })
          : await executeLocalShellCommand(command, toolTurn.currentLocalCwd, {
              timeoutMs: explicitTimeoutMs,
              signal: request.signal,
            });
      output = res.output;
      rawOutputForEvidence = "rawOutput" in res && typeof res.rawOutput === "string" && res.rawOutput
        ? res.rawOutput
        : res.output;
      exitCode = res.exitCode;
      timedOut = "timedOut" in res ? Boolean(res.timedOut) : exitCode === 124;
      aborted = "aborted" in res ? Boolean(res.aborted) : exitCode === 130;
      toolTurn.currentLocalCwd = res.cwd;
    } else {
      const filesList = Array.from(fileMap.entries()).map(([p, c]) => ({
        path: p,
        content: c,
      }));
      const res = executeWorkspaceCommand(workspaceName, command, filesList);
      output = res.output;
      rawOutputForEvidence = res.output;
      exitCode = res.exitCode;
    }

    const durationMs = Date.now() - cmdStartedAt;
    const terminalEvidence = extractTerminalEvidence({
      command,
      cwd: canUseLocalFs ? toolTurn.currentLocalCwd : process.cwd(),
      rawOutput: rawOutputForEvidence || output,
      exitCode,
      durationMs,
      timedOut,
      aborted,
      knownSecrets,
      saveSpillIfTruncated: canUseLocalFs,
    });
    const safeOutput = terminalEvidence.summaryText || redactSecrets(output, knownSecrets);
    const executedReq: CommandRequest = {
      id: call.id,
      kind: "run_command",
      command: safeCommand,
      allowed: true,
      output: safeOutput,
      exitCode,
      status: "executed",
    };
    collectedToolItems.push(executedReq);
    const updateVerificationState = () => {
      const isVerifyOrTestCmd =
        /\b(node\s+--test|npm test|npm run test|npx\b.*tsc|npm run lint|vitest|jest|pytest|runtests\.py|python(?:3)?\s+-m\s+(?:unittest|pytest)|cargo (?:check|test)|go test|gradlew(?:\.bat)?\s+(?:test|check|build)|mvn\s+(?:test|verify))\b/i.test(
          command
        );
      let tournamentEscalationHint: string | undefined;
      let testDigestBlock: string | undefined;
      let stuckDirective: string | undefined;
      if (isVerifyOrTestCmd) {
        const parsedDigest = parseTestFailureDigest(
          safeCommand,
          safeOutput,
          exitCode,
          canUseLocalFs ? toolTurn.currentLocalCwd : undefined
        );
        if (parsedDigest) {
          const { delta, stuck } = stuckDetector.recordTestDigest(parsedDigest);
          if (exitCode !== 0 || delta.newRegressions.length > 0) {
            testDigestBlock = formatTestFailureDigestBlock(parsedDigest, delta);
          }
          if (stuck.stuck && stuck.directive) {
            toolTurn.unrecoveredStuckDetector = true;
            toolTurn.unrecoveredTestStuckDetector = true;
            stuckDirective = stuck.directive;
            traceRecorder.recordGuard(`stuck_detector:${stuck.kind || "test"}`);
            send("intelligence_event", {
              kind: stuck.severity === "escalate_tournament" ? "tournament" : "critic",
              label:
                stuck.kind === "regression_spiral"
                  ? "Stuck: Regression Spiral"
                  : "Stuck: Test Stall",
              detail: stuck.reason,
            });
          }
        }
        const parsedVer = parseVerificationOutput(safeCommand, safeOutput, exitCode);
        const patchSnap = inspectTurnPatchEvidence(
          collectedToolItems,
          toolTurn.currentLocalCwd,
          canUseLocalFs
        );
        const completedFingerprint = patchSnap.manifest.contentFingerprint;
        const modifiedDuringRun = Boolean(
          startedFingerprint && completedFingerprint && startedFingerprint !== completedFingerprint
        );
        const verKind = parsedVer.commandCategory === "shell" ? "command" : parsedVer.commandCategory;
        const stepLists = computeVerificationStepLists(
          parsedVer.commandCategory,
          parsedVer.effectiveStatus === "passed" && !modifiedDuringRun
        );
        if (parsedVer.effectiveStatus === "passed" && !modifiedDuringRun) {
          toolTurn.verification = { status: "passed" };
          toolTurn.verificationEvidence = {
            status: "passed",
            command: safeCommand,
            exitCode,
            ranAt: new Date().toISOString(),
            kind: verKind,
            reason: null,
            testCounts: parsedVer.testCounts,
            zeroTestsDetected: false,
            allTestsSkipped: false,
            helpOrMetaOutputDetected: false,
            unparseableTestOutput: false,
            startedFingerprint,
            verifiedFingerprint: completedFingerprint,
            currentFingerprint: completedFingerprint,
            modifiedDuringRun: false,
            stale: false,
            reproductionVerified: toolTurn.hadPreEditVerificationFailure,
            regressionOnly: !toolTurn.hadPreEditVerificationFailure,
            stepsPassed: stepLists.stepsPassed,
            stepsNotRun: stepLists.stepsNotRun,
          };
          toolTurn.unrecoveredLoopBreaker = false;
          toolTurn.unrecoveredStuckDetector = false;
          toolTurn.unrecoveredTestStuckDetector = false;
          toolTurn.consecutivePostEditTestFailures = 0;
        } else if (parsedVer.effectiveStatus === "passed" && modifiedDuringRun) {
          const staleReason = "Files changed during verification run; re-run checks.";
          toolTurn.verification = { status: "skipped", reason: staleReason };
          toolTurn.verificationEvidence = {
            status: "passed",
            command: safeCommand,
            exitCode,
            ranAt: new Date().toISOString(),
            kind: verKind,
            reason: staleReason,
            testCounts: parsedVer.testCounts,
            zeroTestsDetected: false,
            allTestsSkipped: false,
            startedFingerprint,
            verifiedFingerprint: completedFingerprint,
            currentFingerprint: completedFingerprint,
            modifiedDuringRun: true,
            stale: true,
            stepsPassed: [],
            stepsNotRun: ["test", "lint", "typecheck", "build"],
          };
        } else if (parsedVer.effectiveStatus === "skipped") {
          const skipReason = parsedVer.reason || "No passing tests executed.";
          if (exitCode === 0 && !modifiedDuringRun) {
            toolTurn.unrecoveredTestStuckDetector = false;
            toolTurn.consecutivePostEditTestFailures = 0;
          }
          toolTurn.verification = { status: "skipped", reason: skipReason };
          toolTurn.verificationEvidence = {
            status: "skipped",
            command: safeCommand,
            exitCode,
            ranAt: new Date().toISOString(),
            kind: verKind,
            reason: skipReason,
            testCounts: parsedVer.testCounts,
            zeroTestsDetected: parsedVer.zeroTestsDetected,
            allTestsSkipped: parsedVer.allTestsSkipped,
            helpOrMetaOutputDetected: parsedVer.helpOrMetaOutputDetected,
            unparseableTestOutput: parsedVer.unparseableTestOutput,
            startedFingerprint,
            verifiedFingerprint: completedFingerprint,
            currentFingerprint: completedFingerprint,
            modifiedDuringRun,
            stale: modifiedDuringRun,
            stepsPassed: [],
            stepsNotRun: ["test", "lint", "typecheck", "build"],
          };
        } else {
          toolTurn.verification = { status: "failed" };
          toolTurn.verificationEvidence = {
            status: "failed",
            command: safeCommand,
            exitCode,
            ranAt: new Date().toISOString(),
            kind: verKind,
            reason: parsedVer.reason || `Command failed with exit code ${exitCode}.`,
            testCounts: parsedVer.testCounts,
            zeroTestsDetected: false,
            allTestsSkipped: false,
            startedFingerprint,
            verifiedFingerprint: completedFingerprint,
            currentFingerprint: completedFingerprint,
            modifiedDuringRun,
            stale: false,
            stepsPassed: [],
            stepsNotRun: ["test", "lint", "typecheck", "build"],
          };
          if (!toolTurn.hadFileEdits) {
            toolTurn.hadPreEditVerificationFailure = true;
          }
          const suggestEscalationAfterFailure = () => {
            if (toolTurn.hadFileEdits) {
              toolTurn.consecutivePostEditTestFailures += 1;
              const isGitWorkspace =
                canUseLocalFs && fs.existsSync(path.join(toolTurn.currentLocalCwd, ".git"));
              if (
                shouldAutoEscalateToTournament({
                  consecutiveVerifyFailures: toolTurn.consecutivePostEditTestFailures,
                  alreadyEscalated: toolTurn.tournamentEscalationSuggested,
                  isGitRepo: isGitWorkspace,
                  isLocalMode: canUseLocalFs,
                  isPlanMode,
                  isDesktopControlTurn,
                  hadFileEdits: toolTurn.hadFileEdits,
                })
              ) {
                toolTurn.tournamentEscalationSuggested = true;
                tournamentEscalationHint =
                  `[AUTO-ESCALATION] Tests failed ${toolTurn.consecutivePostEditTestFailures} consecutive times after edits. Instead of repeating single-model guesses, call solve_with_tournament(problem="...", verify_command="${safeCommand.slice(0, 120)}") to race 2 diverse model families in isolated Git worktrees (with automatic Cross-Family Synthesis) and auto-apply the verified cleanest patch.`;
              }
            }
          };
          suggestEscalationAfterFailure();
        }
      }
      return { tournamentEscalationHint, testDigestBlock, stuckDirective };
    };
    const { tournamentEscalationHint, testDigestBlock, stuckDirective } = updateVerificationState();
    send("tool_call", { name: "run_command", path: safeCommand });
    send("command_request", {
      ...executedReq,
      cwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        executed: true,
        command: safeCommand,
        exitCode,
        durationMs,
        failureKind: terminalEvidence.failureKind,
        ...(terminalEvidence.failureSignature ? { failureSignature: terminalEvidence.failureSignature } : {}),
        ...(terminalEvidence.testName ? { testName: terminalEvidence.testName } : {}),
        ...(terminalEvidence.firstRepoFrame ? { firstRepoFrame: terminalEvidence.firstRepoFrame } : {}),
        originalLines: terminalEvidence.originalLines,
        truncated: terminalEvidence.truncated,
        ...(terminalEvidence.spillId ? { spillId: terminalEvidence.spillId } : {}),
        cwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
        relativeCwd: terminalEvidence.relativeCwd,
        output: safeOutput,
        ...(testDigestBlock ? { testDigest: testDigestBlock } : {}),
        ...(tournamentEscalationHint ? { tournamentEscalationHint } : {}),
        ...(!ps51Check.valid ? { ps51Warning: ps51Check.hint, ps51Warnings: ps51Check.warnings } : {}),
      }),
    });
    if (stuckDirective) {
      pendingSystemNudges.push(
        `<stuck_pivot_directive>\n${stuckDirective}\n</stuck_pivot_directive>`
      );
    }
  }
}
