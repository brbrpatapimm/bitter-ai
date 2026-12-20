import "server-only";

import type OpenAI from "openai";
import { runAgyAcpText, streamAgyAcpChunks } from "./exec-antigravity";
import { runCliText, streamCliChunks } from "./exec-cli";
import { formatMessagesToPrompt } from "./prompt-format";
import type { AcpSessionContextMeta, CliCompatOptions } from "./types";

export function createCliProviderOpenAIClient(options: CliCompatOptions): OpenAI {
  const create = async (
    params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
    reqOptions?: { signal?: AbortSignal | null }
  ) => {
    const isAntigravity = options.kind === "antigravity";
    const extraParams = params as unknown as {
      reasoning_effort?: string;
      _bitter_conversation_id?: string;
      _bitter_turn_id?: string;
      _bitter_force_fresh_session?: boolean;
    };
    const reasoningEffort = extraParams.reasoning_effort;
    const sessionMeta: AcpSessionContextMeta = {
      conversationId: extraParams._bitter_conversation_id,
      turnId: extraParams._bitter_turn_id,
      forceFreshSession: extraParams._bitter_force_fresh_session,
    };
    const messages = Array.isArray(params.messages) ? params.messages : [];
    const tools = Array.isArray(params.tools) ? params.tools : undefined;
    const model = params.model || "auto";

    if (params.stream) {
      if (isAntigravity) {
        return streamAgyAcpChunks({
          model,
          messages,
          tools,
          reasoningEffort,
          extraEnv: options.extraEnv,
          signal: reqOptions?.signal,
          sessionMeta,
        });
      }
      const prompt = formatMessagesToPrompt(messages, tools, 24_000);
      return streamCliChunks(
        options.kind,
        model,
        prompt,
        options.extraEnv,
        reqOptions?.signal
      );
    }

    const content = isAntigravity
      ? await runAgyAcpText({
          model,
          messages,
          tools,
          reasoningEffort,
          extraEnv: options.extraEnv,
          signal: reqOptions?.signal,
          sessionMeta,
        })
      : await runCliText(
          options.kind,
          model,
          formatMessagesToPrompt(messages, tools, 24_000),
          options.extraEnv,
          reqOptions?.signal
        );

    const response: OpenAI.Chat.Completions.ChatCompletion = {
      id: `chatcmpl-${options.kind}-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content, refusal: null },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
    };
    return response;
  };

  return {
    chat: {
      completions: {
        create,
      },
    },
  } as unknown as OpenAI;
}
