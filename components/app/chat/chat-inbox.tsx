"use client";

import * as React from "react";
import { Plus, Search, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { formatRelativeTime } from "@/components/app/chat/chat-helpers";
import type { ConversationData } from "@/lib/types";
import type { ChatPaneProps } from "./chat-types";
import type { ChatComposerState } from "./use-chat-composer";

export function useChatInboxState() {
  const [inboxQuery, setInboxQuery] = React.useState("");
  const [inboxFilter, setInboxFilter] = React.useState<"all" | "active" | "running">("all");
  const [selectedIndex, setSelectedIndex] = React.useState(0);

  React.useEffect(() => {
    setSelectedIndex(0);
  }, [inboxQuery, inboxFilter]);

  return { inboxFilter, setInboxFilter, inboxQuery, setInboxQuery, selectedIndex, setSelectedIndex };
}

export function ChatInbox({ props, state, triggerSafeNewChat }: {
  props: ChatPaneProps;
  state: ReturnType<typeof useChatInboxState>;
  triggerSafeNewChat: ChatComposerState["triggerSafeNewChat"];
}) {
  const { conversations, workspaces, streamingConvIds, streamingConvId, onSelectConversation, onDeleteConversation, onOpenCommandPalette } = props;
  const { inboxFilter, setInboxFilter, inboxQuery, setInboxQuery, selectedIndex, setSelectedIndex } = state;

  const streamingConvSet = React.useMemo(
    () => new Set(streamingConvIds ?? (streamingConvId ? [streamingConvId] : [])),
    [streamingConvIds, streamingConvId]
  );

  const wsNameMap = React.useMemo(
    () => new Map(workspaces.map((w) => [w.id, w.name])),
    [workspaces]
  );

  const nowMs = Date.now();
  const filteredInbox = conversations.filter((c) => {
    const matchesQuery =
      c.title.toLowerCase().includes(inboxQuery.toLowerCase()) ||
      (c.last_message_preview ?? "")
        .toLowerCase()
        .includes(inboxQuery.toLowerCase());
    if (!matchesQuery) return false;
    if (inboxFilter === "active") {
      const isLive = streamingConvSet.has(c.id);
      const isRecent = nowMs - new Date(c.updated_at).getTime() < 60 * 60 * 1000;
      return isLive || isRecent;
    }
    if (inboxFilter === "running") {
      return streamingConvSet.has(c.id);
    }
    return true;
  });

  const todayCutoff = nowMs - 24 * 60 * 60 * 1000;
  const todayInbox = filteredInbox.filter(
    (c) => new Date(c.updated_at).getTime() >= todayCutoff || streamingConvSet.has(c.id)
  );
  const earlierInbox = filteredInbox.filter(
    (c) => new Date(c.updated_at).getTime() < todayCutoff && !streamingConvSet.has(c.id)
  );
  const flatInboxOrder = [...todayInbox, ...earlierInbox];
  const clampedIndex = Math.min(selectedIndex, Math.max(0, flatInboxOrder.length - 1));

  const renderInboxRow = (conv: ConversationData, idx: number) => {
    const isRunning = streamingConvSet.has(conv.id);
    const isRecent = nowMs - new Date(conv.updated_at).getTime() < 60 * 60 * 1000;
    const isKeyboardActive = idx === clampedIndex && Boolean(inboxQuery);

    return (
      <div
        key={conv.id}
        onClick={() => onSelectConversation(conv.id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectConversation(conv.id);
          }
        }}
        className={cn(
          "group flex cursor-pointer items-center justify-between gap-4 px-3.5 py-2.5 transition-colors duration-120 hover:bg-secondary/50",
          isKeyboardActive && "bg-secondary/60"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {isRunning ? (
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-foreground shadow-[0_0_8px_rgba(255,255,255,0.55)]" />
          ) : isRecent ? (
            <span className="size-1.5 shrink-0 rounded-full bg-foreground/80" />
          ) : (
            <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-medium text-foreground">
              {conv.title}
            </div>
            {conv.last_message_preview && (
              <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                {conv.last_message_preview}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="hidden rounded-md border border-border/80 bg-secondary/50 px-1.5 py-0.5 text-[11px] text-text-secondary sm:inline-block">
            {wsNameMap.get(conv.workspace_id) || "Workspace"}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {formatRelativeTime(conv.updated_at)}
          </span>
          <button
            type="button"
            aria-label={`Delete ${conv.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onDeleteConversation(conv.id);
            }}
            className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity duration-120 hover:bg-secondary hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Trash2 className="size-3.5 stroke-[1.5]" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      key="view-inbox"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
    >
      <SmoothScrollArea>
        <div className="mx-auto w-full max-w-[720px] px-6 py-10">
          {/* Quiet Command Inbox Header (#1 Linear × Cupertino) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-foreground">
                Inbox
              </h1>

              <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5 text-xs">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "active", label: "Recent" },
                    { id: "running", label: "Running" },
                  ] as const
                ).map((tab) => {
                  const active = inboxFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setInboxFilter(tab.id)}
                      className={cn(
                        "relative h-6 rounded-md px-2.5 text-xs transition-colors duration-120",
                        active
                          ? "bg-secondary font-medium text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              onClick={() => triggerSafeNewChat()}
              className="h-8 gap-2 rounded-lg px-3 text-[12.5px] font-medium"
            >
              <Plus className="size-3.5" />
              <span>Start conversation</span>
              <span className="hidden rounded border border-background/20 bg-background/10 px-1 py-0.5 font-mono text-[10px] leading-none opacity-75 sm:inline">
                ⌘N
              </span>
            </Button>
          </div>

          {/* Search Input with Keycaps */}
          <div className="mt-4 flex h-[38px] items-center gap-2.5 rounded-[10px] border border-border bg-card px-3 transition-colors duration-150 focus-within:border-foreground/28">
            <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
            <input
              data-bare-focus="true"
              value={inboxQuery}
              onChange={(e) => setInboxQuery(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                  e.preventDefault();
                  onOpenCommandPalette();
                } else if (e.key === "ArrowDown" && flatInboxOrder.length > 0) {
                  e.preventDefault();
                  setSelectedIndex((i) => Math.min(flatInboxOrder.length - 1, i + 1));
                } else if (e.key === "ArrowUp" && flatInboxOrder.length > 0) {
                  e.preventDefault();
                  setSelectedIndex((i) => Math.max(0, i - 1));
                } else if (e.key === "Enter" && flatInboxOrder[clampedIndex]) {
                  e.preventDefault();
                  onSelectConversation(flatInboxOrder[clampedIndex].id);
                }
              }}
              placeholder="Search conversations, workspaces, or snippets..."
              className="h-full w-full bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground"
            />
            {inboxQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setInboxQuery("")}
                className="rounded-sm p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5 stroke-[1.5]" />
              </button>
            ) : (
              <span className="hidden items-center gap-1 sm:inline-flex">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            )}
          </div>

          {/* Quiet Grouped Conversation Timeline */}
          {flatInboxOrder.length === 0 ? (
            <div className="mt-5 rounded-[14px] border border-dashed border-border/90 bg-card/40 px-6 py-11 text-center">
              <p className="text-[14px] font-medium text-foreground">
                {inboxQuery
                  ? "No matching conversations"
                  : inboxFilter === "running"
                    ? "No running conversations right now"
                    : "No conversations in this workspace yet"}
              </p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                {inboxQuery
                  ? "Try another keyword or clear your filter."
                  : "Start a new thread or pick a quick workflow below."}
              </p>
              <Button
                type="button"
                size="sm"
                className="mt-4 h-8 gap-1.5 rounded-lg px-3.5 text-[12.5px]"
                onClick={() => triggerSafeNewChat()}
              >
                <Plus className="size-3.5" />
                <span>Start conversation</span>
              </Button>
              {!inboxQuery && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {[
                    { label: "Inspect codebase", prompt: "Inspect this codebase architecture and summarize key files." },
                    { label: "Fix failing tests", prompt: "Run tests, diagnose any failures, and fix them." },
                    { label: "Review git diff", prompt: "Review the latest git diff for bugs or regressions." },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => triggerSafeNewChat(chip.prompt)}
                      className="rounded-lg border border-border bg-card px-2.5 py-1 text-[12px] text-text-secondary transition-colors duration-120 hover:border-foreground/25 hover:bg-secondary/60 hover:text-foreground"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              {todayInbox.length > 0 && (
                <div>
                  <div className="mb-2 pl-1 text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
                    Today
                  </div>
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                    {todayInbox.map((conv, idx) => renderInboxRow(conv, idx))}
                  </div>
                </div>
              )}
              {earlierInbox.length > 0 && (
                <div>
                  <div className="mb-2 pl-1 text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
                    Earlier
                  </div>
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                    {earlierInbox.map((conv, idx) =>
                      renderInboxRow(conv, todayInbox.length + idx)
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </SmoothScrollArea>
    </div>
  );
}
