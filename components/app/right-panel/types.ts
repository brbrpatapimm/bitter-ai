import type { EditorSelectionContext } from "@/components/app/monaco-panel";
import type { TerminalEntry } from "@/components/app/terminal-panel";
import type {
  LiveContextStats,
  LiveIntelligenceEvent,
  OverviewActivitySummary,
  OverviewModifiedFile,
  OverviewSubagentItem,
  OverviewUploadItem,
} from "@/components/app/overview-panel";
import type {
  FileProposal,
  SkillUsedEntry,
  UiReferenceOption,
  UiReferenceShowcaseItem,
  WorkspaceFileData,
} from "@/lib/types";

export type RightTab =
  | "overview"
  | "preview"
  | "files"
  | "diff"
  | "terminal"
  | "docs"
  | "scratchpad";

export type DocsSubTab = "session" | "workspace" | "scratchpad";

export interface PendingProposalItem {
  messageId: string;
  proposal: FileProposal;
}

export interface RightPanelProps {
  activeTab: RightTab;
  onTabChange: (tab: RightTab) => void;
  onClose?: () => void;
  conversationId?: string | null;
  files: WorkspaceFileData[];
  selectedFilePath: string | null;
  onSelectFile: (path: string) => void;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  proposals: PendingProposalItem[];
  activeProposalId: string | null;
  onSelectProposal: (proposalId: string) => void;
  onProposalAction: (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => Promise<void>;
  terminalEntries: TerminalEntry[];
  onRunTerminalCommand: (command: string) => Promise<void>;
  onClearTerminal: () => void;
  runningCommand: boolean;
  isDesktop?: boolean;
  terminalMode?: "local" | "cloud";
  localCwd?: string;
  workspaceId?: string;
  onAskAiSelection?: (ctx: EditorSelectionContext) => void;
  onRefreshFiles?: () => void;
  overviewModifiedFiles?: OverviewModifiedFile[];
  overviewUploads?: OverviewUploadItem[];
  overviewSkillsUsed?: SkillUsedEntry[];
  overviewSubagents?: OverviewSubagentItem[];
  overviewActivity?: OverviewActivitySummary | null;
  liveContextStats?: LiveContextStats | null;
  liveIntelligenceEvents?: LiveIntelligenceEvent[];
  onSelectOverviewFile?: (filePath: string) => void;
  onStopStreaming?: () => void;
  onQuickPrompt?: (prompt: string) => void;
  onInsertPrompt?: (prompt: string) => void;
  activeUiReference?: UiReferenceShowcaseItem | null;
  allUiReferences?: UiReferenceShowcaseItem[];
  onSelectUiReference?: (item: UiReferenceShowcaseItem) => void;
  onPickUiReferenceOption?: (
    option: UiReferenceOption,
    index: number,
    showcaseTitle: string
  ) => void;
  onReviseUiReferenceOption?: (
    option: UiReferenceOption,
    index: number,
    showcaseTitle: string
  ) => void;
}
