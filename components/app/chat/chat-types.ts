import type { AvailableModel } from "@/lib/models";
import type {
  AgentExecutionMode,
  AgentToolItem,
  ChatAttachment,
  CommandRequest,
  ConversationData,
  EffortLevel,
  FileProposal,
  MessageData,
  PlanStep,
  StreamingToolTrace,
  SubagentGroupItem,
  UiReferenceShowcaseItem,
  UserQuestionItem,
  WorkspaceData,
} from "@/lib/types";
import { type PromptQueueState } from "@/lib/prompt-queue";

export interface ChatPaneProps {
  viewMode: "inbox" | "chat";
  workspaces: WorkspaceData[];
  activeWorkspace: WorkspaceData;
  conversations: ConversationData[];
  activeConversation: ConversationData | null;
  messages: MessageData[];
  streamingText: string;
  streamingStatus: string | null;
  streamingTools: AgentToolItem[];
  streamingSteps: StreamingToolTrace[];
  streamingPlan: PlanStep[];
  streamingSubagents: SubagentGroupItem[];
  latestStreamedMsgId: string | null;
  promptQueue: PromptQueueState;
  streamingConvId: string | null;
  streamingConvIds?: string[];
  isStreaming: boolean;
  runningCommand: boolean;
  activeModelUsed: string | null;
  fallbackFrom: string | null;
  chatError: string | null;
  rateLimitCountdown: number | null;
  onCancelAutoRetry: () => void;
  selectedModel: string;
  executionMode: AgentExecutionMode;
  effortLevel: EffortLevel;
  instructionFilesCount: number;
  models: AvailableModel[];
  isDesktop: boolean;
  terminalMode: "local" | "cloud";
  localCwd: string;
  onSelectModel: (model: string) => void;
  onChangeExecutionMode: (mode: AgentExecutionMode) => void;
  onChangeEffortLevel: (effort: EffortLevel) => void;
  onApprovePlan: (messageId: string) => void;
  onForkConversation: (upToMessageId?: string) => Promise<void>;
  onUndoToPoint?: (
    messageId: string,
    rollbackFiles: boolean
  ) => Promise<{ ok: boolean; restoredPrompt?: string }>;
  onCompactConversation: (instructions?: string) => Promise<void>;
  onClearConversation: () => Promise<void>;
  onDoctorDiagnostic: () => Promise<void>;
  onRollbackCheckpoint: (checkpointId?: string) => Promise<void>;
  onOpenMemorySettings: () => void;
  onOpenCustomProviderSettings?: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => void;
  onBackToInbox: () => void;
  onNewChat: () => void;
  onOpenCommandPalette: () => void;
  onSendMessage: (text: string, attachments?: ChatAttachment[]) => Promise<boolean | void>;
  onSendToBackground?: (text: string) => void;
  onAddQueuedPrompt: (text: string) => boolean;
  onEditQueued: (id: string, nextPrompt: string) => void;
  onSendQueuedNow: (id: string) => void;
  onRemoveQueued: (id: string) => void;
  onReorderQueued: (fromIndex: number, toIndex: number) => void;
  onResumeQueue: () => void;
  onClearQueue: () => void;
  onStopStreaming: () => void;
  onRetryLast: () => void;
  onSwitchModelAndContinue?: () => void;
  onProposalAction: (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => Promise<void>;
  onInspectProposal: (proposal: FileProposal, messageId: string) => void;
  onCommandAction: (
    messageId: string,
    req: CommandRequest,
    deny?: boolean
  ) => Promise<void>;
  externalDraftInsert?: { id: number; text: string } | null;
  activeQuestion?: UserQuestionItem | null;
  onAnswerQuestion?: (answerText: string) => void;
  onDismissQuestion?: () => void;
  activeUiReferenceId?: string | null;
  onOpenUiReference?: (item: UiReferenceShowcaseItem) => void;
  onOpenFileLink?: (href: string) => void;
}

export interface UndoTarget {
  messageId: string;
  content: string;
  removedCount: number;
  editedFilesAfter: number;
}

export type MessageActionHandlers = Pick<
  ChatPaneProps,
  "onUndoToPoint" | "onProposalAction" | "onInspectProposal" | "onCommandAction" | "onApprovePlan"
  | "onChangeExecutionMode" | "onSendMessage" | "onForkConversation" | "onRetryLast" | "onOpenUiReference"
> & { openBlankQueueInput: () => void };
