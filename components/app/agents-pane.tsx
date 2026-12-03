"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  FileDiff,
  FolderOpen,
  GitBranch,
  GitMerge,
  Loader2,
  Play,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardSectionHeading } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { press, springs, staggerDelay } from "@/lib/motion";
import type {
  BackgroundAgentSession,
  ConversationData,
  WorkspaceData,
} from "@/lib/types";

interface AgentsPaneProps {
  sessions: BackgroundAgentSession[];
  workspaces: WorkspaceData[];
  activeWorkspaceId: string;
  conversations: ConversationData[];
  onLaunchBackgroundAgent: (
    workspaceId: string,
    prompt: string,
    useWorktree?: boolean
  ) => void;
  onOpenSession: (session: BackgroundAgentSession) => void;
  onStopSession: (key: string) => void;
  onDismissSession: (key: string) => void;
  onMergeWorktree?: (key: string) => Promise<void>;
  onDiscardWorktree?: (key: string) => Promise<void>;
  onSelectConversation: (conversationId: string) => void;
}

type AgentFilter = "all" | "running" | "completed";

function formatElapsed(startedAt: number, finishedAt?: number, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.floor(((finishedAt ?? nowMs) - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

export function AgentsPane({
  sessions,
  workspaces,
  activeWorkspaceId,
  conversations,
  onLaunchBackgroundAgent,
  onOpenSession,
  onStopSession,
  onDismissSession,
  onMergeWorktree,
  onDiscardWorktree,
  onSelectConversation,
}: AgentsPaneProps) {
  const [filter, setFilter] = React.useState<AgentFilter>("all");
  const [launchWsId, setLaunchWsId] = React.useState<string>(activeWorkspaceId);
  const [launchPrompt, setLaunchPrompt] = React.useState("");
  const [useWorktree, setUseWorktree] = React.useState(true);
  const [expandedDiffKey, setExpandedDiffKey] = React.useState<string | null>(null);
  const [mergingKey, setMergingKey] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    setLaunchWsId(activeWorkspaceId);
  }, [activeWorkspaceId]);

  const runningCount = sessions.filter(
    (s) => s.status === "running" || s.status === "queued"
  ).length;

  React.useEffect(() => {
    if (runningCount === 0) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [runningCount]);

  const filteredSessions = React.useMemo(() => {
    const rank = (st: BackgroundAgentSession["status"]) =>
      st === "running" ? 0 : st === "queued" ? 1 : 2;
    const sorted = [...sessions].sort((a, b) => {
      if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status);
      return b.updatedAt - a.updatedAt;
    });
    if (filter === "running") {
      return sorted.filter((s) => s.status === "running" || s.status === "queued");
    }
    if (filter === "completed") {
      return sorted.filter((s) => s.status !== "running" && s.status !== "queued");
    }
    return sorted;
  }, [sessions, filter]);

  const handleLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = launchPrompt.trim();
    if (!clean) return;
    onLaunchBackgroundAgent(launchWsId || activeWorkspaceId, clean, useWorktree);
    setLaunchPrompt("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <SmoothScrollArea className="flex-1">
        <div className="mx-auto w-full max-w-[920px] px-6 py-8 md:px-10">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-card">
                <TablerSubtaskIcon className="size-4 text-foreground" />
              </div>
              <div>
                <h1 className="text-xl font-semibold tracking-[-0.015em] text-foreground">
                  Agents
                </h1>
                <p className="max-w-[65ch] text-xs text-muted-foreground">
                  Run autonomous background sessions and parallel sub-agents simultaneously.
                </p>
              </div>
            </div>

            <div className="inline-flex rounded-lg border border-input bg-card p-1 text-xs">
              {(
                [
                  { id: "all", label: `All (${sessions.length})` },
                  { id: "running", label: `Running (${runningCount})` },
                  {
                    id: "completed",
                    label: `Finished (${sessions.length - runningCount})`,
                  },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <motion.button
                    key={tab.id}
                    type="button"
                    {...press}
                    onClick={() => setFilter(tab.id)}
                    className={cn(
                      "relative min-h-9 rounded-md px-3 py-1 transition-colors duration-150",
                      active
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="agents-filter-pill"
                        transition={springs.snappy}
                        className="surface-active absolute inset-0 rounded-md"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          {/* Launch Background Agent Composer */}
          <Card className="mt-5 p-4">
            <form onSubmit={handleLaunch}>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  Dispatch persistent background agent (max 3 parallel)
                </span>
                <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    onChange={(e) => setUseWorktree(e.target.checked)}
                    className="size-4 accent-foreground"
                  />
                  <GitBranch className="size-3.5" />
                  <span>Isolate in Git Worktree</span>
                </label>
              </div>

              <div className="flex flex-col gap-2.5 sm:flex-row">
                <Select
                  value={launchWsId || activeWorkspaceId}
                  onValueChange={setLaunchWsId}
                >
                  <SelectTrigger className="w-full text-xs sm:w-44">
                    <FolderOpen className="mr-1.5 size-4 shrink-0 text-muted-foreground" />
                    <SelectValue placeholder="Workspace" />
                  </SelectTrigger>
                  <SelectContent>
                    {workspaces.map((ws) => (
                      <SelectItem key={ws.id} value={ws.id} className="text-xs">
                        {ws.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <input
                  data-bare-focus="true"
                  value={launchPrompt}
                  onChange={(e) => setLaunchPrompt(e.target.value)}
                  placeholder="Describe task..."
                  className="h-11 flex-1 rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                />

                <Button
                  type="submit"
                  disabled={!launchPrompt.trim()}
                  className="shrink-0 gap-1.5 text-xs"
                >
                  <Play className="size-4" />
                  <span>Run in background</span>
                </Button>
              </div>
            </form>
          </Card>

          {/* Active & Recent Background Agent Sessions */}
          <div className="mt-6 space-y-3">
            <CardSectionHeading>Background Agent Sessions</CardSectionHeading>

            {filteredSessions.length === 0 ? (
              <Card className="px-6 py-12 text-center">
                <TablerSubtaskIcon className="mx-auto size-6 text-muted-foreground" />
                <p className="mt-3 text-sm font-medium text-foreground">
                  {filter === "running"
                    ? "No agents currently running"
                    : "No background agent runs yet"}
                </p>
                <p className="mx-auto mt-1 max-w-[65ch] text-xs leading-relaxed text-muted-foreground">
                  Launch a background task above, or switch away from any active chat — Bitter AI keeps running sessions and reports progress here.
                </p>
              </Card>
            ) : (
              <div className="space-y-2.5">
                <AnimatePresence initial={false}>
                  {filteredSessions.map((session, idx) => (
                    <motion.div
                      key={session.key}
                      layout="position"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.98 }}
                      transition={{
                        ...springs.smooth,
                        delay: staggerDelay(idx, 0.02, 0.16),
                      }}
                      className="rounded-xl border border-border bg-card p-4 transition-colors hover:border-control-border-hover"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {session.status === "running" ? (
                              <Loader2 className="size-3.5 shrink-0 animate-spin text-foreground" />
                            ) : session.status === "queued" ? (
                              <Clock className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : session.status === "error" ? (
                              <AlertCircle className="size-3.5 shrink-0 text-destructive" />
                            ) : session.status === "stopped" ? (
                              <X className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <CheckCircle2 className="size-3.5 shrink-0 text-positive" />
                            )}

                            <span className="truncate text-[13.5px] font-medium text-foreground">
                              {session.title}
                            </span>

                            <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                              {session.workspaceName}
                            </Badge>

                            {session.status === "queued" && (
                              <Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
                                Queued
                              </Badge>
                            )}

                            {session.worktreeBranch && session.worktreeState === "active" && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-[10px] text-foreground">
                                <GitBranch className="size-2.5 text-muted-foreground" />
                                {session.worktreeBranch}
                              </span>
                            )}

                            {session.worktreeState === "merged" && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 font-mono text-[10px] text-foreground">
                                Merged
                              </span>
                            )}

                            {session.modelUsed && (
                              <span className="font-mono text-[10.5px] text-muted-foreground">
                                {session.modelUsed}
                              </span>
                            )}

                            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                              {formatElapsed(session.startedAt, session.finishedAt, nowMs)}
                            </span>

                            {session.unread &&
                              session.status !== "running" &&
                              session.status !== "queued" && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                                  New
                                </span>
                              )}
                          </div>

                          {(session.status === "running" || session.status === "queued") &&
                            session.latestStep && (
                              <div className="flex items-center gap-1.5 text-[11.5px] text-foreground/85">
                                <span className="size-1.5 animate-pulse rounded-full bg-positive" />
                                <span className="truncate">{session.latestStep}</span>
                              </div>
                            )}

                          {session.error ? (
                            <p className="text-xs text-destructive">{session.error}</p>
                          ) : session.preview ? (
                            <p className="line-clamp-2 text-xs leading-relaxed text-text-secondary">
                              {session.preview}
                            </p>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              {session.status === "queued"
                                ? "Waiting for an available parallel slot (max 3)..."
                                : session.status === "running"
                                  ? "Agent is working autonomously in background..."
                                  : "Completed."}
                            </p>
                          )}

                          {/* Isolated Worktree Review Diff & 1-Click Merge Controls */}
                          {session.worktreeState === "active" &&
                            session.status === "completed" &&
                            (session.changedFiles?.length ?? 0) > 0 && (
                              <div className="space-y-2 pt-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() =>
                                      setExpandedDiffKey((prev) =>
                                        prev === session.key ? null : session.key
                                      )
                                    }
                                    className="h-7 gap-1 px-2.5 text-[11px]"
                                  >
                                    <FileDiff className="size-3" />
                                    <span>
                                      {expandedDiffKey === session.key
                                        ? "Hide diff"
                                        : `Review diff (${session.changedFiles?.length ?? 0} files)`}
                                    </span>
                                  </Button>
                                  {onMergeWorktree && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      disabled={mergingKey === session.key}
                                      onClick={async () => {
                                        setMergingKey(session.key);
                                        try {
                                          await onMergeWorktree(session.key);
                                        } finally {
                                          setMergingKey(null);
                                        }
                                      }}
                                      className="h-7 gap-1 px-2.5 text-[11px]"
                                    >
                                      {mergingKey === session.key ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <GitMerge className="size-3" />
                                      )}
                                      <span>Merge into workspace</span>
                                    </Button>
                                  )}
                                  {onDiscardWorktree && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => void onDiscardWorktree(session.key)}
                                      className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                    >
                                      Discard
                                    </Button>
                                  )}
                                </div>

                                {expandedDiffKey === session.key && session.diffPreview && (
                                  <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                                    {session.diffPreview}
                                  </pre>
                                )}
                              </div>
                            )}

                          {/* Expandable full report for non-worktree / research background jobs */}
                          {session.fullOutput &&
                            session.status === "completed" &&
                            session.worktreeState !== "active" && (
                              <div className="pt-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDiffKey((prev) =>
                                      prev === session.key ? null : session.key
                                    )
                                  }
                                  className="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                                >
                                  {expandedDiffKey === session.key
                                    ? "Hide full report"
                                    : "View full report"}
                                </button>
                                {expandedDiffKey === session.key && (
                                  <div className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-foreground/90">
                                    {session.fullOutput}
                                  </div>
                                )}
                              </div>
                            )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {(session.status === "running" || session.status === "queued") && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => onStopSession(session.key)}
                              className="h-7 gap-1 px-2 text-xs"
                            >
                              <Square className="size-3 fill-current" />
                              <span>Stop</span>
                            </Button>
                          )}

                          {session.conversationId && (
                            <Button
                              type="button"
                              size="xs"
                              variant="secondary"
                              onClick={() => onOpenSession(session)}
                              className="h-7 gap-1 px-2.5 text-xs"
                            >
                              <span>Open</span>
                              <ArrowUpRight className="size-3" />
                            </Button>
                          )}

                          {session.status !== "running" && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label="Dismiss session"
                              onClick={() => onDismissSession(session.key)}
                              className="text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>

          {/* Quick Resume Recent Conversations */}
          {conversations.length > 0 && (
            <div className="mt-7 space-y-2">
              <h2 className="text-xs font-medium text-muted-foreground">
                Recent Sessions
              </h2>
              <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
                {conversations.slice(0, 5).map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-secondary/40"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {conv.title}
                      </div>
                      {conv.last_message_preview && (
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {conv.last_message_preview}
                        </div>
                      )}
                    </div>
                    <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </SmoothScrollArea>
    </div>
  );
}
