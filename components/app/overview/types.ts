import type { SkillUsedEntry } from "@/lib/types";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type { DocsSubTab } from "@/components/app/right-panel/types";

export interface WorkspaceHealthSnapshot {
  available: boolean;
  cwd?: string;
  languages?: string[];
  packageManager?: string | null;
  branch?: string | null;
  dirtyCount?: number;
  changedFiles?: string[];
  lastCommit?: string | null;
}

export interface OverviewModifiedFile {
  path: string;
  name: string;
  dir?: string;
  status?: string;
}

export interface OverviewUploadItem {
  id: string;
  name: string;
  kind: string;
  subtitle?: string;
}

export interface OverviewSubagentItem {
  id: string;
  role: string;
  prompt: string;
  status: "running" | "done" | "failed";
  summary?: string;
  stepsCount: number;
  durationMs?: number;
  autoSpawned?: boolean;
  conversationTitle?: string;
}

export interface LiveContextStats {
  usedChars: number;
  maxChars: number;
  estTokens: number;
  maxTokens: number;
  usagePct: number;
  level: "ok" | "warm" | "critical";
}

export interface LiveIntelligenceEvent {
  id: string;
  kind: "fast_scout" | "critic" | "compaction" | "tournament" | "lsp" | "memory";
  label: string;
  detail?: string;
  ts: number;
}

export interface IntelligenceSnapshot {
  ok: boolean;
  version: string;
  repoScope: string | null;
  repoRules: Array<{
    id: string;
    topicKey: string;
    content: string;
    hitCount: number;
    confidence: number;
    updatedAt: number;
  }>;
  traces: Array<{
    turnId: string;
    turnMode: string;
    startedAt: string;
    durationMs: number;
    modelUsed: string;
    outcome: string;
    stepsCount: number;
    toolsCount: number;
    recoveredErrors: number;
    unrecoveredErrors: number;
    guardsTriggered: string[];
  }>;
  doctorChecks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  update: {
    latestVersion: string | null;
    releaseUrl: string | null;
    hasUpdate: boolean;
  };
  memory?: {
    rssMb: number;
    heapUsedMb: number;
    readCacheFiles: number;
    activeTsLsp: number;
  };
  localLlm?: {
    localOnlyPrivacyMode: boolean;
    onlineEngines: Array<{ kind: string; name: string; modelCount: number; latencyMs: number }>;
    totalLocalModels: number;
    totalRamGb: number;
  };
}

export type ActivityStatusKind =
  | "idle"
  | "running"
  | "stopping"
  | "verified"
  | "completed_unverified"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "no_changes";

export interface OverviewActivitySummary {
  status: ActivityStatusKind;
  statusLabel: string;
  headline: string;
  appliedFiles: number;
  pendingFiles: number;
  skippedFiles: number;
  stepsCompleted: number;
  verificationState: "passed" | "failed" | "skipped" | "not_run";
  verificationDetail: string;
  modelActual: string;
  fallbackFrom: string | null;
  tokenUsageLabel: string;
  costLabel: string;
  durationLabel: string;
  hasConflict: boolean;
}

export interface OverviewPanelProps {
  modifiedFiles: OverviewModifiedFile[];
  uploads: OverviewUploadItem[];
  skillsUsed: SkillUsedEntry[];
  subagents?: OverviewSubagentItem[];
  activity?: OverviewActivitySummary | null;
  localCwd?: string | null;
  workspaceId?: string;
  conversationId?: string | null;
  pendingProposalsCount?: number;
  runningTerminal?: boolean;
  hasUiPreview?: boolean;
  uiPreviewCount?: number;
  docsSnapshot?: DocsSnapshot | null;
  liveContextStats?: LiveContextStats | null;
  liveIntelligenceEvents?: LiveIntelligenceEvent[];
  onSelectModifiedFile?: (filePath: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onOpenFiles?: () => void;
  onOpenDiff?: () => void;
  onOpenTerminal?: () => void;
  onOpenPreview?: () => void;
  onOpenDocs?: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
  onStopStreaming?: () => void;
  onInsertPrompt?: (prompt: string) => void;
}

export function buildPathDisplay(filePath: string): { name: string; dir?: string } {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length === 0) return { name: filePath };
  const name = parts[parts.length - 1] || filePath;
  const dirParts = parts.slice(0, -1);
  const dir = dirParts.length > 3 ? `…/${dirParts.slice(-2).join("/")}` : dirParts.length > 0 ? dirParts.join("/") : undefined;
  return { name, dir };
}

export function getFolderLabel(cwd?: string | null): string {
  if (!cwd) return "Workspace";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

export function formatStatusMeta(status?: string): { label: string; dotClass: string } {
  if (!status || status === "pending") return { label: "Pending", dotClass: "bg-amber-300/75" };
  if (status === "applied") return { label: "Saved", dotClass: "bg-emerald-400/70" };
  if (status === "rejected") return { label: "Skipped", dotClass: "bg-muted-foreground/50" };
  return { label: status.charAt(0).toUpperCase() + status.slice(1), dotClass: "bg-muted-foreground/70" };
}
