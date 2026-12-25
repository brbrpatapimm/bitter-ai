import "server-only";
import type OpenAI from "openai";
import { randomUUID } from "crypto";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  compressConversationHistory,
  ToolLoopBreaker,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import { extractFallbackToolCalls, normalizeToolCalls } from "@/lib/stream-guard";
import { runProjectVerification } from "@/lib/project-intel";
import type { SubagentRunResult } from "@/lib/types";
import type { RunSubagentOptions } from "./types";
import { compressSubagentOutput, saveSubagentSession, trimSubagentMessagesAtomically } from "./sessions";
import { getSubagentCapabilities, isCliModelId, resolveSubagentPreset } from "./routing";
import { buildSubagentTools } from "./tool-defs";
import { executeSubagentToolCall, type SubagentToolContext } from "./tool-executor";
import { buildInitialSubagentMessages, callSubagentModel, classifySubagentFailureKind, getAbortError, stripRawToolMarkup } from "./model-caller";
import { resolveAgentSpawnContext } from "@/lib/workforce/agent-profiles";

function resolveStepToolCalls(
  responseMsg: OpenAI.Chat.Completions.ChatCompletionMessage,
  contentText: string,
  disableTools: boolean
) {
  if (disableTools) return [];
  const nativeCalls = responseMsg.tool_calls ?? [];
  if (nativeCalls.length > 0 || !contentText) return nativeCalls;
  return normalizeToolCalls(extractFallbackToolCalls(contentText)).map((fc) => ({
    id: fc.id,
    type: "function" as const,
    function: { name: fc.name, arguments: fc.arguments },
  }));
}

async function processSubagentToolCalls(params: {
  toolCalls: OpenAI.Chat.Completions.ChatCompletionMessageToolCall[];
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  state: SubagentRunResult;
  loopBreaker: ToolLoopBreaker;
  toolCtx: SubagentToolContext;
  onProgress?: (u: SubagentRunResult) => void;
}): Promise<void> {
  for (const tc of params.toolCalls) {
    params.state.stepsCount += 1;
    params.onProgress?.({ ...params.state });
    params.toolCtx.onStepLabel?.(`${tc.function.name}`);

    let args: Record<string, unknown> = {};
    try {
      args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      args = {};
    }

    const resolvedLoopPath =
      params.toolCtx.canUseLocalFs && typeof args.path === "string" && args.path.trim()
        ? resolveLocalPath(args.path, params.toolCtx.localCwd)
        : typeof args.path === "string"
          ? args.path
          : undefined;
    const loopCheck = params.loopBreaker.checkAndRecord(tc.function.name, tc.function.arguments || "{}", resolvedLoopPath);
    if (!loopCheck.allowed) {
      params.messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify({ blocked: true, reason: loopCheck.reason, error: loopCheck.message }),
      });
      continue;
    }

    const toolOut = await executeSubagentToolCall(tc.function.name, args, params.toolCtx);
    params.messages.push({ role: "tool", tool_call_id: tc.id, content: toolOut });
  }
}

function isStrictVerificationPass(ver: {
  exitCode: number;
  status?: string;
  ok?: boolean;
  zeroTestsDetected?: boolean;
}): boolean {
  return (
    ver.exitCode === 0 &&
    ver.status === "passed" &&
    ver.ok !== false &&
    !ver.zeroTestsDetected
  );
}

async function tryAutoVerifyAfterEdits(params: {
  localCwd: string;
  contentText: string;
  signal: AbortSignal;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  appendFeedback: boolean;
  onStepLabel?: (label: string) => void;
}): Promise<{ passed: boolean; reason: string | null }> {
  if (params.signal.aborted) throw getAbortError(params.signal);
  params.onStepLabel?.("Running automatic verification...");
  const ver = await runProjectVerification(params.localCwd, "auto");
  if (params.signal.aborted) throw getAbortError(params.signal);
  if (isStrictVerificationPass(ver)) {
    return { passed: true, reason: null };
  }
  const statusLabel = ver.zeroTestsDetected
    ? "zero tests executed"
    : ver.status && ver.status !== "passed"
      ? ver.status
      : `exit ${ver.exitCode}`;
  const reason = `Verification failed (${ver.command || "auto"}, ${statusLabel}).`;
  if (params.appendFeedback) {
    params.messages.push({ role: "assistant", content: params.contentText || "Applied edits." });
    params.messages.push({
      role: "user",
      content: `${reason} Fix ALL errors below with edit_file and re-run run_verification:\n${(ver.output || "").slice(0, 4000)}`,
    });
  }
  return { passed: false, reason };
}

