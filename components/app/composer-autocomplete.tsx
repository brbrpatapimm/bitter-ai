"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  FileCode2,
  Folder,
  GitBranch,
  Minimize2,
  MousePointerClick,
  RotateCcw,
  Sparkles,
  Stethoscope,
  Trash2,
  Wrench,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { springs } from "@/lib/motion";

export interface SlashCommandItem {
  id: string;
  command: string; // without leading slash, e.g. "compact", "plan", "react-best-practices"
  title: string;
  description: string;
  category: "built-in" | "skill";
  badge?: string;
  immediate?: boolean; // runs immediately when selected without trailing args
}

export interface MentionFileItem {
  path: string;
  name: string;
  kind: "file" | "dir";
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: "cmd-compact",
    command: "compact",
    title: "/compact",
    description: "Summarize & compact current conversation to free context window",
    category: "built-in",
    badge: "Context",
    immediate: true,
  },
  {
    id: "cmd-clear",
    command: "clear",
    title: "/clear",
    description: "Clear messages in the current conversation and start fresh",
    category: "built-in",
    badge: "Context",
    immediate: true,
  },
  {
    id: "cmd-fork",
    command: "fork",
    title: "/fork",
    description: "Branch this conversation into an independent forked copy",
    category: "built-in",
    badge: "Session",
    immediate: true,
  },
  {
    id: "cmd-compact",
    command: "compact",
    title: "/compact",
    description: "Compress long session context into a structured 6-section summary + Dead-End Ledger",
    category: "built-in",
    badge: "Context",
    immediate: false,
  },
  {
    id: "cmd-plan",
    command: "plan",
    title: "/plan",
    description: "Review a clear, step-by-step plan before any files are changed",
    category: "built-in",
    badge: "Plan",
    immediate: false,
  },
  {
    id: "cmd-search",
    command: "search",
    title: "/search",
    description: "Vane multi-source search (Web, Academic, Discussions, Code · --speed / --quality)",
    category: "built-in",
    badge: "Vane",
    immediate: false,
  },
  {
    id: "cmd-research",
    command: "research",
    title: "/research",
    description: "Run multi-round deep web + local research with citations & MD/PDF export",
    category: "built-in",
    badge: "Research",
    immediate: false,
  },
  {
    id: "cmd-review",
    command: "review",
    title: "/review",
    description: "Review git diff & code quality across modified workspace files",
    category: "built-in",
    badge: "Agent",
    immediate: false,
  },
  {
    id: "cmd-doctor",
    command: "doctor",
    title: "/doctor",
    description: "Inspect LLM router, BITTER.md/AGENTS.md, Auto-Memory, Skills & MCP health",
    category: "built-in",
    badge: "System",
    immediate: true,
  },
  {
    id: "cmd-memory",
    command: "memory",
    title: "/memory",
    description: "Open Auto-Memory, Effort Level & Output Style settings",
    category: "built-in",
    badge: "Settings",
    immediate: true,
  },
  {
    id: "cmd-rollback",
    command: "rollback",
    title: "/rollback",
    description: "Restore files to the latest auto-checkpoint snapshot",
    category: "built-in",
    badge: "Safety",
    immediate: true,
  },
  {
    id: "cmd-control-device",
    command: "control-device",
    title: "/control-device",
    description: "Authorize Full Computer Use (mouse, drag, click, scroll, and Windows app automation)",
    category: "built-in",
    badge: "Device",
    immediate: false,
  },
];

function getSlashIcon(cmd: SlashCommandItem) {
  if (cmd.category === "skill") return Sparkles;
  switch (cmd.command) {
    case "control-device":
      return MousePointerClick;
    case "compact":
      return Minimize2;
    case "clear":
      return Trash2;
    case "fork":
      return GitBranch;
    case "doctor":
      return Stethoscope;
    case "rollback":
      return RotateCcw;
    default:
      return Wrench;
  }
}

export function ComposerAutocomplete({
  mode,
  slashItems,
  mentionItems,
  activeIndex,
  onHoverIndex,
  onSelectSlash,
  onSelectMention,
}: {
  mode: "slash" | "mention" | null;
  slashItems: SlashCommandItem[];
  mentionItems: MentionFileItem[];
  activeIndex: number;
  onHoverIndex: (idx: number) => void;
  onSelectSlash: (item: SlashCommandItem) => void;
  onSelectMention: (item: MentionFileItem) => void;
}) {
  const listRef = React.useRef<HTMLDivElement | null>(null);

  const count =
    mode === "slash"
      ? slashItems.length
      : mode === "mention"
        ? mentionItems.length
        : 0;

  React.useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-ac-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, mode]);

  return (
    <AnimatePresence>
      {mode && count > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.99 }}
          transition={springs.snappy}
          className="mx-auto mb-2 max-w-[680px]"
        >
          <div className="overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg">
            <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>
                {mode === "slash"
                  ? "Slash commands & installed skills"
                  : "Reference file or folder (@mention)"}
              </span>
              <span className="font-mono text-[10px]">↑↓ navigate · Tab/Enter select</span>
            </div>

            <div
              ref={listRef}
              data-lenis-prevent="true"
              className="max-h-56 overflow-y-auto overscroll-contain p-1"
            >
              {mode === "slash"
                ? slashItems.map((item, idx) => {
                    const Icon = getSlashIcon(item);
                    const active = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-ac-idx={idx}
                        onMouseEnter={() => onHoverIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          onSelectSlash(item);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                          active
                            ? "bg-secondary text-foreground"
                            : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Icon className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                          <div className="min-w-0">
                            <span className="font-mono text-[12px] font-medium text-foreground">
                              {item.title}
                            </span>
                            <span className="ml-2 truncate text-[11.5px] text-muted-foreground">
                              {item.description}
                            </span>
                          </div>
                        </div>
                        {item.badge && (
                          <Badge
                            variant="outline"
                            className="h-4 shrink-0 px-1.5 font-mono text-[9.5px]"
                          >
                            {item.badge}
                          </Badge>
                        )}
                      </button>
                    );
                  })
                : mentionItems.map((item, idx) => {
                    const active = idx === activeIndex;
                    return (
                      <button
                        key={item.path}
                        type="button"
                        data-ac-idx={idx}
                        onMouseEnter={() => onHoverIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          onSelectMention(item);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                          active
                            ? "bg-secondary text-foreground"
                            : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {item.kind === "dir" ? (
                            <Folder className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                          ) : (
                            <FileCode2 className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                          )}
                          <span className="truncate font-mono text-[12px] text-foreground">
                            {item.path}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {item.kind === "dir" ? "folder" : "file"}
                        </span>
                      </button>
                    );
                  })}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
