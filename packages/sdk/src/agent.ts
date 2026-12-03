import {
  EventStream,
  type AgentEvent,
  type AgentLifecycleState,
} from "./events.js";
import {
  evaluateSecurityPolicy,
  type SecurityPolicy,
  type ToolDefinition,
} from "./tools.js";

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatCompletionMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

export interface OpenAiToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface CompletionRequest {
  model: string;
  messages: ChatCompletionMessage[];
  tools?: OpenAiToolSchema[];
  signal?: AbortSignal;
}

export interface CompletionResponse {
  content: string | null;
  toolCalls?: OpenAiToolCall[];
}

export type CompletionProvider = (
  req: CompletionRequest
) => Promise<CompletionResponse>;

export interface AgentConfig {
  name: string;
  systemPrompt: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  tools?: ToolDefinition[];
  securityPolicy?: SecurityPolicy;
  maxIterations?: number;
  stuckThreshold?: number;
  completionProvider?: CompletionProvider;
}

interface RawOpenAiResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
  error?: { message?: string };
}

function createDefaultCompletionProvider(
  baseUrl: string,
  apiKey?: string
): CompletionProvider {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  return async (req: CompletionRequest): Promise<CompletionResponse> => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
      }),
      signal: req.signal,
    });

    const data = (await res.json()) as RawOpenAiResponse;
    if (!res.ok) {
      throw new Error(data.error?.message || `Completion failed with HTTP ${res.status}`);
    }

    const msg = data.choices?.[0]?.message;
    return {
      content: msg?.content ?? null,
      toolCalls: msg?.tool_calls,
    };
  };
}

/**
 * Declarative agent definition binding model, tools, security policy, and completion provider.
 */
export class Agent {
  readonly config: AgentConfig;
  readonly toolMap: Map<string, ToolDefinition>;

  constructor(config: AgentConfig) {
    this.config = config;
    this.toolMap = new Map();
    for (const tool of config.tools ?? []) {
      this.toolMap.set(tool.name, tool);
    }
  }

  getOpenAiToolSchemas(): OpenAiToolSchema[] {
    return Array.from(this.toolMap.values()).map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters as unknown as Record<string, unknown>,
      },
    }));
  }

  getCompletionProvider(): CompletionProvider {
    if (this.config.completionProvider) {
      return this.config.completionProvider;
    }
    return createDefaultCompletionProvider(
      this.config.baseUrl ?? "http://localhost:3000/v1",
      this.config.apiKey
    );
  }
}

export interface ConversationOptions {
  agent: Agent;
  workspaceCwd: string;
  eventStream?: EventStream;
  signal?: AbortSignal;
}

export interface ConversationResult {
  status: AgentLifecycleState;
  finalResponse: string;
  iterations: number;
  toolCallsCount: number;
  events: readonly AgentEvent[];
}

/**
 * Bitter Agent SDK Think -> Action -> SecurityCheck -> Observation -> StuckDetector loop.
 */
export class Conversation {
  private readonly agent: Agent;
  private readonly workspaceCwd: string;
  readonly eventStream: EventStream;
  private readonly signal?: AbortSignal;

  constructor(options: ConversationOptions) {
    this.agent = options.agent;
    this.workspaceCwd = options.workspaceCwd;
    this.eventStream = options.eventStream ?? new EventStream();
    this.signal = options.signal;
  }

