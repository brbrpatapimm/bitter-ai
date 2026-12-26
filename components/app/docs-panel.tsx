"use client";

import * as React from "react";
import { Check, ChevronRight, Download, FileText, Pencil, Plus, Save, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { triggerTextDownload } from "@/lib/client-download";
import { ScratchpadPanel } from "@/components/app/scratchpad-panel";
import type { EditorSelectionContext } from "@/components/app/monaco-panel";
import type { DocsSubTab } from "@/components/app/right-panel/types";
import {
  computeTaskProgress,
  parseTaskChecklist,
  type DocsSnapshot,
  type ManagedDocItem,
} from "@/lib/session-docs-types";

const TASK_PREVIEW_LIMIT = 10;

interface DocsPanelProps {
  snapshot: DocsSnapshot;
  loading: boolean;
  saving: boolean;
  subTab: DocsSubTab;
  onSubTabChange: (tab: DocsSubTab) => void;
  activeDocId: string | null;
  onSelectDoc: (docId: string | null) => void;
  onSaveDoc: (docId: string, content: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleTask: (taskIndex: number) => Promise<{ ok: boolean; error?: string }>;
  onCreateProjectBitterMd: () => Promise<{ ok: boolean; docId?: string; error?: string }>;
  workspaceKey: string;
  workspaceId?: string;
  localCwd?: string;
  isDesktop?: boolean;
  onSendCellToChat?: (ctx: EditorSelectionContext) => void;
}

function SimpleMarkdownView({ content }: { content: string }) {
  if (!content.trim()) {
    return (
      <p className="py-4 text-xs text-muted-foreground">
        Empty document. Click Edit to add notes or instructions.
      </p>
    );
  }
  const lines = content.split(/\r?\n/);
  return (
    <div className="space-y-1.5 text-xs leading-relaxed">
      {lines.map((line, idx) => {
        if (line.startsWith("# ")) {
          return (
            <h2 key={idx} className="pt-1 text-[13px] font-medium text-foreground">
              {line.slice(2)}
            </h2>
          );
        }
        if (line.startsWith("## ")) {
          return (
            <h3 key={idx} className="pt-3 text-[11px] font-medium text-muted-foreground">
              {line.slice(3)}
            </h3>
          );
        }
        if (line.startsWith("> ")) {
          return (
            <p key={idx} className="border-l border-border/70 pl-2.5 text-muted-foreground">
              {line.slice(2)}
            </p>
          );
        }
        if (/^\s*[-*]\s+/.test(line)) {
          return (
            <div key={idx} className="flex items-start gap-2 text-foreground/85">
              <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
              <span className="min-w-0 flex-1 break-words">{line.replace(/^\s*[-*]\s+/, "")}</span>
            </div>
          );
        }
        if (!line.trim()) return <div key={idx} className="h-1" />;
        return (
          <p key={idx} className="break-words text-foreground/85">
            {line}
          </p>
        );
      })}
    </div>
  );
}

function TaskDocView({
  doc,
  onToggleTask,
}: {
  doc: ManagedDocItem;
  onToggleTask: (taskIndex: number) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [showAll, setShowAll] = React.useState(false);
  const items = React.useMemo(() => parseTaskChecklist(doc.content), [doc.content]);
  const progress = React.useMemo(() => computeTaskProgress(doc.content), [doc.content]);
  const visibleItems = showAll ? items : items.slice(0, TASK_PREVIEW_LIMIT);

  if (items.length === 0) {
    return <SimpleMarkdownView content={doc.content} />;
  }

  return (
    <div className="space-y-3.5">
      <div className="space-y-2 border-b border-border/50 pb-3">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Auto-updated checklist</span>
          <span className="font-mono tabular-nums text-foreground">
            {progress.done}/{progress.total} ({progress.pct}%)
          </span>
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-secondary/70">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all duration-200"
            style={{ width: `${progress.pct}%` }}
          />
        </div>
      </div>

      <div className="space-y-0.5">
        {visibleItems.map((item) => (
          <button
            key={item.index}
            type="button"
            onClick={() => {
              void onToggleTask(item.index).then((res) => {
                if (!res.ok && res.error) toast.error(res.error);
              });
            }}
            className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 -mx-2 text-left text-xs transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            <span
              className={cn(
                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                item.done
                  ? "border-emerald-500 bg-emerald-500 text-background"
                  : item.inProgress
                    ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-500"
                    : "border-border/80 text-transparent"
              )}
            >
              <Check className="size-2.5 stroke-[2.5]" />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 leading-relaxed break-words",
                item.done ? "text-muted-foreground line-through" : "text-foreground"
              )}
            >
              {item.text}
            </span>
          </button>
        ))}

        {items.length > TASK_PREVIEW_LIMIT && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="mt-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            {showAll ? "Show less" : `See all (${items.length})`}
          </button>
        )}
      </div>
    </div>
  );
}

