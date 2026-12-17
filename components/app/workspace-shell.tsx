"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { motion } from "motion/react";
import { Loader2, PanelLeft, PanelRight, RotateCcw, Search, Settings } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { press, springs } from "@/lib/motion";
import {
  applyAppearanceToDocument,
  loadAppearanceSettings,
  toggleLightDarkAppearance,
} from "@/lib/appearance-store";
import {
  KEYBINDS_EVENT,
  loadKeybinds,
  matchesKeybindEvent,
  type KeybindMap,
} from "@/lib/keybinds-store";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { DesktopWindowControls } from "@/components/desktop-window-controls";
import { invokeTauri, isTauriDesktop, openExternalUrl, pickLocalFolder, windowSetMode } from "@/lib/tauri";
import {
  loadAllWorkspaceMeta,
  removeWorkspaceMeta,
  updateWorkspaceMeta,
  type WorkspaceLocalMeta,
} from "@/lib/workspace-meta";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Sidebar } from "@/components/app/sidebar";
import { ChatPane } from "@/components/app/chat-pane";
import { ExplorePane } from "@/components/app/explore-pane";
import { AgentsPane } from "@/components/app/agents-pane";
import { AutomationsPane } from "@/components/app/automations-pane";
import { BitterLoadingScreen } from "@/components/app/bitter-loading-screen";
import {
  RightPanel,
  type PendingProposalItem,
  type RightTab,
} from "@/components/app/right-panel";
import {
  buildPathDisplay,
  type LiveContextStats,
  type LiveIntelligenceEvent,
  type OverviewModifiedFile,
  type OverviewSubagentItem,
  type OverviewUploadItem,
} from "@/components/app/overview-panel";
import { CommandPalette } from "@/components/app/command-palette";
import {
  SettingsDialog,
  type MonitorSettingsState,
  type SettingsTab,
} from "@/components/app/settings-dialog";
import type { TerminalEntry } from "@/components/app/terminal-panel";
import type { AvailableModel } from "@/lib/models";
import { parseManualPlanSlash } from "@/lib/plan-mode";
import {
  clearPromptQueueState,
  createEmptyPromptQueueState,
  editPromptQueueItem,
  enqueuePromptItem,
  evaluateTurnOutcome,
  popPromptQueueItemById,
  removePromptQueueItem,
  reorderPromptQueueItems,
  restorePromptQueueOnStartup,
  resumePromptQueue,
  transitionQueueOnTurnEnd,
  type PromptQueueItem,
  type PromptQueueState,
  type TurnCompletionOutcome,
} from "@/lib/prompt-queue";
import type {
  AgentExecutionMode,
  AgentToolItem,
  BackgroundAgentSession,
  ChatAttachment,
  CommandRequest,
  ConversationData,
  EffortLevel,
  FileProposal,
  ImagePreviewItem,
  MessageData,
  PlanStep,
  ProfileData,
  StreamingToolTrace,
  SubagentGroupItem,
  WorkspaceData,
  WorkspaceFileData,
} from "@/lib/types";

interface WorkspaceShellProps {
  initialProfile: ProfileData;
  userEmail: string | null;
  initialWorkspaces: WorkspaceData[];
  initialConversations: ConversationData[];
  initialFiles: WorkspaceFileData[];
  initialModels: AvailableModel[];
}

function summarizePreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[#>*_~\-|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function parseSseFrame(frame: string): { eventName: string; payload: Record<string, unknown> } | null {
  const lines = frame.split(/\r?\n/);
  let eventName = "message";
  let dataLine = "";
  for (const line of lines) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
  }
  if (!dataLine) return null;
  try {
    const parsed = JSON.parse(dataLine);
    if (parsed && typeof parsed === "object") {
      return { eventName, payload: parsed as Record<string, unknown> };
    }
    return null;
  } catch {
    return null;
  }
}

interface ConvStreamState {
  runId: number;
  text: string;
  status: string | null;
  tools: AgentToolItem[];
  steps: StreamingToolTrace[];
  plan: PlanStep[];
  subagents: SubagentGroupItem[];
}

