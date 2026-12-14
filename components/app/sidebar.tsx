"use client";

import * as React from "react";
import { AnimatePresence, motion, useAnimate } from "motion/react";
import { arc } from "motion";
import {
  ChevronRight,
  Clock,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderSearch,
  Inbox,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { Separator } from "@/components/ui/separator";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DeleteWorkspaceDialog,
  WorkspaceSettingsDialog,
} from "@/components/app/workspace-settings-dialog";
import { openInExplorer, pickLocalFolder } from "@/lib/tauri";
import { TablerBlocksIcon, TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import { presets, press, springs, staggerDelay } from "@/lib/motion";
import type { ConversationData, ProfileData, WorkspaceData } from "@/lib/types";

interface SidebarProps {
  workspaces: WorkspaceData[];
  conversations: ConversationData[];
  activeWorkspaceId: string;
  activeConversationId: string | null;
  viewMode: "inbox" | "chat" | "explore" | "agents" | "automations";
  runningAgentsCount: number;
  unreadAgentsCount: number;
  activeAutomationsCount?: number;
  streamingConvId: string | null;
  profile: ProfileData;
  email: string | null;
  defaultLocalDir: string;
  onSelectInbox: () => void;
  onSelectAgents: () => void;
  onSelectAutomations: () => void;
  onSelectExplore: () => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onNewChat: (workspaceId?: string) => void;
  onRenameConversation: (conversationId: string, title: string) => Promise<void>;
  onDeleteConversation: (conversationId: string) => void;
  onCreateWorkspace: (name: string, localPath?: string | null) => Promise<void>;
  onUpdateWorkspace: (
    workspaceId: string,
    patch: { name?: string; local_path?: string | null; pinned?: boolean }
  ) => Promise<void>;
  onTogglePinWorkspace: (workspaceId: string) => void;
  onSelectWorkspaceFolder: (workspaceId: string) => Promise<void>;
  onDeleteWorkspace: (workspaceId: string) => Promise<void>;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  workspaces,
  conversations,
  activeWorkspaceId,
  activeConversationId,
  viewMode,
  runningAgentsCount,
  unreadAgentsCount,
  activeAutomationsCount = 0,
  streamingConvId,
  profile,
  email,
  defaultLocalDir,
  onSelectInbox,
  onSelectAgents,
  onSelectAutomations,
  onSelectExplore,
  onSelectWorkspace,
  onSelectConversation,
  onNewChat,
  onRenameConversation,
  onDeleteConversation,
  onCreateWorkspace,
  onUpdateWorkspace,
  onTogglePinWorkspace,
  onSelectWorkspaceFolder,
  onDeleteWorkspace,
  onOpenCommandPalette,
  onOpenSettings,
}: SidebarProps) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [wsDialogOpen, setWsDialogOpen] = React.useState(false);
  const [wsName, setWsName] = React.useState("");
  const [wsFolder, setWsFolder] = React.useState<string | null>(null);
  const [pickingCreateFolder, setPickingCreateFolder] = React.useState(false);
  const [creatingWs, setCreatingWs] = React.useState(false);
  const [settingsTarget, setSettingsTarget] = React.useState<WorkspaceData | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<WorkspaceData | null>(null);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");

  // Wingo UI BounceSidebar arc-hopping active dot across sidebar conversations
  const [bounceDotRef, animateBounceDot] = useAnimate<HTMLSpanElement>();
  const listContainerRef = React.useRef<HTMLDivElement | null>(null);
  const rowRefs = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const prevDotYRef = React.useRef<number | null>(null);
  const [dotVisible, setDotVisible] = React.useState(false);

  const selectedChatId = viewMode === "chat" ? activeConversationId : null;

  React.useEffect(() => {
    const dotEl = bounceDotRef.current;
    const containerEl = listContainerRef.current;
    if (!dotEl || !containerEl || !selectedChatId) {
      setDotVisible(false);
      prevDotYRef.current = null;
      return;
    }

    const rowEl = rowRefs.current.get(selectedChatId);
    if (!rowEl) {
      setDotVisible(false);
      return;
    }

    const updatePosition = (instant: boolean) => {
      const cRect = containerEl.getBoundingClientRect();
      const rRect = rowEl.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const toY = Math.round((rRect.top - cRect.top + rRect.height / 2 - 3) * dpr) / dpr;

      if (instant || prevDotYRef.current === null) {
        animateBounceDot(dotEl, { x: 0, y: toY }, { duration: 0 });
        prevDotYRef.current = toY;
        setDotVisible(true);
        return;
      }

      const delta = toY - prevDotYRef.current;
      prevDotYRef.current = toY;
      setDotVisible(true);
      if (Math.abs(delta) < 0.5) return;

      const distance = Math.abs(delta);
      const path = arc({
        strength: Math.min(0.8, 12 / distance),
        direction: delta > 0 ? "ccw" : "cw",
      });
      animateBounceDot(dotEl, { x: 0, y: toY }, { duration: 0.28, ease: "easeOut", path });
    };

    const raf = window.requestAnimationFrame(() => updatePosition(false));
    return () => window.cancelAnimationFrame(raf);
  }, [selectedChatId, expanded, conversations.length, animateBounceDot, bounceDotRef]);

  const toggleWorkspace = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const handleBrowseCreateFolder = async () => {
    setPickingCreateFolder(true);
    try {
      const picked = await pickLocalFolder(wsFolder || defaultLocalDir || undefined);
      if (picked) {
        setWsFolder(picked);
        if (!wsName.trim()) {
          const base = picked.split(/[\\/]/).filter(Boolean).pop();
          if (base) setWsName(base);
        }
      }
    } finally {
      setPickingCreateFolder(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedName =
      wsName.trim() ||
      wsFolder?.split(/[\\/]/).filter(Boolean).pop() ||
      "";
    if (!resolvedName || creatingWs) return;
    setCreatingWs(true);
    try {
      await onCreateWorkspace(resolvedName, wsFolder);
      setWsName("");
      setWsFolder(null);
      setWsDialogOpen(false);
    } finally {
      setCreatingWs(false);
    }
  };

  const commitRename = async (id: string) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next) return;
    await onRenameConversation(id, next);
  };

  const displayName = profile.name || email?.split("@")[0] || "User";
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground select-none">
      {/* Quick Search + Top Navigation */}
      <div className="space-y-2.5 p-3">
        <motion.button
          type="button"
          {...press}
          onClick={onOpenCommandPalette}
          className="flex h-8 w-full items-center justify-between rounded-lg border border-border bg-card/70 px-2.5 text-[13px] text-muted-foreground transition-colors duration-150 ease-[var(--motion-ease-out)] hover:border-control-border-hover hover:text-foreground"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="size-4 stroke-[1.5] text-muted-foreground" />
            <span>Search</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd className="h-4 min-w-4 px-1 text-[10px]">⌘</Kbd>
            <Kbd className="h-4 min-w-4 px-1 text-[10px]">K</Kbd>
          </span>
        </motion.button>

        <div className="space-y-1.5">
          <motion.button
            type="button"
            {...press}
            onClick={onSelectInbox}
            className={cn(
              "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 ease-[var(--motion-ease-out)]",
              viewMode === "inbox"
                ? "font-medium text-foreground"
                : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
            )}
          >
            {viewMode === "inbox" && (
              <motion.span
                layoutId="sidebar-active-row"
                transition={springs.snappy}
                className="surface-active absolute inset-0 rounded-lg border border-border"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <Inbox className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
              <span>Inbox</span>
            </span>
            {conversations.length > 0 && (
              <span className="relative z-10 font-mono text-xs tabular-nums text-muted-foreground">
                {conversations.length}
              </span>
            )}
          </motion.button>

          <motion.button
            type="button"
            {...press}
            onClick={onSelectAgents}
            className={cn(
              "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 ease-[var(--motion-ease-out)]",
              viewMode === "agents"
                ? "font-medium text-foreground"
                : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
            )}
          >
            {viewMode === "agents" && (
              <motion.span
                layoutId="sidebar-active-row"
                transition={springs.snappy}
                className="surface-active absolute inset-0 rounded-lg border border-border"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <TablerSubtaskIcon className="size-4 shrink-0 text-muted-foreground" />
              <span>Agents</span>
            </span>
            {runningAgentsCount > 0 ? (
              <span className="relative z-10 inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-foreground">
                <span className="size-1.5 animate-pulse rounded-full bg-positive" />
                {runningAgentsCount}
              </span>
            ) : unreadAgentsCount > 0 ? (
              <span className="relative z-10 font-mono text-xs tabular-nums text-foreground">
                {unreadAgentsCount}
              </span>
            ) : null}
          </motion.button>

          <motion.button
            type="button"
            {...press}
            onClick={onSelectAutomations}
            className={cn(
              "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 ease-[var(--motion-ease-out)]",
              viewMode === "automations"
                ? "font-medium text-foreground"
                : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
            )}
          >
            {viewMode === "automations" && (
              <motion.span
                layoutId="sidebar-active-row"
                transition={springs.snappy}
                className="surface-active absolute inset-0 rounded-lg border border-border"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <Clock className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
              <span>Automations</span>
            </span>
            {activeAutomationsCount > 0 && (
              <span className="relative z-10 font-mono text-xs tabular-nums text-muted-foreground">
                {activeAutomationsCount}
              </span>
            )}
          </motion.button>

          <motion.button
            type="button"
            {...press}
            onClick={onSelectExplore}
            className={cn(
              "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 ease-[var(--motion-ease-out)]",
              viewMode === "explore"
                ? "font-medium text-foreground"
                : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
            )}
          >
            {viewMode === "explore" && (
              <motion.span
                layoutId="sidebar-active-row"
                transition={springs.snappy}
                className="surface-active absolute inset-0 rounded-lg border border-border"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <TablerBlocksIcon className="size-4 shrink-0 text-muted-foreground" />
              <span>Extensions</span>
            </span>
          </motion.button>

          <motion.button
            type="button"
            {...press}
            onClick={() => onNewChat(activeWorkspaceId)}
            className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] text-text-secondary transition-colors duration-150 ease-[var(--motion-ease-out)] hover:bg-secondary/50 hover:text-foreground"
          >
            <Plus className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
            <span>Start conversation</span>
          </motion.button>
        </div>
      </div>

      <Separator />

      {/* Section Header: 24px visual separation via padding, 8px below */}
      <div className="flex items-center justify-between px-3.5 pt-5 pb-2">
        <span className="text-xs font-normal text-muted-foreground">Workspaces</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="New workspace"
          onClick={() => setWsDialogOpen(true)}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>

      <SmoothScrollArea className="px-3">
        <div ref={listContainerRef} className="relative space-y-3 pb-4">
          {/* Wingo UI BounceSidebar arc-hopping active dot */}
          <span
            ref={bounceDotRef}
            aria-hidden
            style={{ opacity: dotVisible ? 1 : 0 }}
            className="pointer-events-none absolute top-0 left-1.5 z-20 size-[6px] rounded-full bg-foreground transition-opacity duration-150"
          />

          {workspaces.map((ws) => {
            const isOpen = expanded[ws.id] ?? true;
            const isActiveWs = ws.id === activeWorkspaceId;
            const wsChats = conversations.filter((c) => c.workspace_id === ws.id);

            return (
              <div key={ws.id} className="space-y-0.5">
                <div
                  className={cn(
                    "group flex h-8 items-center justify-between rounded-lg px-2 text-[13px] transition-colors duration-150",
                    isActiveWs
                      ? "text-foreground"
                      : "text-text-secondary hover:bg-secondary/40 hover:text-foreground"
                  )}
                >
                  <button
                    type="button"
                    title={ws.local_path ? `${ws.name} — ${ws.local_path}` : ws.name}
                    onClick={() => {
                      onSelectWorkspace(ws.id);
                      toggleWorkspace(ws.id);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3.5 shrink-0 stroke-[1.5] text-muted-foreground transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)]",
                        isOpen && "rotate-90"
                      )}
                    />
                    <Folder
                      className={cn(
                        "size-4 shrink-0 stroke-[1.5] transition-colors duration-150",
                        isActiveWs ? "text-foreground/85" : "text-muted-foreground"
                      )}
                    />
                    <span className="truncate">{ws.name}</span>
                    {ws.pinned && (
                      <Pin className="size-3 shrink-0 stroke-[1.5] text-muted-foreground" />
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`New conversation in ${ws.name}`}
                      title="New conversation"
                      onClick={() => onNewChat(ws.id)}
                    >
                      <Plus className="size-3.5" />
                    </Button>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Workspace options for ${ws.name}`}
                          title="Workspace options"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <MoreHorizontal className="size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuItem onSelect={() => onTogglePinWorkspace(ws.id)}>
                          {ws.pinned ? (
                            <>
                              <PinOff className="size-3.5" />
                              <span>Unpin workspace</span>
                            </>
                          ) : (
                            <>
                              <Pin className="size-3.5" />
                              <span>Pin to top</span>
                            </>
                          )}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            onSelectWorkspaceFolder(ws.id).catch(() => {});
                          }}
                        >
                          <FolderSearch className="size-3.5" />
                          <span>Select folder...</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            openInExplorer(ws.local_path || defaultLocalDir).catch(() => {});
                          }}
                        >
                          <ExternalLink className="size-3.5" />
                          <span>Open in Explorer</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            window.requestAnimationFrame(() => setSettingsTarget(ws));
                          }}
                        >
                          <SlidersHorizontal className="size-3.5" />
                          <span>Workspace settings</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => {
                            window.requestAnimationFrame(() => setDeleteTarget(ws));
                          }}
                        >
                          <Trash2 className="size-3.5" />
                          <span>Delete workspace</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      {...presets.collapse}
                      className="overflow-hidden"
                    >
                      <div className="space-y-0.5 pt-0.5 pl-4">
                        {wsChats.length === 0 ? (
                          <div className="flex h-7 items-center px-2.5 text-xs text-muted-foreground">
                            No conversations yet
                          </div>
                        ) : (
                          wsChats.map((conv, chatIdx) => {
                            const isSelected =
                              viewMode === "chat" && activeConversationId === conv.id;
                            const isRunning = streamingConvId === conv.id;
                            const isRenaming = renamingId === conv.id;

                            return (
                              <motion.div
                                key={conv.id}
                                ref={(el) => {
                                  if (el) rowRefs.current.set(conv.id, el);
                                  else rowRefs.current.delete(conv.id);
                                }}
                                layout="position"
                                initial={{ opacity: 0, x: -4 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{
                                  ...springs.smooth,
                                  delay: staggerDelay(chatIdx, 0.02, 0.18),
                                }}
                                className={cn(
                                  "group relative flex h-8 items-center justify-between rounded-lg px-2.5 text-[13px] transition-colors duration-150",
                                  isSelected
                                    ? "font-medium text-foreground"
                                    : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
                                )}
                              >
                                {isSelected && (
                                  <motion.span
                                    layoutId="sidebar-active-row"
                                    transition={springs.snappy}
                                    className="surface-active absolute inset-0 rounded-lg border border-border"
                                  />
                                )}

                                {isRenaming ? (
                                  <input
                                    autoFocus
                                    data-bare-focus="true"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    onBlur={() => commitRename(conv.id)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        commitRename(conv.id);
                                      } else if (e.key === "Escape") {
                                        setRenamingId(null);
                                      }
                                    }}
                                    className="relative z-10 h-6 w-full rounded-sm border border-foreground/25 bg-background px-1.5 text-xs text-foreground"
                                  />
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => onSelectConversation(conv.id)}
                                      onDoubleClick={() => {
                                        setRenamingId(conv.id);
                                        setRenameDraft(conv.title);
                                      }}
                                      className="relative z-10 flex min-w-0 flex-1 items-center gap-2 text-left"
                                    >
                                      <MessageSquare className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                                      <span className="truncate">{conv.title}</span>
                                    </button>

                                    <div className="relative z-10 ml-1 flex items-center gap-1">
                                      {(isRunning || isSelected) && (
                                        <span
                                          className={cn(
                                            "size-1.5 rounded-full bg-espresso group-hover:hidden",
                                            isRunning && "animate-pulse"
                                          )}
                                        />
                                      )}
                                      <button
                                        type="button"
                                        aria-label={`Rename ${conv.title}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setRenamingId(conv.id);
                                          setRenameDraft(conv.title);
                                        }}
                                        className="hidden rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground group-hover:inline-flex focus-visible:inline-flex"
                                      >
                                        <Pencil className="size-3 stroke-[1.5]" />
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={`Delete ${conv.title}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onDeleteConversation(conv.id);
                                        }}
                                        className="hidden rounded-sm p-1 text-muted-foreground transition-colors hover:text-destructive group-hover:inline-flex focus-visible:inline-flex"
                                      >
                                        <Trash2 className="size-3 stroke-[1.5]" />
                                      </button>
                                    </div>
                                  </>
                                )}
                              </motion.div>
                            );
                          })
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </SmoothScrollArea>

      <Separator />

      {/* Footer controls */}
      <div className="p-3">
        <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
          <Avatar className="size-7 shrink-0 border border-border">
            {profile.avatar_url && <AvatarImage src={profile.avatar_url} alt={displayName} />}
            <AvatarFallback className="bg-secondary text-[10px] font-medium text-text-secondary">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-foreground">{displayName}</p>
            {email && (
              <p className="truncate text-[11px] text-muted-foreground">{email}</p>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Settings"
            title="Settings (⌘,)"
            onClick={onOpenSettings}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <Settings className="size-4 stroke-[1.5]" />
          </Button>
        </div>
      </div>

      <Dialog
        open={wsDialogOpen}
        onOpenChange={(open) => {
          setWsDialogOpen(open);
          if (!open) {
            setWsName("");
            setWsFolder(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>New workspace</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateWorkspace} className="min-w-0 space-y-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="new-ws-name" className="text-xs font-normal text-muted-foreground">
                Workspace name
              </Label>
              <Input
                id="new-ws-name"
                autoFocus
                placeholder="Workspace name"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                className="w-full"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label className="text-xs font-normal text-muted-foreground">
                Local folder (optional)
              </Label>
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-9 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg border border-border bg-background/60 px-2.5">
                  <FolderOpen className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                  <span
                    className="block min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                    title={wsFolder || defaultLocalDir || "Default (Downloads)"}
                  >
                    {wsFolder || "Default (Downloads)"}
                  </span>
                  {wsFolder && (
                    <button
                      type="button"
                      aria-label="Clear folder"
                      onClick={() => setWsFolder(null)}
                      className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0"
                  disabled={pickingCreateFolder}
                  onClick={handleBrowseCreateFolder}
                >
                  {pickingCreateFolder ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FolderSearch className="size-3.5" />
                  )}
                  <span>Select folder</span>
                </Button>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setWsDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={(!wsName.trim() && !wsFolder) || creatingWs}
              >
                {creatingWs && <Loader2 className="size-3.5 animate-spin" />}
                <span>Create</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <WorkspaceSettingsDialog
        workspace={settingsTarget}
        open={Boolean(settingsTarget)}
        onOpenChange={(open) => {
          if (!open) setSettingsTarget(null);
        }}
        defaultLocalDir={defaultLocalDir}
        onSave={async (id, patch) => {
          await onUpdateWorkspace(id, patch);
        }}
        onRequestDelete={(ws) => setDeleteTarget(ws)}
      />

      <DeleteWorkspaceDialog
        workspace={deleteTarget}
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        onConfirmDelete={onDeleteWorkspace}
      />
    </aside>
  );
}
