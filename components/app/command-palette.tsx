"use client";

import * as React from "react";
import {
  Check,
  Cpu,
  Folder,
  Inbox,
  MessageSquare,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
  Settings,
} from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { TablerBlocksIcon, TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import type { ConversationData, WorkspaceData } from "@/lib/types";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversations: ConversationData[];
  workspaces: WorkspaceData[];
  activeWorkspaceId: string;
  onSelectWorkspace: (id: string) => void;
  onSelectInbox: () => void;
  onSelectAgents: () => void;
  onSelectExplore: () => void;
  onNewChat: () => void;
  onSelectModelPreset: (preset: string) => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onToggleEditor: () => void;
  onSelectConversation: (id: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  conversations,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onSelectInbox,
  onSelectAgents,
  onSelectExplore,
  onNewChat,
  onSelectModelPreset,
  onOpenSettings,
  onToggleSidebar,
  onToggleEditor,
  onSelectConversation,
}: CommandPaletteProps) {
  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Search..." />
      <CommandList>
        <CommandEmpty>No results found</CommandEmpty>

        <CommandGroup heading="Navigation">
          <CommandItem onSelect={() => run(onNewChat)}>
            <MessageSquarePlus />
            <span>Start conversation</span>
          </CommandItem>
          <CommandItem onSelect={() => run(onSelectInbox)}>
            <Inbox />
            <span>Open Inbox</span>
          </CommandItem>
          <CommandItem onSelect={() => run(onSelectAgents)}>
            <TablerSubtaskIcon className="size-4" />
            <span>Open Agents (Background Sessions)</span>
          </CommandItem>
          <CommandItem onSelect={() => run(onSelectExplore)}>
            <TablerBlocksIcon className="size-4" />
            <span>Open Extensions (Skills, MCP &amp; Marketplace)</span>
          </CommandItem>
          <CommandItem onSelect={() => run(onToggleSidebar)}>
            <PanelLeft />
            <span>Toggle sidebar</span>
            <CommandShortcut>
              <Kbd>⌘</Kbd>
              <Kbd>B</Kbd>
            </CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(onToggleEditor)}>
            <PanelRight />
            <span>Toggle editor &amp; terminal</span>
            <CommandShortcut>
              <Kbd>⌘</Kbd>
              <Kbd>J</Kbd>
            </CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(onOpenSettings)}>
            <Settings />
            <span>Settings</span>
            <CommandShortcut>
              <Kbd>⌘</Kbd>
              <Kbd>,</Kbd>
            </CommandShortcut>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Model presets">
          <CommandItem onSelect={() => run(() => onSelectModelPreset("smartest"))}>
            <Cpu />
            <span>Smartest</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onSelectModelPreset("balanced"))}>
            <Cpu />
            <span>Balanced</span>
          </CommandItem>
        </CommandGroup>

        {workspaces.length > 1 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Workspaces">
              {workspaces.map((ws) => (
                <CommandItem
                  key={ws.id}
                  onSelect={() => run(() => onSelectWorkspace(ws.id))}
                >
                  <Folder />
                  <span className="truncate">{ws.name}</span>
                  {ws.id === activeWorkspaceId && (
                    <CommandShortcut>
                      <Check className="size-3.5 text-espresso" />
                    </CommandShortcut>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {conversations.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Recent conversations">
              {conversations.slice(0, 8).map((c) => (
                <CommandItem
                  key={c.id}
                  onSelect={() => run(() => onSelectConversation(c.id))}
                >
                  <MessageSquare />
                  <span className="truncate">{c.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
