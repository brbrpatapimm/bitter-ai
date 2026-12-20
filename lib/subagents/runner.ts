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
import { getSubagentCapabilities, resolveSubagentPreset } from "./routing";
import { buildSubagentTools } from "./tool-defs";
import { executeSubagentToolCall, type SubagentToolContext } from "./tool-executor";
import { buildInitialSubagentMessages, callSubagentModel, getAbortError, stripRawToolMarkup } from "./model-caller";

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

async function tryAutoVerifyAfterEdits(params: {
  localCwd: string;
  contentText: string;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  onStepLabel?: (label: string) => void;
}): Promise<boolean> {
  params.onStepLabel?.("Running automatic verification...");
  const ver = await runProjectVerification(params.localCwd, "auto");
  if (ver.exitCode === 0) return true;
  params.messages.push({ role: "assistant", content: params.contentText || "Applied edits." });
  params.messages.push({
    role: "user",
    content: `Verification failed (${ver.command}, exit ${ver.exitCode}). Fix ALL errors below with edit_file and re-run run_verification:\n${(ver.output || "").slice(0, 4000)}`,
  });
  return false;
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
  getEditFlags: () => { editedAnyFile: boolean; verifiedProject: boolean };
  markVerified: () => void;
  onProgress?: (u: SubagentRunResult) => void;
  onStepLabel?: (label: string) => void;
}): Promise<{ finalSummary: string; endedOnToolCalls: boolean }> {
  let finalSummary = "";
  let endedOnToolCalls = false;
  let autoVerifyRan = false;

  for (let step = 0; step < params.boundedMaxSteps; step++) {
    if (params.signal.aborted) throw getAbortError(params.signal);
    if (step > 0) {
      const compressed = compressConversationHistory(params.messages as unknown as ChatCompressionMessage[], 32_000);
      params.messages.splice(0, params.messages.length, ...(compressed as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[]));
    }

    const responseMsg = await params.callModel(!params.disableTools && params.toolsCount > 0);
    const contentText = (responseMsg.content || "").trim();
    const toolCalls = resolveStepToolCalls(responseMsg, contentText, params.disableTools);
    const cleanedText = stripRawToolMarkup(contentText);
    if (cleanedText) finalSummary = cleanedText;

    if (toolCalls.length === 0) {
      const { editedAnyFile, verifiedProject } = params.getEditFlags();
      const shouldVerify = params.canWrite && editedAnyFile && !verifiedProject && !autoVerifyRan && step < params.boundedMaxSteps - 1;
      if (shouldVerify) {
        autoVerifyRan = true;
        const ok = await tryAutoVerifyAfterEdits({ localCwd: params.localCwd, contentText, messages: params.messages, onStepLabel: params.onStepLabel });
        if (!ok) continue;
        params.markVerified();
      }
      endedOnToolCalls = false;
      break;
    }

    endedOnToolCalls = true;
    params.messages.push({ role: "assistant", content: responseMsg.content ?? null, tool_calls: toolCalls });
    await processSubagentToolCalls({
      toolCalls, messages: params.messages, state: params.state, loopBreaker: params.loopBreaker, toolCtx: params.toolCtx, onProgress: params.onProgress,
    });
  }
  return { finalSummary, endedOnToolCalls };
}

function buildSubagentRunSetup(opts: RunSubagentOptions) {
  const disableTools = opts.disableTools ?? false;
  const maxSteps = opts.maxSteps ?? 8;
  const id = opts.reuseId?.trim() || `sub_${randomUUID().slice(0, 8)}`;
  const preset = resolveSubagentPreset(opts.spec.role, opts.spec.preset);
  const caps = getSubagentCapabilities(preset, opts.canUseLocalFs, Boolean(opts.spec.allowWrite && opts.allowMutations));
  const canWrite = disableTools ? false : caps.canWrite;
  const canVerify = disableTools ? false : caps.canVerify;
  const tools = disableTools ? [] : buildSubagentTools(opts.canUseLocalFs, canWrite, canVerify, opts.localCwd);
  const state: SubagentRunResult = {
    id, role: opts.spec.role.trim() || "Sub-Agent", prompt: opts.spec.prompt.trim(), status: "running", stepsCount: 0, summary: "",
  };
  return {
    disableTools,
    effectiveMaxTokens: opts.maxTokens ?? (disableTools ? 8192 : 4096),
    perStepTimeoutMs: opts.perStepTimeoutMs ?? 35_000,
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
  const setup = buildSubagentRunSetup(opts);
  const { state, preset, canWrite, canVerify, tools, disableTools } = setup;
  opts.onProgress?.({ ...state });

  const messages = buildInitialSubagentMessages({
    existingMessages: opts.existingMessages,
    role: state.role, preset, localCwd: opts.localCwd, canWrite, canVerify,
    systemGuidance: setup.caps.systemGuidance, prompt: state.prompt,
  });

  const callModel = (withTools: boolean) =>
    callSubagentModel({
      modelChain: opts.modelChain, messages, tools, withTools,
      maxTokens: setup.effectiveMaxTokens, perStepTimeoutMs: setup.perStepTimeoutMs, signal: opts.signal,
      onModelUsed: (m) => { state.modelUsed = m; },
    });

  try {
    let editedAnyFile = false;
    let verifiedProject = false;
    const toolCtx: SubagentToolContext = {
      canUseLocalFs: opts.canUseLocalFs, canWrite, canVerify, localCwd: opts.localCwd,
      fileMap: opts.fileMap, role: state.role, subCheckpointId: setup.subCheckpointId,
      checkpointOwner: opts.checkpointOwner, onStepLabel: opts.onStepLabel,
      onFileEdited: () => { editedAnyFile = true; },
      onProjectVerified: () => { verifiedProject = true; },
    };

    const loopRes = await runSubagentStepLoop({
      boundedMaxSteps: setup.boundedMaxSteps, disableTools, toolsCount: tools.length,
      canWrite, localCwd: opts.localCwd, signal: opts.signal, messages, state,
      loopBreaker: new ToolLoopBreaker(3, 5), toolCtx, callModel,
      getEditFlags: () => ({ editedAnyFile, verifiedProject }),
      markVerified: () => { verifiedProject = true; },
      onProgress: opts.onProgress, onStepLabel: opts.onStepLabel,
    });
    let finalSummary = loopRes.finalSummary;

    if ((loopRes.endedOnToolCalls || !finalSummary) && !opts.signal.aborted) {
      messages.push({
        role: "user",
        content: "You have reached your tool budget. Synthesize everything you gathered above into a concise, high-signal factual report for the coordinator agent.",
      });
      const synthText = stripRawToolMarkup((await callModel(false)).content || "");
      if (synthText) finalSummary = synthText;
    }

    state.status = "done";
    state.summary = compressSubagentOutput(finalSummary || "Sub-agent completed its inspection.");
    state.durationMs = Date.now() - t0;
    saveSubagentSession({
      id: state.id, role: state.role, preset, allowWrite: canWrite, canUseLocalFs: opts.canUseLocalFs,
      localCwd: opts.persistLocalCwd || opts.localCwd, allowMutations: opts.allowMutations,
      modelChain: opts.modelChain, messages: trimSubagentMessagesAtomically(messages, 28), lastUsedAt: Date.now(),
    });
    opts.onProgress?.({ ...state });
    return state;
  } catch (err) {
    state.status = "failed";
    state.durationMs = Date.now() - t0;
    state.error = err instanceof Error ? err.message : "Sub-agent failed";
    state.summary = `Failed: ${state.error}`;
    opts.onProgress?.({ ...state });
    return state;
  }
}