async function runSubagentStepLoop(params: {
  boundedMaxSteps: number;
  disableTools: boolean;
  toolsCount: number;
  canWrite: boolean;
  localCwd: string;
  signal: AbortSignal;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  state: SubagentRunResult;
  loopBreaker: ToolLoopBreaker;
  toolCtx: SubagentToolContext;
  callModel: (withTools: boolean) => Promise<OpenAI.Chat.Completions.ChatCompletionMessage>;
  getEditFlags: () => { editedAnyFile: boolean; verifiedProject: boolean; editGeneration: number };
  markVerified: () => void;
  onProgress?: (u: SubagentRunResult) => void;
  onStepLabel?: (label: string) => void;
}): Promise<{ finalSummary: string; endedOnToolCalls: boolean; verificationFailure: string | null }> {
  let finalSummary = "";
  let endedOnToolCalls = false;
  let lastVerifiedAttemptGen = -1;
  let verificationFailure: string | null = null;

  for (let step = 0; step < params.boundedMaxSteps; step++) {
    if (params.signal.aborted) throw getAbortError(params.signal);
    if (step > 0) {
      const compressed = compressConversationHistory(params.messages as unknown as ChatCompressionMessage[], 32_000);
      params.messages.splice(0, params.messages.length, ...(compressed as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[]));
    }

    const responseMsg = await params.callModel(!params.disableTools && params.toolsCount > 0);
    if (params.signal.aborted) throw getAbortError(params.signal);
    const contentText = (responseMsg.content || "").trim();
    const toolCalls = resolveStepToolCalls(responseMsg, contentText, params.disableTools);
    const cleanedText = stripRawToolMarkup(contentText);
    if (cleanedText) finalSummary = cleanedText;

    if (toolCalls.length === 0) {
      const { editedAnyFile, verifiedProject, editGeneration } = params.getEditFlags();
      const needsAutoVerify = params.canWrite && editedAnyFile && !verifiedProject;
      if (needsAutoVerify) {
        const alreadyTriedThisGen = lastVerifiedAttemptGen === editGeneration;
        if (!alreadyTriedThisGen) {
          lastVerifiedAttemptGen = editGeneration;
          const canRetryFix = step < params.boundedMaxSteps - 1;
          const check = await tryAutoVerifyAfterEdits({
            localCwd: params.localCwd,
            contentText,
            signal: params.signal,
            messages: params.messages,
            appendFeedback: canRetryFix,
            onStepLabel: params.onStepLabel,
          });
          if (check.passed) {
            params.markVerified();
            verificationFailure = null;
          } else {
            verificationFailure = check.reason;
            if (canRetryFix) continue;
          }
        }
      }
      endedOnToolCalls = false;
      break;
    }

    endedOnToolCalls = true;
    params.messages.push({ role: "assistant", content: responseMsg.content ?? null, tool_calls: toolCalls });
    await processSubagentToolCalls({
      toolCalls, messages: params.messages, state: params.state, loopBreaker: params.loopBreaker, toolCtx: params.toolCtx, onProgress: params.onProgress,
    });
    if (params.signal.aborted) throw getAbortError(params.signal);
  }

  // Final gate: if step limit ended with unverified edits, run one mandatory check
  // so unchecked edits can never be published as done.
  const finalFlags = params.getEditFlags();
  if (!params.signal.aborted && params.canWrite && finalFlags.editedAnyFile && !finalFlags.verifiedProject && lastVerifiedAttemptGen !== finalFlags.editGeneration) {
    const check = await tryAutoVerifyAfterEdits({
      localCwd: params.localCwd,
      contentText: finalSummary,
      signal: params.signal,
      messages: params.messages,
      appendFeedback: false,
      onStepLabel: params.onStepLabel,
    });
    if (check.passed) {
      params.markVerified();
      verificationFailure = null;
    } else {
      verificationFailure = check.reason;
    }
  }

  return { finalSummary, endedOnToolCalls, verificationFailure };
}

