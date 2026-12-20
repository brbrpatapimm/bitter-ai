"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronRight,
  ExternalLink,
  Folder,
  FolderSearch,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openInExplorer } from "@/lib/tauri";
import { presets, springs, staggerDelay } from "@/lib/motion";
import type { ConversationData, WorkspaceData } from "@/lib/types";

interface SidebarWorkspaceTreeProps {
  workspaces: WorkspaceData[];
  conversations: ConversationData[];
  activeWorkspaceId: string;
  activeConversationId: string | null;
  viewMode: "inbox" | "chat" | "explore" | "agents" | "automations";
  streamingConvId: string | null;
  streamingConvIds?: string[];
  defaultLocalDir: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onNewChat: (workspaceId?: string) => void;
  onRenameConversation: (conversationId: string, title: string) => Promise<void>;
  onDeleteConversation: (conversationId: string) => void;
  onTogglePinWorkspace: (workspaceId: string) => void;
  onSelectWorkspaceFolder: (workspaceId: string) => Promise<void>;
  onOpenSettingsTarget: (ws: WorkspaceData) => void;
  onOpenDeleteTarget: (ws: WorkspaceData) => void;
}

export function SidebarWorkspaceTree({
  workspaces,
  conversations,
  activeWorkspaceId,
  activeConversationId,
  viewMode,
  streamingConvId,
  streamingConvIds,
  defaultLocalDir,
  onSelectWorkspace,
  onSelectConversation,
  onNewChat,
  onRenameConversation,
  onDeleteConversation,
  onTogglePinWorkspace,
  onSelectWorkspaceFolder,
  onOpenSettingsTarget,
  onOpenDeleteTarget,
}: SidebarWorkspaceTreeProps) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");

  const toggleWorkspace = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const commitRename = async (id: string) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next) return;
    await onRenameConversation(id, next);
  };

  return (
    <SmoothScrollArea className="px-3">
      <div className="relative space-y-3 pb-4">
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
                      <DropdownMenuItem onSelect={() => { onSelectWorkspaceFolder(ws.id).catch(() => {}); }}>
                        <FolderSearch className="size-3.5" />
                        <span>Select folder...</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { openInExplorer(ws.local_path || defaultLocalDir).catch(() => {}); }}>
                        <ExternalLink className="size-3.5" />
                        <span>Open in Explorer</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { window.requestAnimationFrame(() => onOpenSettingsTarget(ws)); }}>
                        <SlidersHorizontal className="size-3.5" />
                        <span>Workspace settings</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => { window.requestAnimationFrame(() => onOpenDeleteTarget(ws)); }}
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
                  <motion.div {...presets.collapse} className="overflow-hidden">
                    <div className="space-y-0.5 pt-0.5 pl-4">
                      {wsChats.length === 0 ? (
                        <div className="flex h-7 items-center px-2.5 text-xs text-muted-foreground">
                          No conversations yet
                        </div>
                      ) : (
                        wsChats.map((conv, chatIdx) => {
                          const isSelected = viewMode === "chat" && activeConversationId === conv.id;
                          const isRunning = streamingConvIds
                            ? streamingConvIds.includes(conv.id)
                            : streamingConvId === conv.id;
                          const isRenaming = renamingId === conv.id;

                          return (
                            <motion.div
                              key={conv.id}
                              initial={{ opacity: 0, x: -4 }}
                              animate={{ opacity: 1, x: 0 }}
                              transition={{ ...springs.smooth, delay: staggerDelay(chatIdx, 0.02, 0.18) }}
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
                                    {isRunning && (
                                      <Loader2 className="size-3 animate-spin text-muted-foreground group-hover:hidden" />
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
  );
}