  async run(userPrompt: string): Promise<ConversationResult> {
    const maxIterations = Math.max(1, this.agent.config.maxIterations ?? 16);
    const stuckThreshold = Math.max(2, this.agent.config.stuckThreshold ?? 3);
    const securityPolicy = this.agent.config.securityPolicy ?? "always_allow";
    const provider = this.agent.getCompletionProvider();
    const schemas = this.agent.getOpenAiToolSchemas();

    const messages: ChatCompletionMessage[] = [
      { role: "system", content: this.agent.config.systemPrompt },
      { role: "user", content: userPrompt },
    ];

    this.eventStream.emit({
      kind: "message",
      source: "user",
      role: "user",
      content: userPrompt,
    });
    this.eventStream.emit({
      kind: "state_change",
      source: "environment",
      state: "running",
    });

    let iterations = 0;
    let toolCallsCount = 0;
    let finalResponse = "";
    let lastCallSignature = "";
    let repeatedCallStreak = 0;

    try {
      for (let step = 0; step < maxIterations; step++) {
        if (this.signal?.aborted) {
          this.eventStream.emit({
            kind: "state_change",
            source: "environment",
            state: "aborted",
            reason: "Aborted by caller signal",
          });
          this.eventStream.emit({
            kind: "finish",
            source: "environment",
            status: "aborted",
            finalResponse,
            iterations,
            toolCallsCount,
          });
          return {
            status: "aborted",
            finalResponse,
            iterations,
            toolCallsCount,
            events: this.eventStream.getHistory(),
          };
        }

        iterations += 1;
        const reply = await provider({
          model: this.agent.config.model,
          messages,
          tools: schemas.length > 0 ? schemas : undefined,
          signal: this.signal,
        });

        const text = (reply.content ?? "").trim();
        const calls = reply.toolCalls ?? [];

        if (calls.length === 0) {
          finalResponse = text;
          this.eventStream.emit({
            kind: "message",
            source: "agent",
            role: "assistant",
            content: text,
          });
          this.eventStream.emit({
            kind: "state_change",
            source: "environment",
            state: "finished",
          });
          this.eventStream.emit({
            kind: "finish",
            source: "agent",
            status: "finished",
            finalResponse,
            iterations,
            toolCallsCount,
          });
          return {
            status: "finished",
            finalResponse,
            iterations,
            toolCallsCount,
            events: this.eventStream.getHistory(),
          };
        }

        messages.push({
          role: "assistant",
          content: reply.content ?? null,
          tool_calls: calls,
        });

        let stuckTriggered = false;
        for (const call of calls) {
          const toolName = call.function.name;
          let parsedArgs: Record<string, unknown> = {};
          try {
            const rawParsed = call.function.arguments ? JSON.parse(call.function.arguments) : {};
            if (rawParsed && typeof rawParsed === "object" && !Array.isArray(rawParsed)) {
              parsedArgs = rawParsed as Record<string, unknown>;
            }
          } catch {
            parsedArgs = {};
          }

          const signature = `${toolName}::${JSON.stringify(parsedArgs)}`;
          if (signature === lastCallSignature) {
            repeatedCallStreak += 1;
          } else {
            lastCallSignature = signature;
            repeatedCallStreak = 1;
          }

          if (repeatedCallStreak >= stuckThreshold) {
            const errMsg = `StuckDetector: Tool '${toolName}' was repeated ${repeatedCallStreak} consecutive times with identical arguments.`;
            this.eventStream.emit({
              kind: "error",
              source: "environment",
              code: "STUCK_LOOP",
              message: errMsg,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify({ error: errMsg, stuck: true }),
            });
            stuckTriggered = true;
            continue;
          }

          toolCallsCount += 1;
          this.eventStream.emit({
            kind: "action",
            source: "agent",
            toolCallId: call.id,
            tool: toolName,
            args: parsedArgs,
          });

          const toolDef = this.agent.toolMap.get(toolName);
          if (!toolDef) {
            const missingOutput = { error: `Unknown tool '${toolName}'.` };
            this.eventStream.emit({
              kind: "observation",
              source: "environment",
              toolCallId: call.id,
              tool: toolName,
              blocked: true,
              output: missingOutput,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(missingOutput),
            });
            continue;
          }

          const policyCheck = await evaluateSecurityPolicy(securityPolicy, {
            tool: toolName,
            args: parsedArgs,
            mutating: Boolean(toolDef.mutating),
          });

          if (!policyCheck.allowed) {
            const blockedOutput = {
              blocked: true,
              reason: policyCheck.reason ?? "Blocked by security policy.",
            };
            this.eventStream.emit({
              kind: "observation",
              source: "environment",
              toolCallId: call.id,
              tool: toolName,
              blocked: true,
              output: blockedOutput,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(blockedOutput),
            });
            continue;
          }

          let output: unknown;
          try {
            output = await toolDef.execute(parsedArgs, {
              cwd: this.workspaceCwd,
              signal: this.signal,
            });
          } catch (err) {
            output = {
              error: err instanceof Error ? err.message : String(err),
            };
          }

          this.eventStream.emit({
            kind: "observation",
            source: "environment",
            toolCallId: call.id,
            tool: toolName,
            output,
          });
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: typeof output === "string" ? output : JSON.stringify(output),
          });
        }

        if (stuckTriggered) {
          this.eventStream.emit({
            kind: "state_change",
            source: "environment",
            state: "stuck",
            reason: `Reached stuckThreshold (${stuckThreshold}) on ${lastCallSignature}`,
          });
          this.eventStream.emit({
            kind: "finish",
            source: "environment",
            status: "stuck",
            finalResponse,
            iterations,
            toolCallsCount,
          });
          return {
            status: "stuck",
            finalResponse,
            iterations,
            toolCallsCount,
            events: this.eventStream.getHistory(),
          };
        }
      }

      this.eventStream.emit({
        kind: "state_change",
        source: "environment",
        state: "max_iterations",
        reason: `Reached maxIterations (${maxIterations})`,
      });
      this.eventStream.emit({
        kind: "finish",
        source: "environment",
        status: "max_iterations",
        finalResponse,
        iterations,
        toolCallsCount,
      });
      return {
        status: "max_iterations",
        finalResponse,
        iterations,
        toolCallsCount,
        events: this.eventStream.getHistory(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.eventStream.emit({
        kind: "error",
        source: "environment",
        message: msg,
      });
      this.eventStream.emit({
        kind: "state_change",
        source: "environment",
        state: "error",
        reason: msg,
      });
      this.eventStream.emit({
        kind: "finish",
        source: "environment",
        status: "error",
        finalResponse,
        iterations,
        toolCallsCount,
      });
      return {
        status: "error",
        finalResponse,
        iterations,
        toolCallsCount,
        events: this.eventStream.getHistory(),
      };
    }
  }
}