const EMPTY_STREAM_TOOLS: AgentToolItem[] = [];
const EMPTY_STREAM_STEPS: StreamingToolTrace[] = [];
const EMPTY_STREAM_PLAN: PlanStep[] = [];
const EMPTY_STREAM_SUBAGENTS: SubagentGroupItem[] = [];
const EMPTY_PROMPT_QUEUE: PromptQueueState = createEmptyPromptQueueState();
const QUEUE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function WorkspaceShell({
  initialProfile,
  userEmail,
  initialWorkspaces,
  initialConversations,
  initialFiles,
  initialModels,
}: WorkspaceShellProps) {
  const { setTheme } = useTheme();
  const [profile, setProfile] = React.useState<ProfileData>(initialProfile);
  const [workspaces, setWorkspaces] = React.useState<WorkspaceData[]>(initialWorkspaces);
  const [activeWorkspaceId, setActiveWorkspaceId] = React.useState<string>(
    initialWorkspaces[0]?.id ?? ""
  );
  const [conversations, setConversations] =
    React.useState<ConversationData[]>(initialConversations);
  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(
    null
  );
  const [viewMode, setViewMode] = React.useState<
    "inbox" | "chat" | "explore" | "agents" | "automations"
  >("inbox");
  const [activeAutomationsCount, setActiveAutomationsCount] = React.useState(0);
  const [availableUpdate, setAvailableUpdate] = React.useState<{
    hasUpdate: boolean;
    latestVersion: string | null;
    releaseUrl: string | null;
    canAutoInstall: boolean;
  } | null>(null);
  const [applyingUpdate, setApplyingUpdate] = React.useState(false);
  const newChatDebounceRef = React.useRef<number>(0);
  const handleSendMessageRef = React.useRef<((msg: string) => Promise<void>) | null>(null);
  const [messages, setMessages] = React.useState<MessageData[]>([]);
  const [files, setFiles] = React.useState<WorkspaceFileData[]>(initialFiles);
  const [selectedFilePath, setSelectedFilePath] = React.useState<string | null>(
    initialFiles[0]?.path ?? null
  );
  const [models, setModels] = React.useState<AvailableModel[]>(initialModels);
  const [selectedModel, setSelectedModel] = React.useState<string>(
    initialProfile.default_model === "fast"
      ? "balanced"
      : initialProfile.default_model || "balanced"
  );
  const [executionMode, setExecutionMode] = React.useState<AgentExecutionMode>("auto");
  const [effortLevel, setEffortLevel] = React.useState<EffortLevel>("high");
  const [instructionFilesCount, setInstructionFilesCount] = React.useState(0);

  const refreshLiveModels = React.useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/models", { cache: "no-store" });
      if (!res.ok) return false;
      const data = (await res.json()) as { models?: AvailableModel[]; live?: boolean };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setModels(data.models);
      }
      return Boolean(data.live);
    } catch {
      return false;
    }
  }, []);

  // Fast workspace boot gate (~900ms min crouch + ~820ms Katana slash & 37° blade-split):
  // - On Desktop launch (?desktopReady=1), reveal main immediately after 2 paint frames while
  //   live model discovery completes asynchronously in the background (never blocking splash!).
  // - On Web / manual refresh, shows the compact horizontal 364x168 Ronin splash without stalling.
  const BOOT_PRE_SLASH_MS = 900;
  const [bootVisible, setBootVisible] = React.useState(true);
  const [bootLeaving, setBootLeaving] = React.useState(false);
  const [bootProgress, setBootProgress] = React.useState(14);
  const [bootStatus, setBootStatus] = React.useState("Preparing workspace");

  React.useEffect(() => {
    let cancelled = false;
    const win = window as Window & { __BITTER_BOOT_START__?: number };
    const params = new URLSearchParams(window.location.search);
    const desktopReady = params.get("desktopReady") === "1";
    if (params.has("desktopReady")) {
      params.delete("desktopReady");
      const nextSearch = params.toString();
      const nextUrl =
        window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
      window.history.replaceState(null, "", nextUrl);
    }

    const startedAt =
      typeof win.__BITTER_BOOT_START__ === "number"
        ? win.__BITTER_BOOT_START__
        : performance.now();
    win.__BITTER_BOOT_START__ = startedAt;

    let workspaceReady = false;
    let finishing = false;
    let rafId = 0;
    let hideTimer = 0;

    const waitTwoFrames = new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });

    const triggerBackgroundModelRefresh = () => {
      void refreshLiveModels().then((isLive) => {
        if (!cancelled && !isLive) {
          window.setTimeout(() => {
            if (!cancelled) void refreshLiveModels();
          }, 2500);
        }
      });
    };

    if (desktopReady) {
      // Desktop 2-window single-splash architecture:
      // Reveal `main` immediately after 2 paint frames — NEVER block splash on network model probes!
      setBootVisible(false);
      triggerBackgroundModelRefresh();
      void waitTwoFrames.finally(() => {
        if (cancelled) return;
        delete win.__BITTER_BOOT_START__;
        if (isTauriDesktop()) {
          void windowSetMode("workspace");
        }
      });
    } else {
      triggerBackgroundModelRefresh();
      void waitTwoFrames.finally(() => {
        workspaceReady = true;
      });

      const tickBoot = (now: number) => {
        if (cancelled) return;
        const elapsed = Math.max(0, now - startedAt);
        const ratio = Math.min(1, elapsed / BOOT_PRE_SLASH_MS);
        const eased = 1 - Math.pow(1 - ratio, 2.2);
        const nextPct = workspaceReady
          ? Math.min(96, Math.round(10 + eased * 86))
          : Math.min(88, Math.round(10 + eased * 78));

        setBootProgress(nextPct);
        if (elapsed >= 1650 && workspaceReady) {
          setBootStatus("Finalizing workspace");
        } else if (elapsed >= 800) {
          setBootStatus("Loading models & workspace");
        }

        if (workspaceReady && elapsed >= BOOT_PRE_SLASH_MS && !finishing) {
          finishing = true;
          setBootProgress(100);
          setBootStatus("Workspace ready");
          delete win.__BITTER_BOOT_START__;
          if (isTauriDesktop()) {
            void windowSetMode("workspace");
          }
          // Immediately trigger the 820ms Hekireki Issen Katana Slash + 37° Blade-Split Finale
          setBootLeaving(true);
          hideTimer = window.setTimeout(() => {
            if (!cancelled) setBootVisible(false);
          }, 840);
          return;
        }

        rafId = window.requestAnimationFrame(tickBoot);
      };

      rafId = window.requestAnimationFrame(tickBoot);
    }

    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void refreshLiveModels();
    }, 120_000);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(hideTimer);
      window.clearInterval(interval);
    };
  }, [refreshLiveModels]);

  // Panel visibility
  const [showSidebar, setShowSidebar] = React.useState(true);
  const [showEditor, setShowEditor] = React.useState(true);
  const [rightTab, setRightTab] = React.useState<RightTab>("overview");
  const [activeUiReference, setActiveUiReference] =
    React.useState<import("@/lib/types").UiReferenceShowcaseItem | null>(null);
  const [activeProposalId, setActiveProposalId] = React.useState<string | null>(null);
  const [externalDraftInsert, setExternalDraftInsert] = React.useState<{
    id: number;
    text: string;
  } | null>(null);
  const [activeQuestion, setActiveQuestion] = React.useState<
    import("@/lib/types").UserQuestionItem | null
  >(null);

  React.useEffect(() => {
    setActiveQuestion(null);
  }, [activeConversationId]);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [settingsTab, setSettingsTab] = React.useState<SettingsTab>("general");
  const [customProviderSignal, setCustomProviderSignal] = React.useState(0);
  const [monitorSettings, setMonitorSettings] = React.useState<MonitorSettingsState>({
    enabled: false,
    intervalSec: 10,
    captureScreenshots: true,
    includeInChat: true,
  });

  // Load saved Live Screen Monitor + Agent Preferences / BITTER.md status
  const refreshAgentContextMeta = React.useCallback((cwdPath?: string, wsId?: string) => {
    const params = new URLSearchParams();
    if (cwdPath) params.set("cwd", cwdPath);
    if (wsId) params.set("workspaceId", wsId);
    fetch(`/api/memory?${params.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        if (d.preferences?.defaultEffort) {
          setEffortLevel(d.preferences.defaultEffort);
        }
        if (Array.isArray(d.instructionFiles)) {
          setInstructionFilesCount(d.instructionFiles.length);
        }
      })
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    const t = window.setTimeout(() => {
      fetch("/api/monitor", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.settings) setMonitorSettings(d.settings);
        })
        .catch(() => {});
    }, 3600);
    return () => window.clearTimeout(t);
  }, []);

  // Quiet 60s background heartbeat for Scheduled Automations
  React.useEffect(() => {
    const loadCount = () => {
      fetch("/api/automations?tick=1", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { automations?: Array<{ enabled: boolean; name: string }>; ranIds?: string[] } | null) => {
          if (Array.isArray(d?.automations)) {
            setActiveAutomationsCount(d.automations.filter((a) => a.enabled).length);
          }
          if (Array.isArray(d?.ranIds) && d.ranIds.length > 0) {
            toast.message(`Scheduled routine finished (${d.ranIds.length})`);
          }
        })
        .catch(() => {});
    };
    const initTimer = window.setTimeout(loadCount, 5000);
    const interval = window.setInterval(loadCount, 60_000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, []);

  React.useEffect(() => {
    if (!monitorSettings.enabled) return;
    // Enforce >=15s passive background cadence and skip when app is hidden to keep CPU/RAM low
    const ms = Math.max(15, monitorSettings.intervalSec) * 1000;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      fetch("/api/monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "tick" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            d: {
              ambientHint?: {
                message: string;
                suggestedPrompt: string;
              } | null;
            } | null
          ) => {
            if (d?.ambientHint?.message) {
              const hint = d.ambientHint;
              toast(hint.message, {
                duration: 9000,
                action: {
                  label: "Fix in Chat",
                  onClick: () => {
                    setViewMode("chat");
                    void handleSendMessageRef.current?.(hint.suggestedPrompt);
                  },
                },
              });
            }
          }
        )
        .catch(() => {});
    }, ms);
    return () => window.clearInterval(timer);
  }, [monitorSettings.enabled, monitorSettings.intervalSec]);

  // Per-conversation concurrent streaming state (supports 5+ parallel runs)
  const [streamsByConv, setStreamsByConv] = React.useState<Record<string, ConvStreamState>>({});
  const [activeDraftKey, setActiveDraftKey] = React.useState<string | null>(null);
  const activeDraftKeyRef = React.useRef<string | null>(null);
  const [bgSessions, setBgSessions] = React.useState<BackgroundAgentSession[]>([]);
  const [liveContextStats, setLiveContextStats] = React.useState<LiveContextStats | null>(null);
  const [liveIntelligenceEvents, setLiveIntelligenceEvents] = React.useState<LiveIntelligenceEvent[]>([]);

  React.useEffect(() => {
    activeDraftKeyRef.current = activeDraftKey;
  }, [activeDraftKey]);

  const updateConvStream = React.useCallback(
    (key: string, updater: (cur: ConvStreamState) => ConvStreamState) => {
      setStreamsByConv((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        return { ...prev, [key]: updater(cur) };
      });
    },
    []
  );
  const [serverBgJobs, setServerBgJobs] = React.useState<BackgroundAgentSession[]>([]);
  const prevServerJobStatusRef = React.useRef<Map<string, string>>(new Map());
  const serverBgInitializedRef = React.useRef(false);
  const bgControllersRef = React.useRef<Map<string, AbortController>>(new Map());

  const mergedBgSessions = React.useMemo(() => {
    const serverIds = new Set(serverBgJobs.map((j) => j.key));
    const localOnly = bgSessions.filter((s) => !s.serverJobId && !serverIds.has(s.key));
    return [...serverBgJobs, ...localOnly].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [serverBgJobs, bgSessions]);

  const applyServerBgJobs = React.useCallback((jobs: BackgroundAgentSession[]) => {
    const prevMap = prevServerJobStatusRef.current;
    if (serverBgInitializedRef.current) {
      for (const job of jobs) {
        const prevStatus = prevMap.get(job.key);
        if (
          (prevStatus === "running" || prevStatus === "queued") &&
          (job.status === "completed" || job.status === "error")
        ) {
          const isOk = job.status === "completed";
          const label = isOk
            ? `Background agent finished: ${job.title}`
            : `Background agent failed: ${job.title}`;
          if (isOk) {
            toast.success(label, {
              description:
                job.worktreeState === "active" && job.changedFiles?.length
                  ? `${job.changedFiles.length} file(s) ready to review & merge`
                  : job.preview || "Open Agents to view full report",
              action: {
                label: "View",
                onClick: () => setViewMode("agents"),
              },
            });
          } else {
            toast.error(label, {
              description: job.error || "Open Agents for details",
              action: {
                label: "View",
                onClick: () => setViewMode("agents"),
              },
            });
          }
          if (
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted" &&
            document.hidden
          ) {
            try {
              const notif = new Notification(
                isOk ? "Bitter AI — Background Agent Finished" : "Bitter AI — Background Agent Failed",
                {
                  body: job.title,
                  silent: false,
                }
              );
              notif.onclick = () => {
                window.focus();
                setViewMode("agents");
              };
            } catch {
              // ignore notification API errors in restricted webviews
            }
          }
        }
      }
    }
    const nextMap = new Map<string, string>();
    for (const job of jobs) {
      nextMap.set(job.key, job.status);
    }
    prevServerJobStatusRef.current = nextMap;
    serverBgInitializedRef.current = true;
    setServerBgJobs(jobs);
  }, []);

  const refreshServerBgJobs = React.useCallback(async () => {
    try {
      const res = await fetch("/api/background-jobs");
      if (!res.ok) return;
      const data = (await res.json()) as { jobs?: BackgroundAgentSession[] };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
    } catch {
      // ignore transient network errors
    }
  }, [applyServerBgJobs]);

  const hasActiveServerBgJobs = React.useMemo(
    () => serverBgJobs.some((j) => j.status === "running" || j.status === "queued"),
    [serverBgJobs]
  );

  React.useEffect(() => {
    void refreshServerBgJobs();
  }, [refreshServerBgJobs]);

  React.useEffect(() => {
    const intervalMs = hasActiveServerBgJobs ? 3000 : 60_000;
    const timer = window.setInterval(() => {
      if (document.hidden && !hasActiveServerBgJobs) return;
      void refreshServerBgJobs();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasActiveServerBgJobs, refreshServerBgJobs]);
  const [latestStreamedMsgId, setLatestStreamedMsgId] = React.useState<string | null>(null);
  const [activeModelUsed, setActiveModelUsed] = React.useState<string | null>(null);
  const [fallbackFrom, setFallbackFrom] = React.useState<string | null>(null);
  const [chatError, setChatError] = React.useState<string | null>(null);
  const [rateLimitCountdown, setRateLimitCountdown] = React.useState<number | null>(null);
  const rateLimitAutoRetriedRef = React.useRef(false);
  const rateLimitTimerRef = React.useRef<number | null>(null);

  const cancelAutoRetryCountdown = React.useCallback(() => {
    if (rateLimitTimerRef.current !== null) {
      window.clearInterval(rateLimitTimerRef.current);
      rateLimitTimerRef.current = null;
    }
    setRateLimitCountdown(null);
  }, []);

  React.useEffect(() => {
    return () => {
      if (rateLimitTimerRef.current !== null) {
        window.clearInterval(rateLimitTimerRef.current);
      }
    };
  }, []);
  const lastPromptByConvRef = React.useRef<
    Map<string, { text: string; attachments?: ChatAttachment[] }>
  >(new Map());
  const [queueByConv, setQueueByConv] = React.useState<Record<string, PromptQueueState>>({});
  const queueByConvRef = React.useRef<Record<string, PromptQueueState>>({});
  const recoveredQueueConvsRef = React.useRef<Set<string>>(new Set());
  const immediateNextByConvRef = React.useRef<Map<string, PromptQueueItem>>(new Map());
  const userStoppedByConvRef = React.useRef<Map<string, boolean>>(new Map());
  const nextRunIdRef = React.useRef(0);
  const activeConversationIdRef = React.useRef<string | null>(activeConversationId);
  const abortByConvRef = React.useRef<Map<string, AbortController>>(new Map());

  React.useEffect(() => {
    queueByConvRef.current = queueByConv;
  }, [queueByConv]);

  const setConvQueueState = React.useCallback(
    (key: string, updater: (cur: PromptQueueState) => PromptQueueState) => {
      setQueueByConv((prev) => {
        const cur = prev[key] ?? EMPTY_PROMPT_QUEUE;
        const nextState = updater(cur);
        const nextMap = { ...prev, [key]: nextState };
        queueByConvRef.current = nextMap;
        return nextMap;
      });
    },
    []
  );

  React.useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const currentStreamKey = activeConversationId ?? activeDraftKey;
  const activeStream = currentStreamKey ? streamsByConv[currentStreamKey] : undefined;
  const isStreaming = Boolean(activeStream);
  const streamingConvId = activeStream ? currentStreamKey : null;
  const streamingConvKey = Object.keys(streamsByConv).sort().join("|");
  const streamingConvIds = React.useMemo(
    () => (streamingConvKey ? streamingConvKey.split("|") : []),
    [streamingConvKey]
  );
  const streamingText = activeStream?.text ?? "";
  const streamingStatus = activeStream?.status ?? null;
  const streamingTools = activeStream?.tools ?? EMPTY_STREAM_TOOLS;
  const streamingSteps = activeStream?.steps ?? EMPTY_STREAM_STEPS;
  const streamingPlan = activeStream?.plan ?? EMPTY_STREAM_PLAN;
  const streamingSubagents = activeStream?.subagents ?? EMPTY_STREAM_SUBAGENTS;
  const activePromptQueue = currentStreamKey
    ? (queueByConv[currentStreamKey] ?? EMPTY_PROMPT_QUEUE)
    : EMPTY_PROMPT_QUEUE;
  const hasRunningAgents = React.useMemo(
    () =>
      Object.keys(streamsByConv).length > 0 ||
      mergedBgSessions.some((s) => s.status === "running" || s.status === "queued"),
    [streamsByConv, mergedBgSessions]
  );

  // Terminal & local directory state (desktop always runs in local mode)
  const [terminalEntries, setTerminalEntries] = React.useState<TerminalEntry[]>([]);
  const [runningCommand, setRunningCommand] = React.useState(false);
  const [isDesktop, setIsDesktop] = React.useState(false);

  const syncQueueToServer = React.useCallback(
    (payload: Record<string, unknown>) => {
      const convId = typeof payload.conversationId === "string" ? payload.conversationId : "";
      if (!isDesktop || !QUEUE_UUID_RE.test(convId)) return;
      void fetch("/api/prompt-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => {});
    },
    [isDesktop]
  );

  // Restore persisted SQLite prompt queue on app boot / conversation load (always starts paused)
  React.useEffect(() => {
    if (!isDesktop || !activeConversationId || !QUEUE_UUID_RE.test(activeConversationId)) return;
    if (recoveredQueueConvsRef.current.has(activeConversationId)) return;
    recoveredQueueConvsRef.current.add(activeConversationId);

    const convId = activeConversationId;
    let cancelled = false;
    fetch(`/api/prompt-queue?conversationId=${encodeURIComponent(convId)}&recover=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; items?: PromptQueueItem[] } | null) => {
        if (cancelled || !data?.ok || !Array.isArray(data.items) || data.items.length === 0) {
          return;
        }
        const restored = restorePromptQueueOnStartup(data.items);
        setConvQueueState(convId, (cur) => (cur.items.length > 0 ? cur : restored));
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeConversationId, isDesktop, setConvQueueState]);
  const terminalMode: "local" | "cloud" = isDesktop ? "local" : "cloud";
  const [defaultLocalDir, setDefaultLocalDir] = React.useState("");
  const [localCwd, setLocalCwd] = React.useState("");
  const [wsMetaMap, setWsMetaMap] = React.useState<Record<string, WorkspaceLocalMeta>>({});

  React.useEffect(() => {
    setWsMetaMap(loadAllWorkspaceMeta());
  }, []);

  React.useEffect(() => {
    refreshAgentContextMeta(localCwd, activeWorkspaceId);
  }, [activeWorkspaceId, localCwd, refreshAgentContextMeta]);

  const sortedWorkspaces = React.useMemo<WorkspaceData[]>(() => {
    const merged = workspaces.map((ws) => {
      const meta = wsMetaMap[ws.id];
      return {
        ...ws,
        local_path: meta?.localPath ?? ws.local_path ?? null,
        pinned: Boolean(meta?.pinned ?? ws.pinned),
      };
    });
    return [...merged].sort((a, b) => {
      const pinA = a.pinned ? 1 : 0;
      const pinB = b.pinned ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
      if (a.pinned && b.pinned) {
        return (wsMetaMap[b.id]?.pinnedAt ?? 0) - (wsMetaMap[a.id]?.pinnedAt ?? 0);
      }
      return 0;
    });
  }, [workspaces, wsMetaMap]);

  const activeWorkspace =
    sortedWorkspaces.find((w) => w.id === activeWorkspaceId) ?? sortedWorkspaces[0];
  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? null;

  const loadWorkspaceFiles = React.useCallback(
    async (workspaceId: string, overrideLocalPath?: string | null) => {
      const targetCwd =
        overrideLocalPath !== undefined
          ? overrideLocalPath || defaultLocalDir
          : wsMetaMap[workspaceId]?.localPath || defaultLocalDir;

      if (isDesktop && targetCwd) {
        const res = await fetch(
          `/api/local/files?cwd=${encodeURIComponent(targetCwd)}&workspaceId=${encodeURIComponent(workspaceId)}`,
          { cache: "no-store" }
        );
        if (res.ok) {
          const data = await res.json();
          const list = (data.files ?? []) as WorkspaceFileData[];
          setFiles(list);
          setSelectedFilePath(list[0]?.path ?? null);
          return;
        }
      }

      const res = await fetch(`/api/workspaces/${workspaceId}/files`);
      if (!res.ok) return;
      const data = await res.json();
      const list = (data.files ?? []) as WorkspaceFileData[];
      setFiles(list);
      setSelectedFilePath(list[0]?.path ?? null);
    },
    [isDesktop, defaultLocalDir, wsMetaMap]
  );

  React.useEffect(() => {
    if (!isTauriDesktop()) return;
    setIsDesktop(true);
    invokeTauri<string>("get_default_local_dir")
      .then((dir) => {
        if (dir) {
          setDefaultLocalDir(dir);
          setLocalCwd((prev) => prev || dir);
        }
      })
      .catch(() => {});

    // Intercept ALL external http(s):// link clicks inside Tauri WebView2 and open them
    // directly in the user's system default browser (WebView2 blocks target="_blank" popups).
    const onDocumentLinkClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (!/^https?:\/\//i.test(rawHref)) return;
      try {
        const parsed = new URL(rawHref);
        const isSameOrigin = parsed.origin === window.location.origin;
        if (isSameOrigin && anchor.target !== "_blank") return;
      } catch {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      void openExternalUrl(rawHref);
    };

    document.addEventListener("click", onDocumentLinkClick, true);
    return () => {
      document.removeEventListener("click", onDocumentLinkClick, true);
    };
  }, []);

  // Quietly check GitHub releases for newer version (shows Restart to Update button ONLY when a new version exists)
  React.useEffect(() => {
    let active = true;
    const checkUpdates = async () => {
      try {
        const res = await fetch("/api/updates/apply", { cache: "no-store" });
        if (!res.ok || !active) return;
        const data = (await res.json()) as {
          hasUpdate?: boolean;
          latestVersion?: string | null;
          releaseUrl?: string | null;
          canAutoInstall?: boolean;
        };
        if (active && data.hasUpdate && data.latestVersion) {
          setAvailableUpdate({
            hasUpdate: true,
            latestVersion: data.latestVersion,
            releaseUrl: data.releaseUrl ?? null,
            canAutoInstall: Boolean(data.canAutoInstall),
          });
        } else if (active) {
          setAvailableUpdate(null);
        }
      } catch {
        // Silent background check
      }
    };
    const bootTimer = window.setTimeout(() => void checkUpdates(), 3500);
    const poll = window.setInterval(() => {
      if (!document.hidden) void checkUpdates();
    }, 30 * 60_000);
    return () => {
      active = false;
      window.clearTimeout(bootTimer);
      window.clearInterval(poll);
    };
  }, []);

  const handleRestartToUpdate = React.useCallback(async () => {
    if (applyingUpdate || !availableUpdate?.hasUpdate) return;
    if (!availableUpdate.canAutoInstall) {
      if (availableUpdate.releaseUrl) {
        void openExternalUrl(availableUpdate.releaseUrl);
      }
      return;
    }
    setApplyingUpdate(true);
    const toastId = toast.loading(
      `Downloading Bitter AI v${availableUpdate.latestVersion}...`
    );
    try {
      const desktopMode = isTauriDesktop();
      const res = await fetch("/api/updates/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ launchMode: desktopMode ? "tauri_ipc" : "server" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        releaseUrl?: string | null;
        updaterScriptPath?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Update failed", { id: toastId });
        if (data.releaseUrl || availableUpdate.releaseUrl) {
          void openExternalUrl(data.releaseUrl || availableUpdate.releaseUrl!);
        }
        setApplyingUpdate(false);
        return;
      }
      toast.success(
        `Installing v${availableUpdate.latestVersion} · Restarting Bitter AI...`,
        { id: toastId }
      );
      if (desktopMode && data.updaterScriptPath) {
        try {
          await invokeTauri("launch_updater_and_exit", {
            scriptPath: data.updaterScriptPath,
          });
          return;
        } catch {
          // Fallback if an older native Tauri host binary does not yet expose launch_updater_and_exit:
          // ask the server to launch the breakaway updater synchronously, then close cleanly.
          const fallbackRes = await fetch("/api/updates/apply", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ launchMode: "server" }),
          });
          if (fallbackRes.ok) {
            void invokeTauri("window_close").catch(() => {});
            return;
          }
          toast.error("Failed to launch updater", { id: toastId });
          setApplyingUpdate(false);
          return;
        }
      }
      if (desktopMode) {
        void invokeTauri("window_close").catch(() => {});
      }
    } catch {
      toast.error("Failed to trigger update", { id: toastId });
      setApplyingUpdate(false);
    }
  }, [applyingUpdate, availableUpdate]);

  const filesRef = React.useRef(files);
  filesRef.current = files;

  const handleOpenFileLink = React.useCallback(
    async (rawHref: string) => {
      if (!rawHref) return;
      // Decode file:///C:/Users/.../JsonUtil.java#L12-L40 -> C:\Users\...\JsonUtil.java
      const withoutHash = rawHref.split("#")[0] || rawHref;
      let decoded = withoutHash.replace(/^file:\/\//i, "");
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep raw if malformed URI percent-encoding
      }
      if (/^\/[A-Za-z]:\//.test(decoded)) {
        decoded = decoded.slice(1);
      }
      const normFwd = decoded.replace(/\\/g, "/");
      const normWin = decoded.replace(/\//g, "\\");

      // 1. Check already-loaded workspace files first (exact path match before longest suffix match)
      const currentFiles = filesRef.current;
      const targetLow = normFwd.toLowerCase();
      let matched = currentFiles.find((f) => {
        const p = f.path.replace(/\\/g, "/").toLowerCase();
        const sp = (f.storage_path || "").replace(/\\/g, "/").toLowerCase();
        return p === targetLow || sp === targetLow;
      });
      if (!matched) {
        let bestLen = -1;
        for (const f of currentFiles) {
          const p = f.path.replace(/\\/g, "/").toLowerCase();
          if (p.length > bestLen && targetLow.endsWith(`/${p}`)) {
            matched = f;
            bestLen = p.length;
          }
        }
      }
      if (matched && matched.content.length > 0) {
        setSelectedFilePath(matched.path);
        setShowEditor(true);
        setRightTab("files");
        return;
      }

      // 2. Load on demand via /api/local/files?file=... in desktop mode
      if (isDesktop) {
        try {
          const qs = new URLSearchParams({
            file: normWin,
            cwd: localCwd || defaultLocalDir || "",
            workspaceId: activeWorkspaceId || "local",
          });
          const res = await fetch(`/api/local/files?${qs.toString()}`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as {
              kind?: "file" | "directory" | "binary_or_large";
              file?: WorkspaceFileData;
              path?: string;
            };
            if (data.kind === "file" && data.file) {
              const loadedFile = data.file;
              setFiles((prev) => {
                const exists = prev.some((f) => f.path === loadedFile.path);
                return exists
                  ? prev.map((f) => (f.path === loadedFile.path ? loadedFile : f))
                  : [loadedFile, ...prev];
              });
              setSelectedFilePath(loadedFile.path);
              setShowEditor(true);
              setRightTab("files");
              return;
            }
            if ((data.kind === "directory" || data.kind === "binary_or_large") && isTauriDesktop()) {
              await invokeTauri("open_in_explorer", { path: data.path || normWin });
              return;
            }
          }
          // Fallback: reveal in OS File Explorer if file exists on disk
          if (isTauriDesktop()) {
            await invokeTauri("open_in_explorer", { path: normWin });
            return;
          }
        } catch {
          // Fall through to error toast
        }
      }
      if (matched) {
        setSelectedFilePath(matched.path);
        setShowEditor(true);
        setRightTab("files");
        return;
      }
      toast.error(`Could not open file: ${decoded.split(/[\\/]/).pop() || decoded}`);
    },
    [isDesktop, localCwd, defaultLocalDir, activeWorkspaceId]
  );

  // Sync localCwd & Right Panel File Explorer whenever active workspace or its linked folder changes
  React.useEffect(() => {
    if (!isDesktop || !activeWorkspace) return;
    const targetDir = activeWorkspace.local_path || defaultLocalDir;
    if (!targetDir) return;
    setLocalCwd(targetDir);
    loadWorkspaceFiles(activeWorkspace.id, targetDir).catch(() => {});
  }, [isDesktop, activeWorkspace?.id, activeWorkspace?.local_path, defaultLocalDir]); // eslint-disable-line react-hooks/exhaustive-deps

  // Restore saved Appearance theme, Interface Grid & App Font ONCE on boot.
  // Must NOT re-run whenever next-themes recreates `setTheme` on theme change!
  const appearanceHydratedRef = React.useRef(false);
  React.useEffect(() => {
    if (appearanceHydratedRef.current) return;
    appearanceHydratedRef.current = true;
    const saved = loadAppearanceSettings();
    applyAppearanceToDocument(saved, setTheme);
  }, [setTheme]);

  // Live customizable Keybinds synced with Settings > Keybinds
  const keybindsRef = React.useRef<KeybindMap>(loadKeybinds());
  React.useEffect(() => {
    keybindsRef.current = loadKeybinds();
    const onChanged = (ev: Event) => {
      const custom = ev as CustomEvent<KeybindMap>;
      keybindsRef.current = custom.detail ?? loadKeybinds();
    };
    window.addEventListener(KEYBINDS_EVENT, onChanged);
    return () => window.removeEventListener(KEYBINDS_EVENT, onChanged);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const kb = keybindsRef.current;
      const target = e.target as HTMLElement | null;
      const isEditable =
        Boolean(target) &&
        (target!.tagName === "INPUT" ||
          target!.tagName === "TEXTAREA" ||
          target!.isContentEditable);

      if (matchesKeybindEvent(e, kb.commandPalette)) {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (matchesKeybindEvent(e, kb.openSettings)) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (matchesKeybindEvent(e, kb.toggleSidebar)) {
        e.preventDefault();
        setShowSidebar((v) => !v);
      } else if (matchesKeybindEvent(e, kb.toggleEditor)) {
        e.preventDefault();
        setShowEditor((v) => !v);
      } else if (matchesKeybindEvent(e, kb.openInbox)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("inbox");
      } else if (matchesKeybindEvent(e, kb.openAgents)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("agents");
      } else if (matchesKeybindEvent(e, kb.openAutomations)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("automations");
      } else if (matchesKeybindEvent(e, kb.openExtensions)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("explore");
      } else if (matchesKeybindEvent(e, kb.newChat)) {
        e.preventDefault();
        setSettingsOpen(false);
        void handleNewChatRef.current();
      } else if (matchesKeybindEvent(e, kb.focusInput)) {
        e.preventDefault();
        setSettingsOpen(false);
        const composer = document.querySelector<HTMLTextAreaElement>(
          'textarea[placeholder*="instruction"], textarea[placeholder*="Ask"]'
        );
        composer?.focus();
      } else if (matchesKeybindEvent(e, kb.toggleTheme)) {
        e.preventDefault();
        toggleLightDarkAppearance(setTheme);
      } else if (matchesKeybindEvent(e, kb.stopGeneration) && !isEditable) {
        if (settingsOpen) {
          e.preventDefault();
          setSettingsOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setTheme, settingsOpen]);

  const handleSelectWorkspace = async (workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
    const linked = wsMetaMap[workspaceId]?.localPath || defaultLocalDir;
    if (isDesktop && linked) {
      setLocalCwd(linked);
    }
    await loadWorkspaceFiles(workspaceId, linked);
  };

  const handleSelectConversation = async (conversationId: string) => {
    cancelAutoRetryCountdown();
    setExecutionMode("auto");
    activeConversationIdRef.current = conversationId;
    activeDraftKeyRef.current = null;
    setActiveDraftKey(null);
    setActiveConversationId(conversationId);
    setMessages([]);
    setActiveModelUsed(null);
    setFallbackFrom(null);
    setViewMode("chat");
    setShowEditor(true);
    setRightTab("overview");
    setActiveUiReference(null);
    setChatError(null);
    setLatestStreamedMsgId(null);

    const res = await fetch(`/api/conversations/${conversationId}`);
    if (activeConversationIdRef.current !== conversationId) return;
    if (!res.ok) {
      toast.error("Failed to load conversation");
      return;
    }
    const data = await res.json();
    if (activeConversationIdRef.current !== conversationId) return;
    const conv = data.conversation as ConversationData;
    const loadedMessages = (data.messages ?? []) as MessageData[];
    setMessages(loadedMessages);
    const rawPreset = conv.model_preset || profile.default_model || "balanced";
    setSelectedModel(rawPreset === "fast" ? "balanced" : rawPreset);
    if (conv.workspace_id !== activeWorkspaceId) {
      setActiveWorkspaceId(conv.workspace_id);
      const nextDir = wsMetaMap[conv.workspace_id]?.localPath || defaultLocalDir;
      if (isDesktop && nextDir) {
        setLocalCwd(nextDir);
      }
      await loadWorkspaceFiles(conv.workspace_id, nextDir);
    }
  };

  const handleNewChat = async (workspaceId?: string) => {
    const now = Date.now();
    if (now - newChatDebounceRef.current < 260) return;
    newChatDebounceRef.current = now;

    cancelAutoRetryCountdown();
    setExecutionMode("auto");
    const wsId = workspaceId || activeWorkspaceId;
    activeConversationIdRef.current = null;
    activeDraftKeyRef.current = null;
    setActiveDraftKey(null);
    setActiveWorkspaceId(wsId);
    const nextWsDir = wsMetaMap[wsId]?.localPath || defaultLocalDir;
    if (isDesktop && nextWsDir) {
      setLocalCwd(nextWsDir);
    }
    setActiveConversationId(null);
    setMessages([]);
    setChatError(null);
    setLatestStreamedMsgId(null);
    setActiveModelUsed(null);
    setFallbackFrom(null);
    setViewMode("chat");
  };
  const handleNewChatRef = React.useRef(handleNewChat);
  handleNewChatRef.current = handleNewChat;

  const handleRenameConversation = async (id: string, title: string) => {
    const cleaned = title.trim();
    if (!cleaned) return;
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: cleaned } : c))
    );
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: cleaned }),
    });
    if (!res.ok) {
      toast.error("Failed to rename conversation");
    }
  };

  const handleDeleteConversation = async (id: string) => {
    // Abort any live stream and drop queued messages for the deleted conversation
    userStoppedByConvRef.current.set(id, true);
    immediateNextByConvRef.current.delete(id);
    const activeCtrl = abortByConvRef.current.get(id);
    if (activeCtrl) {
      activeCtrl.abort();
      abortByConvRef.current.delete(id);
    }
    setStreamsByConv((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setQueueByConv((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      queueByConvRef.current = next;
      return next;
    });
    syncQueueToServer({ action: "clear", conversationId: id });
    lastPromptByConvRef.current.delete(id);

    const res = await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Failed to delete conversation");
      return;
    }
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationIdRef.current === id) {
      activeConversationIdRef.current = null;
      setActiveConversationId(null);
      setMessages([]);
      setViewMode("inbox");
    }
  };

  const handleCreateWorkspace = async (name: string, localPath?: string | null) => {
    const res = await fetch("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      toast.error("Failed to create workspace");
      return;
    }
    const data = await res.json();
    const created = data.workspace as WorkspaceData;
    setWorkspaces((prev) => [...prev, created]);

    const cleanPath = localPath?.trim() || null;
    if (cleanPath) {
      setWsMetaMap(updateWorkspaceMeta(created.id, { localPath: cleanPath }));
    }

    setActiveWorkspaceId(created.id);
    const targetDir = cleanPath || defaultLocalDir;
    if (isDesktop && targetDir) {
      setLocalCwd(targetDir);
    }
    await loadWorkspaceFiles(created.id, targetDir);
    toast.success(`Workspace "${created.name}" created`);
  };

  const handleUpdateWorkspace = async (
    workspaceId: string,
    patch: { name?: string; local_path?: string | null; pinned?: boolean }
  ) => {
    if (patch.name !== undefined) {
      const cleaned = patch.name.trim();
      if (cleaned) {
        const res = await fetch(`/api/workspaces/${workspaceId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: cleaned }),
        });
        if (!res.ok) {
          toast.error("Failed to update workspace");
          return;
        }
        setWorkspaces((prev) =>
          prev.map((w) => (w.id === workspaceId ? { ...w, name: cleaned } : w))
        );
      }
    }

    const metaPatch: Partial<WorkspaceLocalMeta> = {};
    if (patch.local_path !== undefined) metaPatch.localPath = patch.local_path;
    if (patch.pinned !== undefined) metaPatch.pinned = patch.pinned;
    if (Object.keys(metaPatch).length > 0) {
      setWsMetaMap(updateWorkspaceMeta(workspaceId, metaPatch));
    }

    if (workspaceId === activeWorkspaceId && patch.local_path !== undefined) {
      const nextDir = patch.local_path || defaultLocalDir;
      if (isDesktop && nextDir) {
        setLocalCwd(nextDir);
        await loadWorkspaceFiles(workspaceId, nextDir);
      }
    }

    toast.success("Workspace updated");
  };

  const handleTogglePinWorkspace = (workspaceId: string) => {
    const current = sortedWorkspaces.find((w) => w.id === workspaceId);
    const nextPinned = !current?.pinned;
    setWsMetaMap(updateWorkspaceMeta(workspaceId, { pinned: nextPinned }));
    toast.success(nextPinned ? "Workspace pinned" : "Workspace unpinned");
  };

  const handleSelectWorkspaceFolder = async (workspaceId: string) => {
    const current = sortedWorkspaces.find((w) => w.id === workspaceId);
    const picked = await pickLocalFolder(
      current?.local_path || defaultLocalDir || undefined
    );
    if (!picked) return;
    setWsMetaMap(updateWorkspaceMeta(workspaceId, { localPath: picked }));
    if (workspaceId === activeWorkspaceId && isDesktop) {
      setLocalCwd(picked);
      await loadWorkspaceFiles(workspaceId, picked);
    }
    toast.success(`Folder linked: ${picked.split(/[\\/]/).filter(Boolean).pop() || picked}`);
  };

  const handleDeleteWorkspace = async (workspaceId: string) => {
    const res = await fetch(`/api/workspaces/${workspaceId}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Failed to delete workspace");
      return;
    }

    setWsMetaMap(removeWorkspaceMeta(workspaceId));
    const remaining = workspaces.filter((w) => w.id !== workspaceId);
    setWorkspaces(remaining);
    setConversations((prev) => prev.filter((c) => c.workspace_id !== workspaceId));

    if (activeWorkspaceId === workspaceId) {
      const nextWs = remaining[0];
      setActiveWorkspaceId(nextWs?.id ?? "");
      setActiveConversationId(null);
      setMessages([]);
      setViewMode("inbox");
      if (nextWs) {
        const nextDir = wsMetaMap[nextWs.id]?.localPath || defaultLocalDir;
        if (isDesktop && nextDir) setLocalCwd(nextDir);
        await loadWorkspaceFiles(nextWs.id, nextDir);
      } else {
        setFiles([]);
        setSelectedFilePath(null);
      }
    }

    toast.success("Workspace deleted");
  };

  const handleSelectModel = async (next: string) => {
    const normalized = next === "fast" ? "balanced" : next;
    setSelectedModel(normalized);
    if (activeConversationId) {
      await fetch(`/api/conversations/${activeConversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_preset: normalized }),
      }).catch(() => {});
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversationId ? { ...c, model_preset: normalized } : c
        )
      );
    }
  };

  const handleSendMessage = async (
    text: string,
    attachments: ChatAttachment[] = [],
    options?: {
      executionModeOverride?: AgentExecutionMode;
      skipAutoPlan?: boolean;
      modelPresetOverride?: string;
      isAutoRecovery?: boolean;
      conversationIdOverride?: string | null;
      workspaceIdOverride?: string;
      fromQueue?: boolean;
      queueItemId?: string;
    }
  ): Promise<boolean> => {
    const rawTrimmed = text.trim();
    const slashPlan = parseManualPlanSlash(rawTrimmed);
    const cleanText = slashPlan.isSlashPlan ? slashPlan.prompt : rawTrimmed;
    if (!cleanText && attachments.length === 0) return false;

    cancelAutoRetryCountdown();
    if (!options?.isAutoRecovery) {
      rateLimitAutoRetriedRef.current = false;
    }

    const currentConvId =
      options?.conversationIdOverride !== undefined
        ? options.conversationIdOverride
        : activeConversationIdRef.current;
    const targetWorkspaceId = options?.workspaceIdOverride ?? activeWorkspaceId;

    // Only enqueue if THIS specific conversation already has an active stream;
    // other conversations continue running freely in parallel.
    const existingControllerKey =
      currentConvId ?? (activeDraftKeyRef.current && abortByConvRef.current.has(activeDraftKeyRef.current) ? activeDraftKeyRef.current : null);
    if (existingControllerKey && abortByConvRef.current.has(existingControllerKey)) {
      const curState = queueByConvRef.current[existingControllerKey] ?? EMPTY_PROMPT_QUEUE;
      const nextId = `pq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = enqueuePromptItem(curState, {
        id: nextId,
        conversationId: existingControllerKey,
        prompt: cleanText,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      if (!res.ok) {
        toast.warning(res.error);
        return false;
      }
      setConvQueueState(existingControllerKey, () => res.state);
      syncQueueToServer({
        action: "enqueue",
        conversationId: existingControllerKey,
        id: res.item.id,
        prompt: res.item.prompt,
      });
      return true;
    }

    const runId = ++nextRunIdRef.current;
    let streamKey = currentConvId ?? `__draft__:${runId}`;
    userStoppedByConvRef.current.set(streamKey, false);

    if (!currentConvId) {
      activeDraftKeyRef.current = streamKey;
      setActiveDraftKey(streamKey);
    }

    const isViewingThisStream = () => {
      if (resolvedConvId) return activeConversationIdRef.current === resolvedConvId;
      return activeConversationIdRef.current === null && activeDraftKeyRef.current === streamKey;
    };

    lastPromptByConvRef.current.set(streamKey, { text: cleanText, attachments });
    setChatError(null);
    setFallbackFrom(null);
    setActiveQuestion(null);
    setStreamsByConv((prev) => ({
      ...prev,
      [streamKey]: {
        runId,
        text: "",
        status: null,
        tools: [],
        steps: [],
        plan: [],
        subagents: [],
      },
    }));

    const fgSessionKey = `fg_${runId}`;
    const fgWorkspaceName =
      sortedWorkspaces.find((w) => w.id === targetWorkspaceId)?.name || "Workspace";
    const fgTitle = (cleanText || attachments[0]?.name || "Active session").slice(0, 60);
    setBgSessions((prev) => [
      {
        key: fgSessionKey,
        conversationId: currentConvId,
        workspaceId: targetWorkspaceId,
        workspaceName: fgWorkspaceName,
        title: fgTitle,
        prompt: cleanText,
        status: "running",
        startedAt: Date.now(),
        updatedAt: Date.now(),
        modelUsed: selectedModel,
        latestStep: "Thinking...",
        preview: "",
      },
      ...prev.slice(0, 19),
    ]);

    const effectiveExecMode: AgentExecutionMode =
      options?.executionModeOverride ??
      (slashPlan.isSlashPlan ? "plan" : executionMode);
    const skipAutoPlanForTurn = Boolean(options?.skipAutoPlan);
    if (slashPlan.isSlashPlan && executionMode === "plan") {
      setExecutionMode("auto");
    }

    const tempUserMsg: MessageData = {
      id: `local_${Date.now()}_${runId}`,
      conversation_id: currentConvId ?? "",
      role: "user",
      content: cleanText,
      tool_calls: null,
      model_used: null,
      created_at: new Date().toISOString(),
      attachments: attachments.length > 0 ? attachments : undefined,
    };
    if (!options?.isAutoRecovery && activeConversationIdRef.current === currentConvId) {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "user" && last.content === cleanText) {
          return prev;
        }
        return [...prev, tempUserMsg];
      });
    }

    const controller = new AbortController();
    abortByConvRef.current.set(streamKey, controller);
    bgControllersRef.current.set(fgSessionKey, controller);
    let streamErrored = false;
    let streamErrorDetail: string | null = null;
    let doneReceived = false;
    let serverTurnOutcome: TurnCompletionOutcome | null = null;
    let streamTextAccum = "";
    let resolvedConvId = currentConvId;
    let pendingDeltaChunk = "";
    let deltaFlushTimer: number | null = null;

    const flushPendingDelta = () => {
      if (deltaFlushTimer !== null) {
        window.clearTimeout(deltaFlushTimer);
        deltaFlushTimer = null;
      }
      if (!pendingDeltaChunk) return;
      const batch = pendingDeltaChunk;
      pendingDeltaChunk = "";
      updateConvStream(streamKey, (cur) => ({
        ...cur,
        status: batch ? null : cur.status,
        text: cur.text + batch,
      }));
    };

    const clientRequestId = `${targetWorkspaceId}_${runId}_${Date.now()}`;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          conversationId: currentConvId ?? undefined,
          workspaceId: targetWorkspaceId,
          clientRequestId,
          message: cleanText,
          attachments:
            attachments.length > 0
              ? attachments.map((a) => ({
                  name: a.name,
                  mimeType: a.mimeType,
                  size: a.size,
                  kind: a.kind,
                  dataUrl: a.dataUrl,
                  textContent: a.textContent,
                }))
              : undefined,
          modelPreset: options?.modelPresetOverride ?? selectedModel,
          executionMode: effectiveExecMode,
          skipAutoPlan: skipAutoPlanForTurn,
          fromQueue: Boolean(options?.fromQueue),
          queueItemId: options?.queueItemId,
          effort: effortLevel,
          localContext:
            isDesktop && terminalMode === "local"
              ? {
                  enabled: true,
                  cwd: wsMetaMap[targetWorkspaceId]?.localPath || localCwd || defaultLocalDir,
                }
              : undefined,
        }),
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let hadDesktopControlTool = false;

      const processFrame = (frame: string) => {
        const parsedFrame = parseSseFrame(frame);
        if (!parsedFrame) return;
        const { eventName, payload } = parsedFrame;

        if (eventName === "meta") {
          const metaConvId = typeof payload.conversationId === "string" ? payload.conversationId : null;
          if (metaConvId && !resolvedConvId) {
            const oldKey = streamKey;
            resolvedConvId = metaConvId;
            streamKey = metaConvId;

            abortByConvRef.current.delete(oldKey);
            abortByConvRef.current.set(metaConvId, controller);

            const prevStop = userStoppedByConvRef.current.get(oldKey);
            userStoppedByConvRef.current.delete(oldKey);
            if (prevStop !== undefined) {
              userStoppedByConvRef.current.set(metaConvId, prevStop);
            }

            const prevImmediate = immediateNextByConvRef.current.get(oldKey);
            immediateNextByConvRef.current.delete(oldKey);
            if (prevImmediate) {
              immediateNextByConvRef.current.set(metaConvId, prevImmediate);
            }

            setStreamsByConv((prev) => {
              const oldEntry = prev[oldKey];
              if (!oldEntry) return prev;
              const next = { ...prev };
              delete next[oldKey];
              next[metaConvId] = oldEntry;
              return next;
            });

            const oldQueueState = queueByConvRef.current[oldKey];
            if (oldQueueState && oldQueueState.items.length > 0) {
              const migratedItems = oldQueueState.items.map((item, idx) => ({
                ...item,
                conversationId: metaConvId,
                position: idx,
              }));
              setQueueByConv((prev) => {
                const next = { ...prev };
                delete next[oldKey];
                const existingTarget = next[metaConvId] ?? EMPTY_PROMPT_QUEUE;
                const combined = [...migratedItems, ...existingTarget.items].map((it, idx) => ({
                  ...it,
                  conversationId: metaConvId,
                  position: idx,
                }));
                next[metaConvId] = {
                  mode:
                    oldQueueState.mode === "paused" || existingTarget.mode === "paused"
                      ? "paused"
                      : combined.length > 0
                        ? "active"
                        : "idle",
                  pauseReason: oldQueueState.pauseReason ?? existingTarget.pauseReason,
                  pauseDetail: oldQueueState.pauseDetail ?? existingTarget.pauseDetail,
                  items: combined,
                };
                queueByConvRef.current = next;
                return next;
              });
              for (const item of migratedItems) {
                if (item.prompt) {
                  syncQueueToServer({
                    action: "enqueue",
                    conversationId: metaConvId,
                    id: item.id,
                    prompt: item.prompt,
                  });
                }
              }
            }

            if (activeConversationIdRef.current === null && activeDraftKeyRef.current === oldKey) {
              activeConversationIdRef.current = metaConvId;
              activeDraftKeyRef.current = null;
              setActiveDraftKey(null);
              setActiveConversationId(metaConvId);
            }

            const newConv: ConversationData = {
              id: metaConvId,
              workspace_id: targetWorkspaceId,
              title:
                (cleanText || attachments[0]?.name || "New conversation").slice(0, 48),
              model_preset: options?.modelPresetOverride ?? selectedModel,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              last_message_preview: null,
            };
            setConversations((prev) =>
              prev.some((c) => c.id === newConv.id) ? prev : [newConv, ...prev]
            );
            setBgSessions((prev) =>
              prev.map((s) =>
                s.key === fgSessionKey
                  ? { ...s, conversationId: metaConvId, updatedAt: Date.now() }
                  : s
              )
            );
          }
          if (typeof payload.model === "string" && payload.model) {
            const mName = payload.model;
            if (isViewingThisStream()) {
              setActiveModelUsed(mName);
            }
            setBgSessions((prev) =>
              prev.map((s) =>
                s.key === fgSessionKey
                  ? { ...s, modelUsed: mName, updatedAt: Date.now() }
                  : s
              )
            );
          }
          if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
            if (isViewingThisStream()) {
              setFallbackFrom(payload.fallbackFrom);
            }
          }
        } else if (eventName === "tool_call") {
          const stepName = String(payload.name ?? "tool");
          if (
            stepName === "control_app" ||
            stepName === "capture_screenshot" ||
            stepName === "compare_screenshots" ||
            stepName === "inspect_app_ui"
          ) {
            hadDesktopControlTool = true;
          }
          const stepLabel =
            stepName === "spawn_subagents"
              ? "Running parallel sub-agents"
              : stepName === "message_subagent"
                ? "Messaging sub-agent"
                : stepName === "solve_with_tournament"
                  ? "Running cross-family tournament"
                  : stepName === "adversarial_critic"
                    ? "Running adversarial diff critic"
                    : stepName === "lsp_query"
                      ? "Querying persistent LSP"
                      : stepName === "semantic_code_search"
                        ? "Semantic + AST code search"
                        : stepName === "repo_map"
                          ? "Mapping repo architecture"
                          : stepName === "find_callers"
                            ? "Finding symbol callers"
                            : stepName === "read_symbol"
                              ? "Reading symbol source"
                              : stepName === "search_code"
                                ? "Searching codebase"
                : stepName === "find_symbol"
                  ? "Finding symbol references"
                  : stepName === "get_dependency_graph"
                    ? "Analyzing dependency graph"
                    : stepName === "git_inspect"
                      ? "Inspecting Git repository"
                      : stepName === "git_action"
                        ? "Running Git action"
                        : stepName === "edit_file"
                          ? "Editing file"
                          : stepName === "run_verification"
                            ? "Running verification checks"
                            : stepName === "list_checkpoints"
                              ? "Listing checkpoints"
                              : stepName === "rollback_checkpoint"
                                ? "Rolling back checkpoint"
                                : stepName === "web_search"
                                  ? "Searching the web"
                                  : stepName === "scrape_url"
                                    ? "Scraping webpage"
                                    : stepName === "inspect_image"
                                      ? "Analyzing image"
                                      : stepName === "read_skill"
                                        ? "Reading skill"
                                        : stepName === "save_memory"
                                          ? "Saving to memory"
                                          : stepName === "mcp_tool"
                                            ? "Calling MCP tool"
                                            : stepName === "capture_screenshot"
                                              ? "Capturing desktop screen"
                                              : stepName === "compare_screenshots"
                                                ? "Comparing visual diff"
                                                : stepName === "inspect_app_ui"
                                                  ? "Inspecting desktop app UI"
                                                  : stepName === "control_app"
                                                    ? "Controlling desktop app"
                                                    : stepName === "ask_user"
                                                      ? "Asking for your input"
                                                      : stepName === "get_screen_activity"
                                                        ? "Checking active windows"
                                                        : stepName === "list_files"
                                                          ? "Listing directory"
                                                          : stepName === "read_file"
                                                            ? "Reading file"
                                                            : stepName === "write_file"
                                                              ? "Writing file"
                                                              : stepName === "run_command"
                                                                ? "Running command"
                                                                : stepName;
          const detail = payload.path
            ? `${payload.path}${typeof payload.count === "number" ? ` (${payload.count})` : ""}`
            : typeof payload.count === "number"
              ? `${payload.count} files`
              : undefined;

          updateConvStream(streamKey, (cur) => ({
            ...cur,
            steps: [
              ...cur.steps,
              {
                id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                name: stepName,
                label: stepLabel,
                detail,
              },
            ],
          }));
          setBgSessions((prev) =>
            prev.map((s) =>
              s.key === fgSessionKey
                ? {
                    ...s,
                    latestStep: detail ? `${stepLabel} · ${detail}` : stepLabel,
                    updatedAt: Date.now(),
                  }
                : s
            )
          );
        } else if (eventName === "context_stats") {
          if (isViewingThisStream() && typeof payload.usagePct === "number") {
            setLiveContextStats({
              usedChars: Number(payload.usedChars ?? 0),
              maxChars: Number(payload.maxChars ?? 64_000),
              estTokens: Number(payload.estTokens ?? 0),
              maxTokens: Number(payload.maxTokens ?? 16_000),
              usagePct: Number(payload.usagePct ?? 0),
              level:
                payload.level === "critical" || payload.level === "warm"
                  ? payload.level
                  : "ok",
            });
          }
        } else if (eventName === "context_compacted") {
          if (isViewingThisStream()) {
            const tier = payload.tier === "micro" ? "Micro-Compact" : "Semantic Compact";
            const pct = typeof payload.savedPct === "number" ? `-${payload.savedPct}%` : "";
            setLiveIntelligenceEvents((prev) => [
              ...prev.slice(-11),
              {
                id: `intel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                kind: "compaction",
                label: `${tier} ${pct}`.trim(),
                detail:
                  typeof payload.deadEndsCount === "number" && payload.deadEndsCount > 0
                    ? `${payload.deadEndsCount} dead-end(s) preserved`
                    : undefined,
                ts: Date.now(),
              },
            ]);
          }
        } else if (eventName === "intelligence_event") {
          if (isViewingThisStream() && typeof payload.label === "string") {
            const k = payload.kind;
            const kind: LiveIntelligenceEvent["kind"] =
              k === "fast_scout" ||
              k === "critic" ||
              k === "compaction" ||
              k === "tournament" ||
              k === "lsp" ||
              k === "memory"
                ? k
                : "lsp";
            setLiveIntelligenceEvents((prev) => [
              ...prev.slice(-11),
              {
                id: `intel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                kind,
                label: String(payload.label),
                detail: typeof payload.detail === "string" ? payload.detail : undefined,
                ts: Date.now(),
              },
            ]);
          }
        } else if (eventName === "subagent_update") {
          const grpId = String(payload.id ?? "subgrp");
          if (Array.isArray(payload.agents)) {
            const dismissed = payload.dismissed === true || payload.agents.length === 0;
            updateConvStream(streamKey, (cur) => {
              if (dismissed) {
                return {
                  ...cur,
                  subagents: cur.subagents.filter((g) => g.id !== grpId),
                };
              }
              const idx = cur.subagents.findIndex((g) => g.id === grpId);
              const nextGrp: SubagentGroupItem = {
                id: grpId,
                kind: "subagent_group",
                agents: payload.agents as SubagentGroupItem["agents"],
                ...(payload.autoSpawned === true ? { autoSpawned: true } : {}),
              };
              const nextSubagents =
                idx >= 0
                  ? cur.subagents.map((g, i) => (i === idx ? nextGrp : g))
                  : [...cur.subagents, nextGrp];
              return { ...cur, subagents: nextSubagents };
            });
          }
        } else if (eventName === "plan") {
          if (Array.isArray(payload.steps)) {
            const nextSteps = payload.steps as PlanStep[];
            updateConvStream(streamKey, (cur) => ({ ...cur, plan: nextSteps }));
          }
        } else if (eventName === "status") {
          const statusMsg =
            typeof payload.message === "string" && payload.message
              ? payload.message
              : null;
          if (statusMsg) {
            updateConvStream(streamKey, (cur) => ({ ...cur, status: statusMsg }));
            setBgSessions((prev) =>
              prev.map((s) =>
                s.key === fgSessionKey
                  ? { ...s, latestStep: statusMsg, updatedAt: Date.now() }
                  : s
              )
            );
          }
        } else if (eventName === "replace_text") {
          flushPendingDelta();
          const nextText = typeof payload.text === "string" ? payload.text : "";
          streamTextAccum = nextText;
          updateConvStream(streamKey, (cur) => ({ ...cur, text: nextText }));
          setBgSessions((prev) =>
            prev.map((s) =>
              s.key === fgSessionKey
                ? { ...s, preview: summarizePreview(nextText), updatedAt: Date.now() }
                : s
            )
          );
        } else if (eventName === "delta") {
          const chunkTxt = typeof payload.text === "string" ? payload.text : "";
          streamTextAccum += chunkTxt;
          pendingDeltaChunk += chunkTxt;
          if (deltaFlushTimer === null) {
            deltaFlushTimer = window.setTimeout(flushPendingDelta, 32);
          }
          if (streamTextAccum.length % 128 < chunkTxt.length) {
            const snapPreview = summarizePreview(streamTextAccum);
            setBgSessions((prev) =>
              prev.map((s) =>
                s.key === fgSessionKey
                  ? { ...s, preview: snapPreview, updatedAt: Date.now() }
                  : s
              )
            );
          }
        } else if (eventName === "image_preview") {
          const imgItem = payload as unknown as ImagePreviewItem;
          if (imgItem && typeof imgItem.dataUrl === "string") {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools, imgItem],
            }));
          }
        } else if (eventName === "visual_diff") {
          const diffItem = payload as unknown as import("@/lib/types").VisualDiffItem;
          if (diffItem && typeof diffItem.beforeDataUrl === "string" && typeof diffItem.afterDataUrl === "string") {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools, diffItem],
            }));
          }
        } else if (eventName === "live_update") {
          const liveItem = payload as unknown as import("@/lib/types").LiveUpdateItem;
          if (liveItem && typeof liveItem.text === "string" && liveItem.text.trim()) {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: cur.tools.some((t) => t.id === liveItem.id)
                ? cur.tools
                : [...cur.tools, liveItem],
            }));
          }
        } else if (eventName === "ui_references") {
          const uiItem = payload as unknown as import("@/lib/types").UiReferenceShowcaseItem;
          if (uiItem && Array.isArray(uiItem.options) && uiItem.options.length > 0) {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools, uiItem],
            }));
          }
        } else if (eventName === "skills_used") {
          const skillsItem = payload as unknown as import("@/lib/types").SkillsUsedItem;
          if (skillsItem && Array.isArray(skillsItem.skills)) {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools.filter((t) => t.kind !== "skills_used"), skillsItem],
            }));
          }
        } else if (eventName === "ask_user") {
          const qItem = payload as unknown as import("@/lib/types").UserQuestionItem;
          if (qItem && Array.isArray(qItem.questions) && qItem.questions.length > 0) {
            if (isViewingThisStream()) {
              setActiveQuestion(qItem);
            }
            if (hadDesktopControlTool && isTauriDesktop()) {
              void invokeTauri("focus_main_window").catch(() => {});
            }
          }
        } else if (eventName === "clear_ask_user") {
          if (isViewingThisStream()) {
            setActiveQuestion(null);
          }
        } else if (eventName === "research_sources") {
          const rItem = payload as unknown as import("@/lib/types").ResearchSourcesItem;
          if (rItem && Array.isArray(rItem.sources)) {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools, rItem],
            }));
          }
        } else if (eventName === "plan_approval") {
          const pItem = payload as unknown as import("@/lib/types").PlanApprovalItem;
          if (pItem && pItem.kind === "plan_approval") {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools.filter((t) => t.kind !== "plan_approval"), pItem],
            }));
          }
        } else if (eventName === "follow_up_chips") {
          const cItem = payload as unknown as import("@/lib/types").FollowUpSuggestionsItem;
          if (cItem && Array.isArray(cItem.chips)) {
            updateConvStream(streamKey, (cur) => ({
              ...cur,
              tools: [...cur.tools.filter((t) => t.kind !== "follow_up_chips"), cItem],
            }));
          }
        } else if (eventName === "proposal") {
          const prop = payload as unknown as FileProposal;
          updateConvStream(streamKey, (cur) => ({
            ...cur,
            tools: [...cur.tools, prop],
          }));
          if (isViewingThisStream()) {
            setActiveProposalId(prop.id);
          }
          if (prop.status === "applied") {
            loadWorkspaceFiles(targetWorkspaceId).catch(() => {});
          } else if (isViewingThisStream()) {
            setShowEditor(true);
            setRightTab("diff");
          }
        } else if (eventName === "command_request") {
          const cmdPayload = payload as unknown as CommandRequest & { cwd?: string };
          updateConvStream(streamKey, (cur) => ({
            ...cur,
            tools: [...cur.tools, cmdPayload],
          }));
          if (cmdPayload.cwd && isViewingThisStream()) {
            setLocalCwd(cmdPayload.cwd);
          }
          if (cmdPayload.status === "executed" && isViewingThisStream()) {
            setTerminalEntries((prev) => [
              ...prev,
              {
                id: `${cmdPayload.id}_${Date.now()}`,
                command: cmdPayload.command,
                output: cmdPayload.output ?? "",
                exitCode: cmdPayload.exitCode ?? 0,
              },
            ]);
          }
        } else if (eventName === "partial_saved") {
          flushPendingDelta();
          const targetMsgConvId =
            (typeof payload.conversationId === "string" ? payload.conversationId : null) ||
            resolvedConvId;
          const isStillViewingThisConv =
            Boolean(targetMsgConvId) && activeConversationIdRef.current === targetMsgConvId;
          if (payload.message) {
            const partialMsg = payload.message as MessageData;
            // Clear live streaming entry in the same React tick so partialMsg & streamingText never render twice
            setStreamsByConv((prev) => {
              const cur = prev[streamKey];
              if (!cur || cur.runId !== runId) return prev;
              const next = { ...prev };
              delete next[streamKey];
              return next;
            });
            if (isStillViewingThisConv) {
              setLatestStreamedMsgId(partialMsg.id);
              setMessages((prev) =>
                prev.some((m) => m.id === partialMsg.id) ? prev : [...prev, partialMsg]
              );
            }
            if (targetMsgConvId) {
              const snippet = summarizePreview(partialMsg.content || "");
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === targetMsgConvId
                    ? {
                        ...c,
                        updated_at: new Date().toISOString(),
                        last_message_preview: snippet || c.last_message_preview,
                      }
                    : c
                )
              );
            }
          }
        } else if (eventName === "error") {
          streamErrored = true;
          const partialSaved = Boolean(payload.partialSaved);
          const errMsg =
            typeof payload.message === "string" && payload.message
              ? payload.message
              : "Error calling model";
          streamErrorDetail = errMsg;
          if (isViewingThisStream()) {
            if (partialSaved) {
              toast.warning("Interrupted — partial progress was saved.");
              setChatError(`${errMsg} (Partial progress saved — click Switch to Auto & Continue to resume.)`);
            } else {
              setChatError(errMsg);
            }
          }
          setBgSessions((prev) =>
            prev.map((s) =>
              s.key === fgSessionKey
                ? {
                    ...s,
                    status: "error",
                    error: errMsg,
                    latestStep: null,
                    finishedAt: Date.now(),
                    updatedAt: Date.now(),
                  }
                : s
            )
          );
          if (hadDesktopControlTool && isTauriDesktop()) {
            void invokeTauri("focus_main_window").catch(() => {});
          }
        } else if (eventName === "done") {
          doneReceived = true;
          if (payload.turnOutcome && typeof payload.turnOutcome === "object") {
            serverTurnOutcome = payload.turnOutcome as TurnCompletionOutcome;
          }
          flushPendingDelta();
          if (hadDesktopControlTool && isTauriDesktop()) {
            void invokeTauri("focus_main_window").catch(() => {});
          }
          const targetMsgConvId =
            (typeof payload.conversationId === "string" ? payload.conversationId : null) ||
            resolvedConvId;
          const isStillViewingThisConv =
            Boolean(targetMsgConvId) && activeConversationIdRef.current === targetMsgConvId;

          // Flush any pending 32ms delta chunk before handoff so live revealed length stays 100% synced
          flushPendingDelta();

          // Clear live stream entry immediately when final message commits to prevent duplicate rendering
          setStreamsByConv((prev) => {
            const cur = prev[streamKey];
            if (!cur || cur.runId !== runId) return prev;
            const next = { ...prev };
            delete next[streamKey];
            return next;
          });

          if (isStillViewingThisConv) {
            if (typeof payload.modelUsed === "string" && payload.modelUsed) {
              setActiveModelUsed(payload.modelUsed);
            }
            if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
              setFallbackFrom(payload.fallbackFrom);
            }
          }
          if (payload.message) {
            const finalMsg = payload.message as MessageData;
            if (isStillViewingThisConv) {
              setLatestStreamedMsgId(finalMsg.id);
              setMessages((prev) =>
                prev.some((m) => m.id === finalMsg.id) ? prev : [...prev, finalMsg]
              );
            }
            if (targetMsgConvId) {
              const snippet = summarizePreview(finalMsg.content || "");
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === targetMsgConvId
                    ? {
                        ...c,
                        updated_at: new Date().toISOString(),
                        last_message_preview: snippet || c.last_message_preview,
                      }
                    : c
                )
              );
            }
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          processFrame(frame);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        processFrame(buffer);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        streamErrored = true;
        const msg = err instanceof Error ? err.message : "Connection lost";
        streamErrorDetail = msg;
        if (isViewingThisStream()) {
          setChatError(msg);
        }
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey
              ? { ...s, status: "error", error: msg, finishedAt: Date.now(), updatedAt: Date.now() }
              : s
          )
        );
      } else {
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey && s.status === "running"
              ? { ...s, status: "stopped", finishedAt: Date.now(), updatedAt: Date.now() }
              : s
          )
        );
      }
    } finally {
      flushPendingDelta();
      bgControllersRef.current.delete(fgSessionKey);
      const currentCtrl = abortByConvRef.current.get(streamKey);
      const isOwnedByThisRun = currentCtrl === controller;
      const supersededByNewRun = Boolean(currentCtrl && currentCtrl !== controller);
      if (isOwnedByThisRun) {
        abortByConvRef.current.delete(streamKey);
      }
      setBgSessions((prev) =>
        prev.map((s) =>
          s.key === fgSessionKey && s.status === "running"
            ? {
                ...s,
                status: streamErrored ? "error" : "completed",
                preview: summarizePreview(streamTextAccum) || s.preview,
                latestStep: null,
                finishedAt: Date.now(),
                updatedAt: Date.now(),
                unread: activeConversationIdRef.current !== s.conversationId,
              }
            : s
        )
      );

      setStreamsByConv((prev) => {
        const cur = prev[streamKey];
        if (!cur || cur.runId !== runId) return prev;
        const next = { ...prev };
        delete next[streamKey];
        return next;
      });
      if (activeDraftKeyRef.current === streamKey) {
        activeDraftKeyRef.current = null;
        setActiveDraftKey(null);
      }
      void refreshLiveModels();

      if (!supersededByNewRun) {
        const immediate = immediateNextByConvRef.current.get(streamKey);
        if (immediate) {
          immediateNextByConvRef.current.delete(streamKey);
          const dispatchConvId = resolvedConvId;
          if (dispatchConvId) {
            syncQueueToServer({
              action: "status",
              conversationId: dispatchConvId,
              id: immediate.id,
              status: "sending",
            });
          }
          window.setTimeout(() => {
            void handleSendMessage(immediate.prompt, immediate.attachments ?? [], {
              conversationIdOverride: dispatchConvId,
              workspaceIdOverride: targetWorkspaceId,
              fromQueue: true,
              queueItemId: immediate.id,
            });
          }, 0);
        } else {
          const stopped = Boolean(userStoppedByConvRef.current.get(streamKey));
          userStoppedByConvRef.current.delete(streamKey);
          const curQueueState = queueByConvRef.current[streamKey] ?? EMPTY_PROMPT_QUEUE;
          if (curQueueState.items.length > 0) {
            const outcome: TurnCompletionOutcome = stopped
              ? evaluateTurnOutcome({ aborted: true })
              : streamErrored
                ? evaluateTurnOutcome({ errored: true, errorDetail: streamErrorDetail })
                : serverTurnOutcome
                  ? serverTurnOutcome
                  : !doneReceived
                    ? evaluateTurnOutcome({
                        errored: true,
                        errorDetail: "Previous turn ended unexpectedly.",
                      })
                    : evaluateTurnOutcome({});

            const transition = transitionQueueOnTurnEnd(curQueueState, outcome);
            setConvQueueState(streamKey, () => transition.state);

            if (transition.dispatchItem) {
              const nextItem = transition.dispatchItem;
              const dispatchConvId = resolvedConvId;
              if (dispatchConvId) {
                syncQueueToServer({
                  action: "status",
                  conversationId: dispatchConvId,
                  id: nextItem.id,
                  status: "sending",
                });
              }
              window.setTimeout(() => {
                void handleSendMessage(nextItem.prompt, nextItem.attachments ?? [], {
                  conversationIdOverride: dispatchConvId,
                  workspaceIdOverride: targetWorkspaceId,
                  fromQueue: true,
                  queueItemId: nextItem.id,
                });
              }, 120);
            }
          }
        }
      }
    }
    return true;
  };

  const handleForkConversation = async (upToMessageId?: string) => {
    if (!activeConversationId) {
      toast.error("Start a conversation first before forking");
      return;
    }
    const toastId = toast.loading("Forking conversation...");
    const forkIdx = upToMessageId
      ? messages.findIndex((m) => m.id === upToMessageId)
      : -1;
    const forkTarget = forkIdx >= 0 ? messages[forkIdx] : undefined;
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "fork",
          upToMessageId,
          messageIndex: forkIdx >= 0 ? forkIdx : undefined,
          messageContent: forkTarget?.content?.slice(0, 4000),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.conversation) {
        toast.error(data.error || "Failed to fork conversation", { id: toastId });
        return;
      }
      const forked = data.conversation as ConversationData;
      setConversations((prev) => [forked, ...prev]);
      setActiveConversationId(forked.id);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setViewMode("chat");
      toast.success(`Switched to "${forked.title}"`, { id: toastId });
    } catch {
      toast.error("Failed to fork conversation", { id: toastId });
    }
  };

  React.useEffect(() => {
    handleSendMessageRef.current = async (msg: string) => {
      await handleSendMessage(msg);
    };
  });

  const handleCompactConversation = async (instructions?: string) => {
    if (!activeConversationId || messages.length === 0) {
      toast.info("Nothing to compact in this conversation yet");
      return;
    }
    const toastId = toast.loading("Compacting conversation context...");
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compact", instructions }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to compact conversation", { id: toastId });
        return;
      }
      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      toast.success(
        data.alreadyCompact
          ? "Conversation is already compact"
          : `Compacted ${data.compactedCount || messages.length} messages into summary`,
        { id: toastId }
      );
    } catch {
      toast.error("Failed to compact conversation", { id: toastId });
    }
  };

  const handleUndoToPoint = async (
    messageId: string,
    rollbackFiles: boolean
  ): Promise<{ ok: boolean; restoredPrompt?: string }> => {
    if (!activeConversationId) {
      toast.error("No active conversation to undo");
      return { ok: false };
    }
    if (abortByConvRef.current.has(activeConversationId)) {
      handleStopStreaming();
    }
    const toastId = toast.loading("Mengembalikan percakapan & reset konteks AI...");
    const undoIdx = messages.findIndex((m) => m.id === messageId);
    const undoTarget = undoIdx >= 0 ? messages[undoIdx] : undefined;
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "undo_to_point",
          messageId,
          messageIndex: undoIdx >= 0 ? undoIdx : undefined,
          messageContent: undoTarget?.content?.slice(0, 4000),
          rollbackFiles,
          localCwd: isDesktop && terminalMode === "local" ? localCwd : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Gagal undo percakapan", { id: toastId });
        return { ok: false };
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setChatError(null);
      setActiveQuestion(null);
      setLatestStreamedMsgId(null);

      const restoredCount = Array.isArray(data.restoredFiles) ? data.restoredFiles.length : 0;
      const deletedCount = Array.isArray(data.deletedFiles) ? data.deletedFiles.length : 0;
      const fileChanges = restoredCount + deletedCount;
      if (fileChanges > 0 && activeWorkspaceId) {
        void loadWorkspaceFiles(activeWorkspaceId, localCwd);
      }
      toast.success(
        fileChanges > 0
          ? `Undo selesai · konteks AI di-reset · ${fileChanges} file dikembalikan`
          : "Undo selesai · konteks AI di-reset bersih",
        { id: toastId }
      );
      return {
        ok: true,
        restoredPrompt: typeof data.restoredPrompt === "string" ? data.restoredPrompt : "",
      };
    } catch {
      toast.error("Gagal undo percakapan", { id: toastId });
      return { ok: false };
    }
  };

  const handleClearConversation = async () => {
    if (!activeConversationId) {
      setMessages([]);
      toast.success("Conversation cleared");
      return;
    }
    const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear" }),
    });
    if (res.ok) {
      setMessages([]);
      toast.success("Conversation cleared");
    } else {
      toast.error("Failed to clear conversation");
    }
  };

  const handleDoctorDiagnostic = async () => {
    const params = new URLSearchParams();
    if (localCwd) params.set("cwd", localCwd);
    if (activeWorkspaceId) params.set("workspaceId", activeWorkspaceId);
    const res = await fetch(`/api/doctor?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) {
      toast.error("Failed to run /doctor check");
      return;
    }
    const data = await res.json();
    const diagMsg: MessageData = {
      id: `doctor_${Date.now()}`,
      conversation_id: activeConversationId ?? "",
      role: "assistant",
      content: String(data.report || "Diagnostic completed."),
      tool_calls: null,
      model_used: "/doctor",
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, diagMsg]);
  };

  const handleRollbackCheckpoint = async (checkpointId?: string) => {
    const res = await fetch("/api/checkpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rollback",
        cwd: localCwd || undefined,
        checkpointId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      checkpointId?: string;
      restored?: string[];
      deleted?: string[];
      skipped?: string[];
    };
    if (!res.ok) {
      toast.error(data.error || "Failed to rollback checkpoint");
      return;
    }
    const restoredCount = data.restored?.length ?? 0;
    const deletedCount = data.deleted?.length ?? 0;
    const skippedCount = data.skipped?.length ?? 0;
    toast.success(
      `Rolled back ${restoredCount} restored, ${deletedCount} removed (${data.checkpointId ?? "latest"})`
    );
    const cpMsg: MessageData = {
      id: `rollback_${Date.now()}`,
      conversation_id: activeConversationId ?? "",
      role: "assistant",
      content: `Rolled back checkpoint \`${data.checkpointId ?? "latest"}\`: **${restoredCount}** file(s) restored, **${deletedCount}** newly created file(s) deleted${skippedCount > 0 ? `, **${skippedCount}** skipped` : ""}.`,
      tool_calls: null,
      model_used: "/rollback",
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, cpMsg]);
  };


  const handleApprovePlan = (messageId: string) => {
    const targetMessage = messages.find((m) => m.id === messageId);
    const planItem = Array.isArray(targetMessage?.tool_calls)
      ? targetMessage.tool_calls.find((tc) => tc.kind === "plan_approval")
      : undefined;
    const isIndonesianPlan = planItem?.kind === "plan_approval" && planItem.lang === "id";

    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId || !Array.isArray(m.tool_calls)) return m;
        return {
          ...m,
          tool_calls: m.tool_calls.map((tc) =>
            tc.kind === "plan_approval" ? { ...tc, status: "approved" } : tc
          ),
        };
      })
    );
    if (activeConversationId) {
      fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_plan", messageId }),
      }).catch(() => {});
    }
    setExecutionMode("auto");
    void handleSendMessage(
      isIndonesianPlan
        ? "Setuju. Jalankan rencana di atas langkah demi langkah dan verifikasi hasilnya."
        : "Approved. Execute the implementation plan above step by step and verify the result.",
      [],
      { executionModeOverride: "auto", skipAutoPlan: true }
    );
  };

  const handleLaunchBackgroundAgent = (
    targetWorkspaceId: string,
    prompt: string,
    useWorktree = true
  ) => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;

    const ws = sortedWorkspaces.find((w) => w.id === targetWorkspaceId) ?? activeWorkspace;
    const wsId = ws?.id || activeWorkspaceId;
    const wsName = ws?.name || "Workspace";
    const wsDir = ws?.local_path || localCwd || defaultLocalDir;

    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      Notification.requestPermission().catch(() => {});
    }

    void (async () => {
      try {
        const res = await fetch("/api/background-jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "launch",
            workspaceId: wsId,
            workspaceName: wsName,
            prompt: cleanPrompt,
            localCwd: isDesktop && terminalMode === "local" ? wsDir : null,
            modelPreset: selectedModel,
            useWorktree,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          job?: BackgroundAgentSession;
          jobs?: BackgroundAgentSession[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        if (Array.isArray(data.jobs)) {
          applyServerBgJobs(data.jobs);
        }
        if (data.job?.status === "queued") {
          toast.success(`Background agent queued in ${wsName}`, {
            description: "3 agents are currently active — it will start automatically.",
            action: { label: "Agents", onClick: () => setViewMode("agents") },
          });
        } else {
          toast.success(`Background agent launched in ${wsName}`, {
            description: useWorktree
              ? "Running in an isolated Git worktree — keep chatting."
              : "Running asynchronously in the background.",
            action: { label: "Agents", onClick: () => setViewMode("agents") },
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to launch background agent";
        toast.error(msg);
      }
    })();
  };

  const handleStopBackgroundSession = (key: string) => {
    if (serverBgJobs.some((j) => j.key === key)) {
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", id: key }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => {});
      return;
    }

    const ctrl = bgControllersRef.current.get(key);
    if (ctrl) {
      ctrl.abort();
      bgControllersRef.current.delete(key);
    }
    setBgSessions((prev) =>
      prev.map((s) =>
        s.key === key && s.status === "running"
          ? { ...s, status: "stopped", latestStep: null, finishedAt: Date.now(), updatedAt: Date.now() }
          : s
      )
    );
  };

  const handleDismissBackgroundSession = (key: string) => {
    if (serverBgJobs.some((j) => j.key === key)) {
      setServerBgJobs((prev) => prev.filter((s) => s.key !== key));
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: key }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => {});
      return;
    }
    setBgSessions((prev) => prev.filter((s) => s.key !== key));
  };

  const handleMergeBackgroundWorktree = async (key: string) => {
    try {
      const res = await fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", id: key }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        jobs?: BackgroundAgentSession[];
      };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
      if (data.ok) {
        toast.success(data.message || "Worktree changes merged into workspace");
        void loadWorkspaceFiles(activeWorkspaceId);
      } else {
        toast.error(data.message || "Failed to merge worktree changes");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to merge worktree");
    }
  };

  const handleDiscardBackgroundWorktree = async (key: string) => {
    try {
      const res = await fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "discard", id: key }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        jobs?: BackgroundAgentSession[];
      };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
      if (data.ok) {
        toast.success(data.message || "Worktree changes discarded");
      } else {
        toast.error(data.message || "Failed to discard worktree");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to discard worktree");
    }
  };

  const handleOpenBackgroundSession = (session: BackgroundAgentSession) => {
    setBgSessions((prev) =>
      prev.map((s) => (s.key === session.key ? { ...s, unread: false } : s))
    );
    if (session.serverJobId) {
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_read" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => {});
    }
    if (session.conversationId) {
      void handleSelectConversation(session.conversationId);
    }
  };

  const handleStopStreaming = () => {
    cancelAutoRetryCountdown();
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    userStoppedByConvRef.current.set(targetKey, true);
    immediateNextByConvRef.current.delete(targetKey);
    const ctrl = abortByConvRef.current.get(targetKey);
    ctrl?.abort();
    abortByConvRef.current.delete(targetKey);
    setStreamsByConv((prev) => {
      if (!(targetKey in prev)) return prev;
      const next = { ...prev };
      delete next[targetKey];
      return next;
    });
    if (activeDraftKeyRef.current === targetKey) {
      activeDraftKeyRef.current = null;
      setActiveDraftKey(null);
    }
  };

  const handleAddQueuedPrompt = (text: string): boolean => {
    const clean = text.trim();
    if (!clean) return false;
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return false;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const nextId = `pq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const res = enqueuePromptItem(curState, {
      id: nextId,
      conversationId: targetKey,
      prompt: clean,
    });
    if (!res.ok) {
      toast.warning(res.error);
      return false;
    }
    setConvQueueState(targetKey, () => res.state);
    syncQueueToServer({
      action: "enqueue",
      conversationId: targetKey,
      id: res.item.id,
      prompt: res.item.prompt,
    });
    return true;
  };

  const handleEditQueuedMessage = (id: string, nextPrompt: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const res = editPromptQueueItem(curState, id, nextPrompt);
    if (!res.ok) {
      toast.warning(res.error);
      return;
    }
    setConvQueueState(targetKey, () => res.state);
    syncQueueToServer({
      action: "edit",
      conversationId: targetKey,
      id,
      prompt: nextPrompt.trim(),
    });
  };

  const handleRemoveQueuedMessage = (id: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    setConvQueueState(targetKey, (cur) => removePromptQueueItem(cur, id));
    syncQueueToServer({
      action: "remove",
      conversationId: targetKey,
      id,
    });
  };

  const handleReorderQueuedMessages = (fromIndex: number, toIndex: number) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const nextState = reorderPromptQueueItems(curState, fromIndex, toIndex);
    setConvQueueState(targetKey, () => nextState);
    syncQueueToServer({
      action: "reorder",
      conversationId: targetKey,
      orderedIds: nextState.items.map((item) => item.id),
    });
  };

  const handleClearQueuedMessages = () => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    setConvQueueState(targetKey, () => clearPromptQueueState());
    syncQueueToServer({
      action: "clear",
      conversationId: targetKey,
    });
  };

  const handleResumeQueuedMessages = () => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const isBusy = abortByConvRef.current.has(targetKey);
    const { state: nextState, dispatchItem } = resumePromptQueue(curState, isBusy);
    setConvQueueState(targetKey, () => nextState);
    if (dispatchItem) {
      syncQueueToServer({
        action: "status",
        conversationId: targetKey,
        id: dispatchItem.id,
        status: "sending",
      });
      void handleSendMessage(dispatchItem.prompt, dispatchItem.attachments ?? [], {
        conversationIdOverride: targetKey.startsWith("__draft__:") ? null : targetKey,
        fromQueue: true,
        queueItemId: dispatchItem.id,
      });
    }
  };

  const handleSendQueuedImmediately = (id: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const { state: nextState, item: target } = popPromptQueueItemById(curState, id);
    if (!target) return;

    setConvQueueState(targetKey, () => nextState);

    const activeCtrl = abortByConvRef.current.get(targetKey);
    if (activeCtrl) {
      immediateNextByConvRef.current.set(targetKey, target);
      userStoppedByConvRef.current.set(targetKey, false);
      activeCtrl.abort();
    } else {
      syncQueueToServer({
        action: "status",
        conversationId: targetKey,
        id: target.id,
        status: "sending",
      });
      void handleSendMessage(target.prompt, target.attachments ?? [], {
        conversationIdOverride: targetKey.startsWith("__draft__:") ? null : targetKey,
        fromQueue: true,
        queueItemId: target.id,
      });
    }
  };

  const handleSaveFile = async (path: string, content: string) => {
    const activeDir = activeWorkspace?.local_path || localCwd || defaultLocalDir;
    const res =
      isDesktop && activeDir
        ? await fetch("/api/local/files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cwd: activeDir,
              workspaceId: activeWorkspaceId,
              path,
              content,
            }),
          })
        : await fetch(`/api/workspaces/${activeWorkspaceId}/files`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path, content }),
          });
    if (!res.ok) {
      toast.error("Failed to save file");
      return;
    }
    const data = await res.json();
    const saved = data.file as WorkspaceFileData;
    setFiles((prev) => {
      const idx = prev.findIndex((f) => f.path === saved.path);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [...prev, saved].sort((a, b) => a.path.localeCompare(b.path));
    });
    toast.success(`Saved: ${saved.path}`);
  };

  const handleDeleteFile = async (path: string) => {
    const activeDir = activeWorkspace?.local_path || localCwd || defaultLocalDir;
    const res =
      isDesktop && activeDir
        ? await fetch(
            `/api/local/files?cwd=${encodeURIComponent(activeDir)}&path=${encodeURIComponent(path)}`,
            { method: "DELETE" }
          )
        : await fetch(
            `/api/workspaces/${activeWorkspaceId}/files?path=${encodeURIComponent(path)}`,
            { method: "DELETE" }
          );
    if (!res.ok) {
      toast.error("Failed to delete file");
      return;
    }
    setFiles((prev) => prev.filter((f) => f.path !== path));
    if (selectedFilePath === path) {
      setSelectedFilePath(null);
    }
  };

  const handleProposalAction = async (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => {
    const res = await fetch("/api/proposals/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId, proposalId, action }),
    });
    if (!res.ok) {
      toast.error("Failed to process change");
      return;
    }
    const data = await res.json();
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, tool_calls: data.tool_calls } : m
      )
    );
    if (data.file) {
      const saved = data.file as WorkspaceFileData;
      setFiles((prev) => {
        const idx = prev.findIndex((f) => f.path === saved.path);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = saved;
          return copy;
        }
        return [...prev, saved].sort((a, b) => a.path.localeCompare(b.path));
      });
      setSelectedFilePath(saved.path);
    }
    toast.success(action === "apply" ? "Changes applied" : "Changes rejected");
  };

  const handleCommandAction = async (
    messageId: string,
    req: CommandRequest,
    deny = false
  ) => {
    if (!deny) {
      setShowEditor(true);
      setRightTab("terminal");
    }
    setRunningCommand(true);
    try {
      let output = "";
      let exitCode = 0;

      if (!deny && isDesktop && terminalMode === "local" && isTauriDesktop()) {
        const localRes = await invokeTauri<{
          output: string;
          exitCode: number;
          cwd: string;
        }>("run_local_command", { command: req.command, cwd: localCwd });
        output = localRes.output ?? "";
        exitCode = localRes.exitCode ?? 0;
        if (localRes.cwd) setLocalCwd(localRes.cwd);

        await fetch("/api/terminal/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWorkspaceId,
            command: req.command,
            messageId,
            requestId: req.id,
            recordOnly: true,
            output,
            exitCode,
          }),
        }).catch(() => {});
      } else {
        const res = await fetch("/api/terminal/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWorkspaceId,
            command: req.command,
            messageId,
            requestId: req.id,
            deny,
          }),
        });
        const data = await res.json();
        output = data.output ?? "";
        exitCode = data.exitCode ?? 0;
      }

      if (!deny) {
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `${req.id}_${Date.now()}`,
            command: req.command,
            output,
            exitCode,
          },
        ]);
      }

      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId || !Array.isArray(m.tool_calls)) return m;
          return {
            ...m,
            tool_calls: m.tool_calls.map((t) =>
              t.id === req.id && t.kind === "run_command"
                ? {
                    ...t,
                    status: deny ? "denied" : "executed",
                    output,
                    exitCode,
                  }
                : t
            ),
          };
        })
      );
    } finally {
      setRunningCommand(false);
    }
  };

  const handleRunTerminalCommand = async (command: string) => {
    setRunningCommand(true);
    try {
      if (isDesktop && terminalMode === "local" && isTauriDesktop()) {
        const localRes = await invokeTauri<{
          output: string;
          exitCode: number;
          cwd: string;
        }>("run_local_command", { command, cwd: localCwd });
        if (localRes.cwd) setLocalCwd(localRes.cwd);
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `term_${Date.now()}`,
            command,
            output: localRes.output ?? "",
            exitCode: localRes.exitCode ?? 0,
          },
        ]);
        return;
      }

      const res = await fetch("/api/terminal/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: activeWorkspaceId, command }),
      });
      const data = await res.json();
      setTerminalEntries((prev) => [
        ...prev,
        {
          id: `term_${Date.now()}`,
          command,
          output: data.output ?? "",
          exitCode: data.exitCode ?? 0,
        },
      ]);
    } finally {
      setRunningCommand(false);
    }
  };

  const handleClearTerminal = () => {
    setTerminalEntries([]);
  };

  const handleAskAiSelection = React.useCallback(
    (ctx: { path: string; startLine: number; endLine: number; code: string }) => {
      const rangeTag =
        ctx.startLine === ctx.endLine
          ? `L${ctx.startLine}`
          : `L${ctx.startLine}-L${ctx.endLine}`;
      const ext = ctx.path.split(".").pop()?.toLowerCase() ?? "";
      const snippet = `Regarding @${ctx.path}#${rangeTag}:\n\`\`\`${ext}\n${ctx.code}\n\`\`\`\n\n`;
      setViewMode("chat");
      setExternalDraftInsert({ id: Date.now(), text: snippet });
    },
    []
  );

  const proposals: PendingProposalItem[] = React.useMemo(() => {
    const items: PendingProposalItem[] = [];
    for (const m of messages) {
      if (!Array.isArray(m.tool_calls)) continue;
      for (const tc of m.tool_calls) {
        if (tc.kind === "write_file") {
          items.push({ messageId: m.id, proposal: tc });
        }
      }
    }
    return items;
  }, [messages]);

  const pendingProposalsCount = proposals.filter(
    (p) => p.proposal.status === "pending"
  ).length;

  // Compute a stable signature of running subagents in OTHER conversations so streaming text deltas
  // in the active conversation never force sessionOverview / RightPanel / OverviewPanel to recompute 20x/sec!
  const streamsByConvRef = React.useRef(streamsByConv);
  streamsByConvRef.current = streamsByConv;
  const otherConvRunningSubagentsSig = (() => {
    const parts: string[] = [];
    for (const [streamKey, streamState] of Object.entries(streamsByConv)) {
      if (streamKey === currentStreamKey) continue;
      if (!Array.isArray(streamState.subagents) || streamState.subagents.length === 0) continue;
      for (const grp of streamState.subagents) {
        if (!Array.isArray(grp.agents)) continue;
        for (const ag of grp.agents) {
          if (ag?.id && ag.status === "running") {
            parts.push(`${streamKey}:${ag.id}:${ag.stepsCount ?? 0}`);
          }
        }
      }
    }
    return parts.join("|");
  })();

  const sessionOverview = React.useMemo(() => {
    const fileMap = new Map<string, OverviewModifiedFile>();
    const uploads: OverviewUploadItem[] = [];
    const skillMap = new Map<string, import("@/lib/types").SkillUsedEntry>();
    const subagentMap = new Map<string, OverviewSubagentItem>();

    const absorbSubagentGroup = (
      grp: SubagentGroupItem,
      conversationTitle?: string,
      onlyRunning = false
    ) => {
      if (!Array.isArray(grp.agents)) return;
      for (const ag of grp.agents) {
        if (!ag?.id) continue;
        if (onlyRunning && ag.status !== "running") continue;
        subagentMap.set(ag.id, {
          id: ag.id,
          role: ag.role,
          prompt: ag.prompt,
          status: ag.status,
          summary: ag.summary,
          stepsCount: ag.stepsCount ?? 0,
          durationMs: ag.durationMs,
          autoSpawned: grp.autoSpawned,
          ...(conversationTitle ? { conversationTitle } : {}),
        });
      }
    };

    const collectTools = (items: AgentToolItem[] | null | undefined) => {
      if (!Array.isArray(items)) return;
      for (const tc of items) {
        if (tc.kind === "write_file") {
          const { name, dir } = buildPathDisplay(tc.path);
          fileMap.set(tc.path, { path: tc.path, name, dir, status: tc.status });
        } else if (tc.kind === "image_preview") {
          uploads.push({
            id: tc.id,
            name: tc.title,
            kind: "image",
            subtitle: tc.subtitle,
          });
        } else if (tc.kind === "skills_used") {
          for (const sk of tc.skills) {
            skillMap.set(sk.slug, sk);
          }
        } else if (tc.kind === "subagent_group") {
          absorbSubagentGroup(tc);
        }
      }
    };

    for (const m of messages) {
      if (Array.isArray(m.attachments)) {
        for (const att of m.attachments) {
          uploads.push({
            id: att.id,
            name: att.name,
            kind: att.kind,
          });
        }
      }
      collectTools(m.tool_calls);
    }
    collectTools(streamingTools);

    // Live sub-agents in the currently viewed conversation (highest priority)
    for (const grp of streamingSubagents) {
      absorbSubagentGroup(grp);
    }

    // Live running sub-agents from any other concurrent background conversations
    if (otherConvRunningSubagentsSig) {
      for (const [streamKey, streamState] of Object.entries(streamsByConvRef.current)) {
        if (streamKey === currentStreamKey) continue;
        if (!Array.isArray(streamState.subagents) || streamState.subagents.length === 0) continue;
        const convTitle =
          conversations.find((c) => c.id === streamKey)?.title || "Background chat";
        for (const grp of streamState.subagents) {
          absorbSubagentGroup(grp, convTitle, true);
        }
      }
    }

    // Running sub-agents always first, followed by most recent finished/failed ones
    const allSubagents = Array.from(subagentMap.values()).reverse();
    const sortedSubagents = [
      ...allSubagents.filter((a) => a.status === "running"),
      ...allSubagents.filter((a) => a.status !== "running"),
    ];

    return {
      modifiedFiles: Array.from(fileMap.values()).reverse(),
      uploads: uploads.reverse(),
      skillsUsed: Array.from(skillMap.values()),
      subagents: sortedSubagents,
    };
  }, [
    messages,
    streamingTools,
    streamingSubagents,
    otherConvRunningSubagentsSig,
    currentStreamKey,
    conversations,
  ]);

  const allUiReferences = React.useMemo(() => {
    const out: import("@/lib/types").UiReferenceShowcaseItem[] = [];
    const seen = new Set<string>();
    const absorb = (items: unknown) => {
      if (!Array.isArray(items)) return;
      for (const it of items) {
        const rec = it as import("@/lib/types").UiReferenceShowcaseItem | null;
        if (rec && rec.kind === "ui_references" && rec.id && !seen.has(rec.id)) {
          seen.add(rec.id);
          out.push(rec);
        }
      }
    };
    for (const m of messages) absorb(m.tool_calls);
    absorb(streamingTools);
    return out;
  }, [messages, streamingTools]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      {/* Unified Custom Draggable Titlebar */}
      <header
        data-tauri-drag-region="deep"
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-3 select-none"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-tauri-drag-region="false"
            aria-label="Toggle sidebar (Ctrl+B)"
            title="Toggle sidebar (Ctrl+B)"
            onClick={() => setShowSidebar((v) => !v)}
          >
            <PanelLeft className="size-4" />
          </Button>
          <Logo variant="icon" size={18} />
          <span className="shrink-0 text-[13px] font-medium text-foreground">Bitter AI</span>
          {activeWorkspace && (
            <>
              <span className="text-muted-foreground">/</span>
              <span className="truncate text-xs text-muted-foreground">
                {activeWorkspace.name}
              </span>
            </>
          )}
        </div>

        <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
          {availableUpdate?.hasUpdate && (
            <button
              type="button"
              disabled={applyingUpdate}
              onClick={() => void handleRestartToUpdate()}
              title={`Update to Bitter AI v${availableUpdate.latestVersion} and restart`}
              className="bitter-update-filament inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-foreground/[0.08] bg-foreground/[0.03] px-2.5 text-xs font-medium text-foreground/90 transition-colors duration-150 hover:border-foreground/[0.16] hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-wait disabled:opacity-70 dark:border-white/[0.055] dark:bg-white/[0.025] dark:hover:border-white/[0.12] dark:hover:bg-white/[0.05]"
            >
              {applyingUpdate ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RotateCcw className="size-3 stroke-[1.8]" />
              )}
              <span>
                {applyingUpdate ? "Updating..." : "Restart to Update"}
              </span>
            </button>
          )}

          <motion.button
            type="button"
            {...press}
            title="Command Palette (Ctrl+K)"
            onClick={() => setCmdOpen(true)}
            className="hidden h-7 items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors duration-150 ease-[var(--motion-ease-out)] hover:bg-secondary hover:text-foreground sm:inline-flex"
          >
            <Search className="size-3.5 stroke-[1.5]" />
            <span>Search</span>
            <span className="inline-flex items-center gap-0.5">
              <Kbd className="h-4 min-w-4 px-1 text-[10px]">Ctrl</Kbd>
              <Kbd className="h-4 min-w-4 px-1 text-[10px]">K</Kbd>
            </span>
          </motion.button>

          <Button
            type="button"
            variant={!settingsOpen && showEditor && rightTab !== "overview" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => {
              if (settingsOpen) {
                setSettingsOpen(false);
                setShowEditor(true);
                setRightTab("files");
              } else if (!showEditor) {
                setShowEditor(true);
                setRightTab("files");
              } else if (rightTab === "overview") {
                setRightTab("files");
              } else {
                setShowEditor(false);
              }
            }}
            className="h-7 gap-1.5 px-2.5 text-xs"
          >
            <PanelRight className="size-3.5" />
            <span>
              {!settingsOpen && showEditor && rightTab !== "overview" ? "Hide Editor" : "Open Editor"}
            </span>
            {pendingProposalsCount > 0 && (
              <span className="size-1.5 rounded-full bg-espresso" />
            )}
          </Button>

          <ThemeToggle />

          <Button
            type="button"
            variant={settingsOpen ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Settings"
            title="Settings (Ctrl+,)"
            onClick={() => {
              if (settingsOpen) {
                setSettingsOpen(false);
              } else {
                setSettingsTab("appearance");
                setSettingsOpen(true);
              }
            }}
          >
            <Settings className="size-4" />
          </Button>

          <DesktopWindowControls />
        </div>
      </header>

      {/* Full-Page Left-Aligned Settings View */}
      {settingsOpen && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            initialTab={settingsTab}
            openCustomProviderSignal={customProviderSignal}
            profile={profile}
            models={models}
            onProfileChange={setProfile}
            onMonitorSettingsChange={setMonitorSettings}
            onDefaultEffortChange={setEffortLevel}
            onModelsUpdated={() => void refreshLiveModels()}
          />
        </div>
      )}

      {/* Main 3-Panel Body (kept mounted while Settings is open so streams/state never drop) */}
      <div className={cn("min-h-0 flex-1 overflow-hidden", settingsOpen && "hidden")}>
        <ResizablePanelGroup
          id="bitter-workspace-panels"
          direction="horizontal"
          className="h-full"
        >
          {showSidebar && (
            <>
              <ResizablePanel
                id="bitter-panel-sidebar"
                order={1}
                defaultSize={19}
                minSize={15}
                maxSize={28}
                className="h-full min-h-0 overflow-hidden"
              >
                <div className="h-full min-h-0">
                  <Sidebar
                        workspaces={sortedWorkspaces}
                        conversations={conversations}
                        activeWorkspaceId={activeWorkspaceId}
                        activeConversationId={activeConversationId}
                        viewMode={viewMode}
                        runningAgentsCount={
                          mergedBgSessions.filter(
                            (s) => s.status === "running" || s.status === "queued"
                          ).length
                        }
                        unreadAgentsCount={
                          mergedBgSessions.filter(
                            (s) =>
                              s.unread && s.status !== "running" && s.status !== "queued"
                          ).length
                        }
                        activeAutomationsCount={activeAutomationsCount}
                        streamingConvId={streamingConvId}
                        streamingConvIds={streamingConvIds}
                        profile={profile}
                        email={userEmail}
                        defaultLocalDir={defaultLocalDir}
                        onSelectInbox={() => setViewMode("inbox")}
                        onSelectAgents={() => {
                          setViewMode("agents");
                          setBgSessions((prev) =>
                            prev.map((s) => (s.unread ? { ...s, unread: false } : s))
                          );
                          setServerBgJobs((prev) =>
                            prev.map((s) => (s.unread ? { ...s, unread: false } : s))
                          );
                          void fetch("/api/background-jobs", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ action: "mark_read" }),
                          }).catch(() => {});
                        }}
                        onSelectAutomations={() => setViewMode("automations")}
                        onSelectExplore={() => setViewMode("explore")}
                        onSelectWorkspace={handleSelectWorkspace}
                        onSelectConversation={handleSelectConversation}
                        onNewChat={handleNewChat}
                        onRenameConversation={handleRenameConversation}
                        onDeleteConversation={handleDeleteConversation}
                        onCreateWorkspace={handleCreateWorkspace}
                        onUpdateWorkspace={handleUpdateWorkspace}
                        onTogglePinWorkspace={handleTogglePinWorkspace}
                        onSelectWorkspaceFolder={handleSelectWorkspaceFolder}
                        onDeleteWorkspace={handleDeleteWorkspace}
                        onOpenCommandPalette={() => setCmdOpen(true)}
                        onOpenSettings={() => setSettingsOpen(true)}
                      />
                </div>
              </ResizablePanel>
              <ResizableHandle id="bitter-handle-sidebar" />
            </>
          )}

          <ResizablePanel
            id="bitter-panel-main"
            order={2}
            defaultSize={showEditor ? 57 : 81}
            minSize={32}
            className="h-full min-h-0 overflow-hidden"
          >
            {activeWorkspace ? (
              <div className="h-full min-h-0">
                  {viewMode === "explore" ? (
                    <ExplorePane
                      workspaceName={activeWorkspace.name}
                      localCwd={activeWorkspace.local_path || localCwd}
                      userId={profile.id}
                      hasRunningAgents={hasRunningAgents}
                    />
                  ) : viewMode === "automations" ? (
                    <AutomationsPane
                      activeWorkspaceCwd={activeWorkspace.local_path || localCwd}
                      onCountChange={setActiveAutomationsCount}
                      onRunPromptInChat={(promptText) => {
                        setViewMode("chat");
                        void handleSendMessage(promptText);
                      }}
                    />
                  ) : viewMode === "agents" ? (
                    <AgentsPane
                      sessions={mergedBgSessions}
                      workspaces={sortedWorkspaces}
                      activeWorkspaceId={activeWorkspaceId}
                      defaultLocalCwd={localCwd || defaultLocalDir || null}
                      models={models}
                      selectedModel={selectedModel}
                      conversations={conversations}
                      onSelectWorkspaceFolder={handleSelectWorkspaceFolder}
                      onOpenModelSettings={() => {
                        setSettingsTab("model");
                        setSettingsOpen(true);
                      }}
                      onOpenCustomProviderSettings={() => {
                        setSettingsTab("model");
                        setCustomProviderSignal((n) => n + 1);
                        setSettingsOpen(true);
                      }}
                      onLaunchBackgroundAgent={handleLaunchBackgroundAgent}
                      onOpenSession={handleOpenBackgroundSession}
                      onStopSession={handleStopBackgroundSession}
                      onDismissSession={handleDismissBackgroundSession}
                      onMergeWorktree={handleMergeBackgroundWorktree}
                      onDiscardWorktree={handleDiscardBackgroundWorktree}
                      onSelectConversation={handleSelectConversation}
                    />
                  ) : (
                    <ChatPane
                      viewMode={viewMode}
                      workspaces={sortedWorkspaces}
                      activeWorkspace={activeWorkspace}
                      conversations={conversations}
                      activeConversation={activeConversation}
                      messages={messages}
                      streamingText={streamingText}
                      streamingStatus={streamingStatus}
                      streamingTools={streamingTools}
                      streamingSteps={streamingSteps}
                      streamingPlan={streamingPlan}
                      streamingSubagents={streamingSubagents}
                      latestStreamedMsgId={latestStreamedMsgId}
                      promptQueue={activePromptQueue}
                      streamingConvId={streamingConvId}
                      streamingConvIds={streamingConvIds}
                      isStreaming={isStreaming}
                      runningCommand={runningCommand}
                      activeModelUsed={activeModelUsed}
                      fallbackFrom={fallbackFrom}
                      chatError={chatError}
                      rateLimitCountdown={rateLimitCountdown}
                      onCancelAutoRetry={cancelAutoRetryCountdown}
                      selectedModel={selectedModel}
                      executionMode={executionMode}
                      effortLevel={effortLevel}
                      instructionFilesCount={instructionFilesCount}
                      models={models}
                      isDesktop={isDesktop}
                      terminalMode={terminalMode}
                      localCwd={localCwd}
                      onSelectModel={handleSelectModel}
                      onChangeExecutionMode={setExecutionMode}
                      onChangeEffortLevel={(nextEffort) => {
                        setEffortLevel(nextEffort);
                        fetch("/api/memory", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "update_preferences",
                            defaultEffort: nextEffort,
                          }),
                        }).catch(() => {});
                      }}
                      onApprovePlan={handleApprovePlan}
                      onForkConversation={handleForkConversation}
                      onUndoToPoint={handleUndoToPoint}
                      onCompactConversation={handleCompactConversation}
                      onClearConversation={handleClearConversation}
                      onDoctorDiagnostic={handleDoctorDiagnostic}
                      onRollbackCheckpoint={handleRollbackCheckpoint}
                      onOpenMemorySettings={() => {
                        setSettingsTab("model");
                        setSettingsOpen(true);
                      }}
                      onOpenCustomProviderSettings={() => {
                        setSettingsTab("model");
                        setCustomProviderSignal((n) => n + 1);
                        setSettingsOpen(true);
                      }}
                      onSelectConversation={handleSelectConversation}
                      onRenameConversation={handleRenameConversation}
                      onDeleteConversation={handleDeleteConversation}
                      onBackToInbox={() => setViewMode("inbox")}
                      onNewChat={() => handleNewChat(activeWorkspaceId)}
                      onOpenCommandPalette={() => setCmdOpen(true)}
                      onSendMessage={handleSendMessage}
                      onSendToBackground={(promptText) =>
                        handleLaunchBackgroundAgent(activeWorkspaceId, promptText, true)
                      }
                      onAddQueuedPrompt={handleAddQueuedPrompt}
                      onEditQueued={handleEditQueuedMessage}
                      onSendQueuedNow={handleSendQueuedImmediately}
                      onRemoveQueued={handleRemoveQueuedMessage}
                      onReorderQueued={handleReorderQueuedMessages}
                      onResumeQueue={handleResumeQueuedMessages}
                      onClearQueue={handleClearQueuedMessages}
                      onStopStreaming={handleStopStreaming}
                      onRetryLast={() => {
                        const convKey = activeConversationId ?? activeDraftKey;
                        const saved = convKey ? lastPromptByConvRef.current.get(convKey) : undefined;
                        if (saved) {
                          void handleSendMessage(saved.text, saved.attachments);
                          return;
                        }
                        for (let i = messages.length - 1; i >= 0; i--) {
                          const m = messages[i];
                          if (m.role === "user" && m.content?.trim()) {
                            void handleSendMessage(m.content);
                            return;
                          }
                        }
                      }}
                      onSwitchModelAndContinue={() => {
                        setSelectedModel("smartest");
                        setChatError(null);
                        const lastMsg = messages[messages.length - 1];
                        const hasPartialCheckpoint =
                          lastMsg?.role === "assistant" &&
                          /_Partial progress saved\b/i.test(lastMsg.content || "");
                        if (hasPartialCheckpoint) {
                          void handleSendMessage(
                            "Lanjutkan dari progres terakhir tanpa mengulang langkah yang sudah selesai.",
                            [],
                            { modelPresetOverride: "smartest" }
                          );
                        } else {
                          const convKey = activeConversationId ?? activeDraftKey;
                          const saved = convKey ? lastPromptByConvRef.current.get(convKey) : undefined;
                          if (saved) {
                            void handleSendMessage(saved.text, saved.attachments, {
                              modelPresetOverride: "smartest",
                            });
                          } else {
                            for (let i = messages.length - 1; i >= 0; i--) {
                              const m = messages[i];
                              if (m.role === "user" && m.content?.trim()) {
                                void handleSendMessage(m.content, [], {
                                  modelPresetOverride: "smartest",
                                });
                                break;
                              }
                            }
                          }
                        }
                      }}
                      onProposalAction={handleProposalAction}
                      onInspectProposal={(proposal) => {
                        setActiveProposalId(proposal.id);
                        setShowEditor(true);
                        setRightTab("diff");
                      }}
                      onCommandAction={handleCommandAction}
                      externalDraftInsert={externalDraftInsert}
                      activeQuestion={activeQuestion}
                      onAnswerQuestion={(answerText) => {
                        setActiveQuestion(null);
                        void handleSendMessage(answerText);
                      }}
                      onDismissQuestion={() => setActiveQuestion(null)}
                      activeUiReferenceId={
                        showEditor && rightTab === "preview"
                          ? activeUiReference?.id ?? null
                          : null
                      }
                      onOpenUiReference={(item) => {
                        setActiveUiReference(item);
                        setShowEditor(true);
                        setRightTab("preview");
                      }}
                      onOpenFileLink={handleOpenFileLink}
                    />
                  )}
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-muted-foreground">No workspaces yet</p>
                <Button size="sm" onClick={() => handleCreateWorkspace("Default")}>
                  Create workspace
                </Button>
              </div>
            )}
          </ResizablePanel>

          {showEditor && (
            <>
              <ResizableHandle id="bitter-handle-editor" />
              <ResizablePanel
                id="bitter-panel-editor"
                order={3}
                defaultSize={28}
                minSize={20}
                maxSize={52}
                className="h-full min-h-0 overflow-hidden"
              >
                <motion.div
                  initial={{ opacity: 0, x: 14 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={springs.smooth}
                  className="h-full min-h-0"
                >
                  <RightPanel
                  activeTab={rightTab}
                  onTabChange={setRightTab}
                  onClose={() => setShowEditor(false)}
                  files={files}
                  selectedFilePath={selectedFilePath}
                  onSelectFile={setSelectedFilePath}
                  onSaveFile={handleSaveFile}
                  onDeleteFile={handleDeleteFile}
                  proposals={proposals}
                  activeProposalId={activeProposalId}
                  onSelectProposal={setActiveProposalId}
                  onProposalAction={handleProposalAction}
                  terminalEntries={terminalEntries}
                  onRunTerminalCommand={handleRunTerminalCommand}
                  onClearTerminal={handleClearTerminal}
                  runningCommand={runningCommand}
                  isDesktop={isDesktop}
                  terminalMode={terminalMode}
                    localCwd={localCwd}
                    workspaceId={activeWorkspaceId}
                    onAskAiSelection={handleAskAiSelection}
                    onRefreshFiles={() => {
                      void loadWorkspaceFiles(activeWorkspaceId);
                    }}
                    overviewModifiedFiles={sessionOverview.modifiedFiles}
                    overviewUploads={sessionOverview.uploads}
                    overviewSkillsUsed={sessionOverview.skillsUsed}
                    overviewSubagents={sessionOverview.subagents}
                    liveContextStats={liveContextStats}
                    liveIntelligenceEvents={liveIntelligenceEvents}
                    onQuickPrompt={(promptText) => {
                      setViewMode("chat");
                      void handleSendMessage(promptText);
                    }}
                    onInsertPrompt={(draft) => {
                      setViewMode("chat");
                      setExternalDraftInsert({ id: Date.now(), text: draft });
                    }}
                    activeUiReference={activeUiReference}
                    allUiReferences={allUiReferences}
                    onSelectUiReference={(nextItem) => setActiveUiReference(nextItem)}
                    onPickUiReferenceOption={(opt, idx, showcaseTitle) => {
                      const num = String(idx + 1).padStart(2, "0");
                      setViewMode("chat");
                      void handleSendMessage(
                        `Saya pilih referensi ${num} · ${opt.title} (${showcaseTitle}). Langsung lanjut terapkan.`
                      );
                    }}
                    onReviseUiReferenceOption={(opt, idx, showcaseTitle) => {
                      const num = String(idx + 1).padStart(2, "0");
                      setViewMode("chat");
                      setExternalDraftInsert({
                        id: Date.now(),
                        text: `> UI Reference ${num} · ${opt.title} (${showcaseTitle})\n\n`,
                      });
                    }}
                    onSelectOverviewFile={(filePath) => {
                      const matchedProp = proposals.find(
                        (p) => p.proposal.path === filePath
                      );
                      if (matchedProp) {
                        setActiveProposalId(matchedProp.proposal.id);
                        setRightTab("diff");
                      } else {
                        setSelectedFilePath(filePath);
                        setRightTab("files");
                      }
                    }}
                  />
                </motion.div>
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      </div>

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        conversations={conversations}
        workspaces={sortedWorkspaces}
        activeWorkspaceId={activeWorkspaceId}
        onSelectWorkspace={handleSelectWorkspace}
        onSelectInbox={() => setViewMode("inbox")}
        onSelectAgents={() => setViewMode("agents")}
        onSelectExplore={() => setViewMode("explore")}
        onNewChat={() => handleNewChat(activeWorkspaceId)}
        onSelectModelPreset={handleSelectModel}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSidebar={() => setShowSidebar((v) => !v)}
        onToggleEditor={() => setShowEditor((v) => !v)}
        onSelectConversation={handleSelectConversation}
      />

      {bootVisible && (
        <BitterLoadingScreen
          progress={bootProgress}
          statusText={bootStatus}
          leaving={bootLeaving}
        />
      )}
    </div>
  );
}
