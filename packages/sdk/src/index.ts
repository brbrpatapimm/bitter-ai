export {
  EventStream,
  type ActionEvent,
  type AgentEvent,
  type AgentEventDraft,
  type AgentLifecycleState,
  type BaseAgentEvent,
  type ErrorEvent,
  type EventListener,
  type EventSource,
  type FinishEvent,
  type MessageEvent,
  type ObservationEvent,
  type StateChangeEvent,
} from "./events.js";

export {
  createWorkspaceTools,
  defineTool,
  evaluateSecurityPolicy,
  type JsonSchemaObject,
  type SecurityActionDescriptor,
  type SecurityPolicy,
  type ToolDefinition,
  type ToolExecutionContext,
} from "./tools.js";

export {
  Agent,
  Conversation,
  type AgentConfig,
  type ChatCompletionMessage,
  type CompletionProvider,
  type CompletionRequest,
  type CompletionResponse,
  type ConversationOptions,
  type ConversationResult,
  type OpenAiToolCall,
  type OpenAiToolSchema,
} from "./agent.js";

export {
  BitterHeadlessClient,
  parseSseFrame,
  type BitterHeadlessClientOptions,
  type CheckpointSummary,
  type HeadlessRunOptions,
  type HeadlessRunResult,
  type HeadlessSseEvent,
  type RollbackResult,
} from "./client.js";
