import type { AvailableModel } from "@/lib/models";
import type {
  BackgroundAgentSession,
  ConversationData,
  EngineeringTaskStatus,
  WorkflowPreset,
  WorkspaceData,
} from "@/lib/types";

export interface AgentsPaneProps {
  sessions: BackgroundAgentSession[];
  workspaces: WorkspaceData[];
  activeWorkspaceId: string;
  defaultLocalCwd?: string | null;
  models?: AvailableModel[];
  selectedModel?: string;
  conversations: ConversationData[];
  onSelectWorkspaceFolder?: (workspaceId: string) => Promise<void> | void;
  onOpenModelSettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
  onLaunchBackgroundAgent: (workspaceId: string, prompt: string, useWorktree?: boolean) => void;
  onOpenSession: (session: BackgroundAgentSession) => void;
  onStopSession: (key: string) => void;
  onDismissSession: (key: string) => void;
  onMergeWorktree?: (key: string) => Promise<void>;
  onDiscardWorktree?: (key: string) => Promise<void>;
  onSelectConversation: (conversationId: string) => void;
}

export type HubSection = "overview" | "board" | "deps" | "timeline" | "review" | "inbox" | "skills" | "metrics" | "background";

export const PRESET_LABELS: Record<WorkflowPreset, string> = {
  build_review_verify: "Build -> Review -> Verify",
  plan_build_review: "Plan -> Build -> Review",
  parallel_slices: "Parallel Worktree Slices",
  deep_audit: "Deep Audit (Read-Only)",
};

export const BOARD_COLUMNS: Array<{
  key: EngineeringTaskStatus;
  label: string;
  dotClass: string;
}> = [
  { key: "backlog", label: "Backlog", dotClass: "bg-zinc-500" },
  { key: "in_progress", label: "Running", dotClass: "bg-[#8fa9c7]" },
  { key: "in_review", label: "In Review", dotClass: "bg-[#d6b277]" },
  { key: "done", label: "Done", dotClass: "bg-[#8ab89d]" },
];

export function formatElapsed(startedAt: number, finishedAt?: number | null): string {
  const secs = Math.max(0, Math.floor(((finishedAt ?? Date.now()) - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}
