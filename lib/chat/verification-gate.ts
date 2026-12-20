import { randomUUID } from "crypto";
import { runProjectVerification } from "@/lib/project-intel";
import { runAdversarialDiffCritic, shouldRunAutoAdversarialCritic } from "@/lib/adversarial-critic";
import { projectVerificationState } from "@/lib/chat/tools/context";
import { inspectTurnPatchEvidence, summarizeAppliedTurnDiff } from "@/lib/chat/turn-diff";
import type { CommandRequest, FileProposal } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface VerifyBeforeFinalReplyInput {
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  isPlanMode: PreparedChatTurn["isPlanMode"];
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  assistantTextBeforeStep: string;
  chatMessages: PreparedChatTurn["chatMessages"];
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  message: PreparedChatTurn["message"];
  liveCatalog: PreparedChatTurn["liveCatalog"];
  modelChain: PreparedChatTurn["modelChain"];
  request: Request;
}

export async function verifyBeforeFinalReply({
    calls,
    toolTurn,
    turnProgress,
    canUseLocalFs,
    isPlanMode,
    collectedToolItems,
    send,
    assistantTextBeforeStep,
    chatMessages,
    stepProgress,
    isDesktopControlTurn,
    message,
    liveCatalog,
    modelChain,
    request,
   }: VerifyBeforeFinalReplyInput) {
  const runAutomaticVerification = async () => {
    if (
      calls.length > 0 || !toolTurn.hadFileEdits ||
      toolTurn.verification.status !== "pending"
    ) return;

    if (isPlanMode || !canUseLocalFs) {
      const reason = isPlanMode
        ? "Automatic verification is skipped in plan mode."
        : "Automatic verification requires local execution mode.";
      toolTurn.verification = { status: "skipped", reason };
      toolTurn.verificationEvidence = {
        status: "skipped",
        command: null,
        exitCode: null,
        ranAt: new Date().toISOString(),
        kind: "auto",
        reason,
      };
      send("status", { message: reason });
      return;
    }

    const touchedPaths = collectedToolItems
      .filter((t): t is FileProposal => t.kind === "write_file" && t.status === "applied")
      .map((t) => t.path);
    const patchSnap = inspectTurnPatchEvidence(collectedToolItems, toolTurn.currentLocalCwd, canUseLocalFs);
    const autoVer = await runProjectVerification(toolTurn.currentLocalCwd, "auto", {
      touchedPaths,
    });
    toolTurn.verification = projectVerificationState(autoVer);
    toolTurn.verificationEvidence = {
      status: autoVer.status,
      command: autoVer.command || "verify:auto",
      exitCode: autoVer.exitCode,
      ranAt: new Date().toISOString(),
      kind: "auto",
      reason: autoVer.status === "passed" ? null : autoVer.output.slice(0, 300),
      testCounts: autoVer.testCounts,
      zeroTestsDetected: autoVer.zeroTestsDetected,
      allTestsSkipped: autoVer.allTestsSkipped,
      verifiedFingerprint: patchSnap.manifest.contentFingerprint,
      currentFingerprint: patchSnap.manifest.contentFingerprint,
      stale: false,
      reproductionVerified: autoVer.status === "passed" && toolTurn.hadPreEditVerificationFailure,
      regressionOnly: autoVer.status === "passed" && !toolTurn.hadPreEditVerificationFailure,
    };
    if (autoVer.status === "skipped" || autoVer.status === "unavailable") {
      send("status", { message: autoVer.output });
    } else {
      send("tool_call", { name: "run_verification", path: "auto (self-check)" });
      const verReq: CommandRequest = {
        id: `autover_${randomUUID().slice(0, 8)}`,
        kind: "run_command",
        command: autoVer.command || "verify:auto",
        allowed: true,
        output: autoVer.output,
        exitCode: autoVer.exitCode,
        status: "executed",
      };
      collectedToolItems.push(verReq);
      send("command_request", { ...verReq, cwd: toolTurn.currentLocalCwd });

      if (autoVer.status === "passed") {
        toolTurn.unrecoveredLoopBreaker = false;
        toolTurn.unrecoveredStuckDetector = false;
        toolTurn.unrecoveredTestStuckDetector = false;
        toolTurn.consecutivePostEditTestFailures = 0;
      } else {
        toolTurn.consecutivePostEditTestFailures += 1;
        // Verification failed — notify user clearly before rolling back pre-fix draft
        send("status", {
          message: "Auto-check found an error — fixing before final reply...",
        });
        if (toolTurn.assistantText !== assistantTextBeforeStep) {
          toolTurn.assistantText = assistantTextBeforeStep;
          send("replace_text", { text: toolTurn.assistantText });
        }
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText || "Applied code changes.",
        });
        chatMessages.push({
          role: "system",
          content: `<autonomous_verification_failed command="${autoVer.command}" exitCode="${autoVer.exitCode}">\nAutomatic project verification detected real errors after your edits. Do NOT report completion yet — read the exact errors below, fix ALL of them cleanly with edit_file, and re-run run_verification until exit code is 0:\n\n${(autoVer.output || "").slice(0, 5000)}\n</autonomous_verification_failed>`,
        });
        return { action: "returnValue" as const, value: "continue" as const };
      }
    }

  };
  // Review substantive edits once after an actual verification pass.
  const runAutomaticVerificationResult = await runAutomaticVerification();
  if (runAutomaticVerificationResult?.action === "returnValue") return runAutomaticVerificationResult.value;
  if (calls.length === 0 && toolTurn.hadFileEdits && toolTurn.verification.status === "passed" && canUseLocalFs && !isPlanMode) {
    const { editedPaths, changedLines } = summarizeAppliedTurnDiff(collectedToolItems);
    if (
      shouldRunAutoAdversarialCritic({
        editedFilesCount: editedPaths.length,
        totalDiffLines: changedLines,
        alreadyRan: turnProgress.autoCriticTriggered,
        isPlanMode,
        isDesktopControlTurn,
        isLocalMode: canUseLocalFs,
      })
    ) {
      turnProgress.autoCriticTriggered = true;
      send("intelligence_event", {
        kind: "critic",
        label: "Adversarial Critic",
        detail: `Auditing ${editedPaths.length} modified file(s)`,
      });
      const criticRes = await runAdversarialDiffCritic({
        cwd: toolTurn.currentLocalCwd,
        userRequest: message,
        touchedPaths: editedPaths,
        coderModelId: toolTurn.modelUsed,
        liveModels: liveCatalog.models,
        fallbackChain: modelChain,
        signal: request.signal,
      });
      if (criticRes.verdict === "issues_found" && criticRes.criticalIssues.length > 0) {
        send("intelligence_event", {
          kind: "critic",
          label: `Critic caught ${criticRes.criticalIssues.length} issue(s)`,
          detail: criticRes.criticModel || "deterministic-lsp",
        });
        send("tool_call", {
          name: "adversarial_critic",
          path: `${criticRes.criticModel || "lsp"} (${criticRes.criticalIssues.length} issue(s))`,
        });
        send("status", {
          message: `Self-review found ${criticRes.criticalIssues.length} issue(s) — refining patch...`,
        });
        if (toolTurn.assistantText !== assistantTextBeforeStep) {
          toolTurn.assistantText = assistantTextBeforeStep;
          send("replace_text", { text: toolTurn.assistantText });
        }
        const issueList = criticRes.criticalIssues
          .map(
            (iss, idx) =>
              `${idx + 1}. [${iss.severity.toUpperCase()}] ${iss.file}${iss.line ? `:${iss.line}` : ""} — ${iss.issue}\n   Fix: ${iss.fix}`
          )
          .join("\n");
        chatMessages.push({
          role: "assistant",
          content: stepProgress.stepText || "Applied code changes.",
        });
        chatMessages.push({
          role: "system",
          content: `<adversarial_diff_critic_findings source="${criticRes.source}" critic="${criticRes.criticModel || "lsp"}">\nAn independent ${criticRes.source === "deterministic-lsp" ? "compiler LSP check" : `cross-family reviewer (${criticRes.criticModel})`} found critical/high issue(s) in your patch before finalization. Fix EVERY genuine issue below with edit_file and re-verify before replying:\n\n${issueList}\n</adversarial_diff_critic_findings>`,
        });
        return "continue" as const;
      }
    }
  }
}
