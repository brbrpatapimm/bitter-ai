"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Clock, Inbox, Plus, Search, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DeleteWorkspaceDialog,
  WorkspaceSettingsDialog,
} from "@/components/app/workspace-settings-dialog";
import { SidebarWorkspaceTree } from "@/components/app/sidebar/workspace-tree";
import { NewWorkspaceDialog } from "@/components/app/sidebar/new-workspace-dialog";
import { TablerBlocksIcon, TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import { press, springs } from "@/lib/motion";
import { useKeybindLabels } from "@/lib/use-keybinds";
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
  streamingConvIds?: string[];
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

function SidebarNavButton({
  active,
  onClick,
  icon,
  label,
  badge,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: React.ReactNode;
}) {
  return (
    <motion.button
      type="button"
      {...press}
      onClick={onClick}
      className={cn(
        "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 ease-[var(--motion-ease-out)]",
        active
          ? "font-medium text-foreground"
          : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
      )}
    >
      {active && (
        <motion.span
          layoutId="sidebar-active-row"
          transition={springs.snappy}
          className="surface-active absolute inset-0 rounded-lg border border-border"
        />
      )}
      <span className="relative z-10 inline-flex items-center gap-2">
        {icon}
        <span>{label}</span>
      </span>
      {badge}
    </motion.button>
  );
}

export const Sidebar = React.memo(function Sidebar(props: SidebarProps) {
  const {
    workspaces, conversations, activeWorkspaceId, activeConversationId, viewMode,
    runningAgentsCount, unreadAgentsCount, activeAutomationsCount = 0,
    streamingConvId, streamingConvIds, profile, email, defaultLocalDir,
    onSelectInbox, onSelectAgents, onSelectAutomations, onSelectExplore,
    onSelectWorkspace, onSelectConversation, onNewChat, onRenameConversation,
    onDeleteConversation, onCreateWorkspace, onUpdateWorkspace, onTogglePinWorkspace,
    onSelectWorkspaceFolder, onDeleteWorkspace, onOpenCommandPalette, onOpenSettings,
  } = props;
  const [wsDialogOpen, setWsDialogOpen] = React.useState(false);
  const [settingsTarget, setSettingsTarget] = React.useState<WorkspaceData | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<WorkspaceData | null>(null);
  const { getTokens, getLabel } = useKeybindLabels();
  const cmdTokens = getTokens("commandPalette");
  const cmdLabel = getLabel("commandPalette");

  const displayName = profile.name || email?.split("@")[0] || "User";
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <aside className="bitter-surface-card flex h-full min-h-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground select-none">
      <div className="space-y-2.5 p-3">
        <motion.button
          type="button"
          {...press}
          onClick={onOpenCommandPalette}
          title={cmdLabel ? `Command Palette (${cmdLabel})` : "Command Palette"}
          className="flex h-8 w-full items-center justify-between rounded-lg border border-border bg-card/70 px-2.5 text-[13px] text-muted-foreground transition-colors duration-150 ease-[var(--motion-ease-out)] hover:border-control-border-hover hover:text-foreground"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="size-4 stroke-[1.5] text-muted-foreground" />
            <span>Search</span>
          </span>
          {cmdTokens.length > 0 && (
            <span className="inline-flex items-center gap-1">
              {cmdTokens.map((tok) => (
                <Kbd key={tok} className="h-4 min-w-4 px-1 text-[10px]">
                  {tok}
                </Kbd>
              ))}
            </span>
          )}
        </motion.button>

        <div className="space-y-1.5">
          <SidebarNavButton
            active={viewMode === "inbox"}
            onClick={onSelectInbox}
            icon={<Inbox className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />}
            label="Inbox"
            badge={
              conversations.length > 0 ? (
                <span className="relative z-10 font-mono text-xs tabular-nums text-muted-foreground">
                  {conversations.length}
                </span>
              ) : null
            }
          />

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
              <span>Agent Hub</span>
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

          <SidebarNavButton
            active={viewMode === "automations"}
            onClick={onSelectAutomations}
            icon={<Clock className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />}
            label="Automations"
            badge={
              activeAutomationsCount > 0 ? (
                <span className="relative z-10 font-mono text-xs tabular-nums text-muted-foreground">
                  {activeAutomationsCount}
                </span>
              ) : null
            }
          />

          <SidebarNavButton
            active={viewMode === "explore"}
            onClick={onSelectExplore}
            icon={<TablerBlocksIcon className="size-4 shrink-0 text-muted-foreground" />}
            label="Extensions"
          />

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

      <SidebarWorkspaceTree
        workspaces={workspaces}
        conversations={conversations}
        activeWorkspaceId={activeWorkspaceId}
        activeConversationId={activeConversationId}
        viewMode={viewMode}
        streamingConvId={streamingConvId}
        streamingConvIds={streamingConvIds}
        defaultLocalDir={defaultLocalDir}
        onSelectWorkspace={onSelectWorkspace}
        onSelectConversation={onSelectConversation}
        onNewChat={onNewChat}
        onRenameConversation={onRenameConversation}
        onDeleteConversation={onDeleteConversation}
        onTogglePinWorkspace={onTogglePinWorkspace}
        onSelectWorkspaceFolder={onSelectWorkspaceFolder}
        onOpenSettingsTarget={setSettingsTarget}
        onOpenDeleteTarget={setDeleteTarget}
      />

      <Separator />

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
            {email && <p className="truncate text-[11px] text-muted-foreground">{email}</p>}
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

      <NewWorkspaceDialog
        open={wsDialogOpen}
        onOpenChange={setWsDialogOpen}
        defaultLocalDir={defaultLocalDir}
        onCreateWorkspace={onCreateWorkspace}
      />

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
});