export function DocsPanel({
  snapshot,
  loading,
  saving,
  subTab,
  onSubTabChange,
  activeDocId,
  onSelectDoc,
  onSaveDoc,
  onToggleTask,
  onCreateProjectBitterMd,
  workspaceKey,
  workspaceId,
  localCwd,
  isDesktop,
  onSendCellToChat,
}: DocsPanelProps) {
  const allDocs = React.useMemo(
    () => [...snapshot.sessionDocs, ...snapshot.projectDocs, ...snapshot.globalDocs],
    [snapshot]
  );
  const activeDoc = React.useMemo(
    () => (activeDocId ? allDocs.find((d) => d.id === activeDocId) ?? null : null),
    [activeDocId, allDocs]
  );

  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");

  React.useEffect(() => {
    setEditing(false);
    setDraft(activeDoc?.content ?? "");
  }, [activeDoc?.id, activeDoc?.content]);

  const handleSave = async () => {
    if (!activeDoc || saving) return;
    const res = await onSaveDoc(activeDoc.id, draft);
    if (!res.ok) {
      toast.error(res.error || "Failed to save document");
      return;
    }
    setEditing(false);
    toast.success(`${activeDoc.name} saved`);
  };

  if (activeDoc) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-foreground/[0.06] px-4 py-2 text-xs">
          <span className="truncate text-muted-foreground">{activeDoc.subtitle}</span>
          <div className="flex shrink-0 items-center gap-1">
            {editing ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setDraft(activeDoc.content);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <X className="size-3" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-secondary/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <Save className="size-3" />
                  <span>{saving ? "Saving..." : "Save"}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-label={`Download ${activeDoc.name}`}
                  title={`Download ${activeDoc.name}`}
                  onClick={() =>
                    triggerTextDownload(activeDoc.name, activeDoc.content, "text/markdown;charset=utf-8")
                  }
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border/60 px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <Download className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(activeDoc.content);
                    setEditing(true);
                  }}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/60 px-2.5 text-xs text-foreground transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <Pencil className="size-3" />
                  <span>Edit</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {editing ? (
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={20}
              aria-label={`Edit ${activeDoc.name}`}
              className="h-full min-h-[360px] w-full resize-none rounded-xl border border-border/60 bg-secondary/25 p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
            />
          ) : activeDoc.id === "session:task" ? (
            <TaskDocView doc={activeDoc} onToggleTask={onToggleTask} />
          ) : (
            <SimpleMarkdownView content={activeDoc.content} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-foreground/[0.06] px-3 py-2 text-xs">
        {(
          [
            { id: "session", label: "Session" },
            { id: "workspace", label: "Project & Global" },
            { id: "scratchpad", label: "Scratchpad" },
          ] as const
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSubTabChange(tab.id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80",
                active
                  ? "bg-secondary/80 font-medium text-foreground"
                  : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {subTab === "scratchpad" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ScratchpadPanel
            workspaceKey={workspaceKey}
            workspaceId={workspaceId}
            localCwd={localCwd}
            isDesktop={isDesktop}
            onSendCellToChat={onSendCellToChat}
          />
        </div>
      ) : subTab === "session" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {snapshot.sessionDocs.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">
              {loading ? "Loading session docs..." : "Start a conversation to generate task.md and plan.md."}
            </p>
          ) : (
            <div className="space-y-1">
              {snapshot.sessionDocs.map((doc) => {
                const progress = doc.taskProgress;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => onSelectDoc(doc.id)}
                    className="w-full space-y-1.5 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-medium text-foreground">{doc.name}</span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {progress && progress.total > 0
                          ? `${progress.done}/${progress.total}`
                          : doc.badge}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{doc.subtitle}</p>
                    {doc.id === "session:task" && progress && progress.total > 0 && (
                      <div className="h-0.5 w-full overflow-hidden rounded-full bg-secondary/70">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                          style={{ width: `${progress.pct}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
          <div className="space-y-1 p-3.5">
            <div className="flex items-center justify-between px-1 pb-1 text-xs text-muted-foreground">
              <span>Workspace</span>
              <span className="font-mono tabular-nums">{snapshot.projectDocs.length}</span>
            </div>
            {snapshot.projectDocs.length > 0 ? (
              snapshot.projectDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onSelectDoc(doc.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-mono text-xs text-foreground">{doc.name}</span>
                    </div>
                    <div className="mt-0.5 truncate pl-5.5 text-xs text-muted-foreground">
                      {doc.subtitle}
                    </div>
                  </div>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
                </button>
              ))
            ) : snapshot.canCreateBitterMd ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  void onCreateProjectBitterMd().then((res) => {
                    if (!res.ok) {
                      toast.error(res.error || "Failed to create BITTER.md");
                    } else if (res.docId) {
                      onSelectDoc(res.docId);
                    }
                  });
                }}
                className="flex w-full items-center justify-between rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
              >
                <span>No BITTER.md in this workspace</span>
                <span className="inline-flex items-center gap-1 font-mono text-foreground">
                  <Plus className="size-3" />
                  Create
                </span>
              </button>
            ) : (
              <p className="px-1 text-xs text-muted-foreground">No workspace markdown files found.</p>
            )}
          </div>

          <div className="space-y-1 p-3.5">
            <div className="flex items-center justify-between px-1 pb-1 text-xs text-muted-foreground">
              <span>Global</span>
              <span className="font-mono tabular-nums">{snapshot.globalDocs.length}</span>
            </div>
            {snapshot.globalDocs.length > 0 ? (
              snapshot.globalDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onSelectDoc(doc.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-secondary/50 active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-mono text-xs text-foreground">{doc.name}</span>
                    </div>
                    <div className="mt-0.5 truncate pl-5.5 text-xs text-muted-foreground">
                      {doc.subtitle}
                    </div>
                  </div>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
                </button>
              ))
            ) : (
              <p className="px-1 text-xs text-muted-foreground">No global markdown files active yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