function buildSubagentRunSetup(opts: RunSubagentOptions) {
  const disableTools = opts.disableTools ?? false;
  const maxSteps = opts.maxSteps ?? 8;
  const id = opts.reuseId?.trim() || `sub_${randomUUID().slice(0, 8)}`;
  const preset = resolveSubagentPreset(opts.spec.role, opts.spec.preset);
  const planLocked = Boolean(opts.isPlanMode || opts.teamBudget?.isPlanMode);
  const effectiveAllowWrite = !planLocked && Boolean(opts.spec.allowWrite && opts.allowMutations);
  const caps = getSubagentCapabilities(preset, opts.canUseLocalFs, effectiveAllowWrite);
  const canWrite = disableTools || planLocked ? false : caps.canWrite;
  const canVerify = disableTools || planLocked ? false : caps.canVerify;
  const tools = disableTools ? [] : buildSubagentTools(opts.canUseLocalFs, canWrite, canVerify, opts.localCwd);
  const state: SubagentRunResult = {
    id,
    ...(opts.parentGroupId ? { groupId: opts.parentGroupId } : {}),
    role: opts.spec.role.trim() || "Sub-Agent",
    prompt: opts.spec.prompt.trim(),
    status: "running",
    ...(opts.routingMode ? { routingMode: opts.routingMode } : {}),
    requestedModel: opts.pinnedModel ?? opts.modelChain[0] ?? undefined,
    ...(typeof opts.queueWaitMs === "number" ? { queueWaitMs: opts.queueWaitMs } : {}),
    attempts: [],
    stepsCount: 0,
    summary: "",
  };
  return {
    disableTools,
    planLocked,
    effectiveMaxTokens: opts.maxTokens ?? (disableTools ? 8192 : 4096),
    perStepTimeoutMs:
      opts.perStepTimeoutMs ??
      (isCliModelId(opts.pinnedModel ?? opts.modelChain[0]) ? 90_000 : 35_000),
    boundedMaxSteps: disableTools ? 1 : Math.max(4, Math.min(18, maxSteps)),
    preset,
    caps,
    canWrite,
    canVerify,
    tools,
    subCheckpointId: opts.checkpointId || `cp_sub_${Date.now()}_${id}`,
    state,
  };
}

