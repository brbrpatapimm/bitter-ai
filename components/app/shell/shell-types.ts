import type { AgentExecutionMode, AgentToolItem, ChatAttachment, PlanStep, StreamingToolTrace, SubagentGroupItem } from "@/lib/types";

export type ShellViewMode = "inbox" | "chat" | "explore" | "agents" | "automations";

export interface ConvStreamState {
  runId: number;
  text: string;
  status: string | null;
  stopping?: boolean;
  tools: AgentToolItem[];
  steps: StreamingToolTrace[];
  plan: PlanStep[];
  subagents: SubagentGroupItem[];
}

export interface ChatSendOptions {
  executionModeOverride?: AgentExecutionMode;
  skipAutoPlan?: boolean;
  modelPresetOverride?: string;
  isAutoRecovery?: boolean;
  conversationIdOverride?: string | null;
  workspaceIdOverride?: string;
  fromQueue?: boolean;
  queueItemId?: string;
}

export type SendChatMessage = (
  text: string,
  attachments?: ChatAttachment[],
  options?: ChatSendOptions,
) => Promise<boolean>;