export async function runSingleSubagent(opts: RunSubagentOptions): Promise<SubagentRunResult> {
  const t0 = Date.now();
  let effectiveSpec = opts.spec;
  let profileContextPrefix = "";
  if (opts.spec.agentProfileId && opts.spec.ownerId) {
    const resolved = resolveAgentSpawnContext({
      agentId: opts.spec.agentProfileId,
      ownerId: opts.spec.ownerId,
      workspaceRoot: opts.persistLocalCwd || opts.localCwd,
      activeUserInstruction: opts.spec.prompt,
      parentPolicy: {
        allowWrite: Boolean(opts.spec.allowWrite && opts.allowMutations),
        allowVerify: !opts.disableTools,
        allowShell: Boolean(opts.spec.allowWrite && opts.allowMutations),
        isPlanOnly: Boolean(opts.disableTools && !opts.allowMutations),
        forbiddenTargets: opts.spec.forbiddenTargets,
      },
      requestedTargets: opts.spec.allowedTargets,
      baseDataDir: opts.spec.workforceDataDir,
    });
    if (!resolved.ok) {
      const rejected: SubagentRunResult = {
        id: opts.reuseId?.trim() || `sub_${randomUUID().slice(0, 8)}`,
        role: opts.spec.role.trim() || "Sub-Agent",
        prompt: opts.spec.prompt.trim(),
        status: "failed",
        stepsCount: 0,
        summary: `Rejected: ${resolved.error}`,
        error: resolved.error,
        durationMs: Date.now() - t0,
      };
      opts.onProgress?.(rejected);
      return rejected;
    }
    effectiveSpec = {
      ...opts.spec,
      role: resolved.bundle.profile.displayName,
      preset: resolved.bundle.profile.preset,
      allowWrite: resolved.bundle.effectivePermissions.canWrite,
    };
    profileContextPrefix = `${resolved.bundle.promptText}\n\n`;
  }

  const setup = buildSubagentRunSetup({ ...opts, spec: effectiveSpec });
  const { state, preset, canWrite, canVerify, tools, disableTools } = setup;
  opts.onProgress?.({ ...state });

  let ownReservationId: string | undefined;
  let activeReservationId = opts.reservationId;
  let effectiveMaxTokens = setup.effectiveMaxTokens;
  if (opts.teamBudget && !activeReservationId) {
    const reserved = opts.teamBudget.reserveChild({
      childId: state.id,
      requestedTokens: setup.effectiveMaxTokens,
      modelRequested: opts.pinnedModel ?? opts.modelChain[0] ?? null,
    });
    if (!reserved.ok) {
      const blocked: SubagentRunResult = {
        ...state,
        status: "failed",
        summary: reserved.reason,
        error: reserved.reason,
        durationMs: Date.now() - t0,
      };
      opts.onProgress?.(blocked);
      return blocked;
    }
    ownReservationId = reserved.reservation.reservationId;
    activeReservationId = ownReservationId;
    effectiveMaxTokens = Math.min(effectiveMaxTokens, reserved.reservation.reservedTokens);
  }

  const messages = buildInitialSubagentMessages({
    existingMessages: opts.existingMessages,
    role: state.role, preset, localCwd: opts.localCwd, canWrite, canVerify,
    systemGuidance: `${profileContextPrefix}${setup.caps.systemGuidance}`, prompt: state.prompt,
  });

  const callModel = (withTools: boolean) =>
    callSubagentModel({
      modelChain: opts.modelChain, messages, tools, withTools,
      maxTokens: effectiveMaxTokens,
      liveModels: opts.liveModels,
      contextWindowByModel: opts.contextWindowByModel,
      pinnedModel: opts.pinnedModel ?? opts.teamBudget?.pinnedModel ?? null,
      allowCrossProviderFallback: opts.allowCrossProviderFallback,
      allowedFallbackModels: opts.allowedFallbackModels,
      teamBudget: opts.teamBudget,
      reservationId: activeReservationId,
      childId: state.id,
      perStepTimeoutMs: setup.perStepTimeoutMs, signal: opts.signal,
      onAttempt: (a) => {
        if (!state.attempts) state.attempts = [];
        if (state.attempts.length < 24) state.attempts.push(a);
        if (a.outcome === "failed" && a.failureKind) state.failureKind = a.failureKind;
      },
      onModelAttempt: (m) => { state.lastAttemptedModel = m; },
      onProviderWait: (ms) => { state.queueWaitMs = (state.queueWaitMs ?? 0) + ms; },
      onModelUsed: (m) => { state.modelUsed = m; },
    });

  try {
    if (opts.signal.aborted) throw getAbortError(opts.signal);
    let editedAnyFile = false;
    let verifiedProject = false;
    let editGeneration = 0;
    const toolCtx: SubagentToolContext = {
      canUseLocalFs: opts.canUseLocalFs, canWrite, canVerify, localCwd: opts.localCwd,
      fileMap: opts.fileMap, role: state.role, subCheckpointId: setup.subCheckpointId,
      checkpointOwner: opts.checkpointOwner,
      allowedTargets: opts.spec.allowedTargets,
      forbiddenTargets: opts.spec.forbiddenTargets,
      signal: opts.signal, onStepLabel: opts.onStepLabel,
      onFileEdited: () => {
        editedAnyFile = true;
        verifiedProject = false;
        editGeneration += 1;
      },
      onProjectVerified: () => {
        verifiedProject = true;
      },
    };

    const loopRes = await runSubagentStepLoop({
      boundedMaxSteps: setup.boundedMaxSteps, disableTools, toolsCount: tools.length,
      canWrite, localCwd: opts.localCwd, signal: opts.signal, messages, state,
      loopBreaker: new ToolLoopBreaker(3, 5), toolCtx, callModel,
      getEditFlags: () => ({ editedAnyFile, verifiedProject, editGeneration }),
      markVerified: () => { verifiedProject = true; },
      onProgress: opts.onProgress, onStepLabel: opts.onStepLabel,
    });
    if (opts.signal.aborted) throw getAbortError(opts.signal);
    let finalSummary = loopRes.finalSummary;

    if (canWrite && editedAnyFile && !verifiedProject) {
      state.status = "failed";
      state.durationMs = Date.now() - t0;
      state.error = loopRes.verificationFailure || "Sub-agent edits failed or lacked passing verification.";
      state.summary = compressSubagentOutput(
        finalSummary ? `${finalSummary}\n[Blocked: ${state.error}]` : `Failed: ${state.error}`
      );
      opts.onProgress?.({ ...state });
      return state;
    }

    if ((loopRes.endedOnToolCalls || !finalSummary) && !opts.signal.aborted) {
      messages.push({
        role: "user",
        content: "You have reached your tool budget. Synthesize everything you gathered above into a concise, high-signal factual report for the coordinator agent.",
      });
      const synthText = stripRawToolMarkup((await callModel(false)).content || "");
      if (opts.signal.aborted) throw getAbortError(opts.signal);
      if (synthText) finalSummary = synthText;
    }

    if (opts.signal.aborted) throw getAbortError(opts.signal);
    if (!finalSummary.trim()) {
      state.failureKind = "empty_report";
      throw new Error("Sub-agent returned an empty report after synthesis.");
    }
    delete state.failureKind;
    state.status = "done";
    state.summary = compressSubagentOutput(finalSummary);
    state.durationMs = Date.now() - t0;
    saveSubagentSession({
      id: state.id, role: state.role, preset, allowWrite: canWrite, canUseLocalFs: opts.canUseLocalFs,
      localCwd: opts.persistLocalCwd || opts.localCwd, allowMutations: opts.allowMutations,
      modelChain: opts.modelChain,
      pinnedModel: opts.pinnedModel ?? null,
      routingMode: opts.routingMode,
      allowCrossProviderFallback: opts.allowCrossProviderFallback,
      allowedFallbackModels: opts.allowedFallbackModels,
      messages: trimSubagentMessagesAtomically(messages, 28), lastUsedAt: Date.now(),
      ...(opts.spec.agentProfileId ? { agentProfileId: opts.spec.agentProfileId } : {}),
      ...(opts.spec.ownerId ? { ownerId: opts.spec.ownerId } : {}),
      ...(opts.spec.workforceDataDir ? { workforceDataDir: opts.spec.workforceDataDir } : {}),
    });
    opts.onProgress?.({ ...state });
    return state;
  } catch (err) {
    state.status = "failed";
    state.durationMs = Date.now() - t0;
    if (!state.failureKind) {
      state.failureKind = classifySubagentFailureKind(err, { aborted: opts.signal.aborted });
    }
    state.error = err instanceof Error ? err.message : "Sub-agent failed";
    state.summary = `Failed: ${state.error}`;
    opts.onProgress?.({ ...state });
    return state;
  } finally {
    if (opts.teamBudget && ownReservationId && !opts.signal.aborted) {
      opts.teamBudget.releaseReservation(ownReservationId, state.status === "done" ? "completed" : "failed");
    }
  }
}
