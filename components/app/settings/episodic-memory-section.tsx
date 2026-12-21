"use client";

import * as React from "react";
import { Download, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActiveWorkspaceRef, EpisodicMemoryItem } from "./settings-types";

export const DEFAULT_DELETION_NOTICE =
  "Deleting episodic memories removes them immediately from active recall and the local search index. Existing conversation history and legacy migration backups are not deleted.";

export interface EpisodicMemorySectionProps {
  activeWorkspace?: ActiveWorkspaceRef | null;
  scopeType: "global" | "workspace";
  items: EpisodicMemoryItem[];
  totalCount?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadError?: string | null;
  saving: boolean;
  deletionNotice?: string;
  onChangeScopeType: (scopeType: "global" | "workspace") => void;
  onLoadMore?: (scopeType: "global" | "workspace") => Promise<void>;
  onAdd: (input: {
    scopeType: "global" | "workspace";
    category: "preference" | "fact" | "episode";
    memoryKind: "preference" | "fact" | "hypothesis";
    title: string;
    content: string;
  }) => Promise<boolean>;
  onCorrect: (input: {
    scopeType: "global" | "workspace";
    id: number;
    newContent: string;
    newTitle?: string;
    expectedVersionHash?: string;
  }) => Promise<boolean>;
  onRefresh?: (scopeType: "global" | "workspace") => Promise<void>;
  conflictMessage?: string | null;
  onDelete: (input: { scopeType: "global" | "workspace"; id: number }) => Promise<boolean>;
  onExport: (scopeType: "global" | "workspace") => Promise<void>;
  onWipeWorkspace: (input: {
    confirmWorkspaceName: string;
    expectedCount: number;
  }) => Promise<boolean>;
}

function formatKindBadge(item: EpisodicMemoryItem): string {
  if (item.memoryKind === "preference" && item.sourceKind === "user_confirmed") {
    return "Confirmed preference";
  }
  if (item.memoryKind === "hypothesis") {
    return "Hypothesis (unconfirmed)";
  }
  if (item.sourceKind === "code_verified") {
    return "Code-verified fact";
  }
  if (item.sourceKind === "user_confirmed") {
    return "Confirmed project fact";
  }
  return "Inferred project fact";
}

function formatConfirmedMeta(item: EpisodicMemoryItem): string {
  const parts: string[] = [
    `Scope: ${item.scope === "global" ? "Global" : "Workspace"}`,
    `Source: ${item.sourceKind}`,
  ];
  if (item.createdAt) {
    parts.push(`Created ${new Date(item.createdAt).toISOString().slice(0, 10)}`);
  }
  if (item.confirmedAt) {
    parts.push(`Confirmed ${new Date(item.confirmedAt).toISOString().slice(0, 10)}`);
  } else {
    parts.push("Unconfirmed");
  }
  if (item.expiresAt) {
    parts.push(`Expires ${new Date(item.expiresAt).toISOString().slice(0, 10)}`);
  }
  if (item.filePath) {
    parts.push(`File: ${item.filePath}${item.fileHash ? `@${item.fileHash.slice(0, 8)}` : ""}`);
  }
  return parts.join(" · ");
}

export function EpisodicMemorySection({
  activeWorkspace,
  scopeType,
  items,
  totalCount,
  hasMore,
  loadingMore,
  loadError,
  saving,
  deletionNotice,
  onChangeScopeType,
  onLoadMore,
  onAdd,
  onCorrect,
  onRefresh,
  conflictMessage,
  onDelete,
  onExport,
  onWipeWorkspace,
}: EpisodicMemorySectionProps) {
  const [showAddForm, setShowAddForm] = React.useState(false);
  const [addKind, setAddKind] = React.useState<"preference" | "fact" | "hypothesis">("fact");
  const [addTitle, setAddTitle] = React.useState("");
  const [addContent, setAddContent] = React.useState("");

  const [editingId, setEditingId] = React.useState<number | null>(null);
  const [editTitle, setEditTitle] = React.useState("");
  const [editContent, setEditContent] = React.useState("");

  const [showWipeConfirm, setShowWipeConfirm] = React.useState(false);
  const [wipeNameInput, setWipeNameInput] = React.useState("");
  const [wipeCountInput, setWipeCountInput] = React.useState("");

  const effectiveTotalCount = typeof totalCount === "number" ? totalCount : items.length;
  const effectiveNotice = deletionNotice || DEFAULT_DELETION_NOTICE;
  const workspaceName = activeWorkspace?.name?.trim() || "";
  const canConfirmWipe =
    scopeType === "workspace" &&
    Boolean(activeWorkspace?.id) &&
    workspaceName.length > 0 &&
    wipeNameInput.trim().toLowerCase() === workspaceName.toLowerCase() &&
    Number(wipeCountInput.trim()) === effectiveTotalCount &&
    wipeCountInput.trim().length > 0;

  const submitAdd = async () => {
    const title = addTitle.trim();
    const content = addContent.trim();
    if (!title || !content) return;
    const category =
      addKind === "preference" ? "preference" : addKind === "hypothesis" ? "episode" : "fact";
    const ok = await onAdd({ scopeType, category, memoryKind: addKind, title, content });
    if (ok) {
      setAddTitle("");
      setAddContent("");
      setShowAddForm(false);
    }
  };

  const submitEdit = async (id: number) => {
    const content = editContent.trim();
    if (!content) return;
    const currentItem = items.find((it) => it.id === id);
    const ok = await onCorrect({
      scopeType,
      id,
      newTitle: editTitle.trim() || undefined,
      newContent: content,
      expectedVersionHash: currentItem?.versionHash,
    });
    if (ok) {
      setEditingId(null);
      setEditTitle("");
      setEditContent("");
    }
  };

  const submitWipe = async () => {
    if (!canConfirmWipe) return;
    const ok = await onWipeWorkspace({
      confirmWorkspaceName: wipeNameInput.trim(),
      expectedCount: Number(wipeCountInput.trim()),
    });
    if (ok) {
      setWipeNameInput("");
      setWipeCountInput("");
      setShowWipeConfirm(false);
    }
  };

  return (
    <div className="space-y-2.5 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-foreground">Episodic Memories</p>
          <p className="text-[11px] text-muted-foreground">
            Inspect why each note is recalled, correct stale notes, forget items, or export this scope.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {activeWorkspace?.id && (
            <Button
              type="button"
              variant={scopeType === "workspace" ? "secondary" : "outline"}
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => onChangeScopeType("workspace")}
            >
              Workspace: {workspaceName || activeWorkspace.id}
            </Button>
          )}
          <Button
            type="button"
            variant={scopeType === "global" ? "secondary" : "outline"}
            size="sm"
            className="h-7 px-2 text-[11px]"
            onClick={() => onChangeScopeType("global")}
          >
            Global
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[10.5px] text-muted-foreground">
          {effectiveTotalCount} active {effectiveTotalCount === 1 ? "item" : "items"}
          {effectiveTotalCount > items.length ? ` (showing ${items.length})` : ""}
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => setShowAddForm((v) => !v)}
            className="h-7 gap-1 px-2 text-[11px]"
          >
            <Plus className="size-3" />
            <span>Add memory</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void onExport(scopeType)}
            className="h-7 gap-1 px-2 text-[11px]"
          >
            <Download className="size-3" />
            <span>Export</span>
          </Button>
          {scopeType === "workspace" && activeWorkspace?.id && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setShowWipeConfirm((v) => !v)}
              className="h-7 gap-1 px-2 text-[11px] text-destructive"
            >
              <Trash2 className="size-3" />
              <span>Clear workspace</span>
            </Button>
          )}
        </div>
      </div>

      {showAddForm && (
        <div className="space-y-2 rounded-lg border border-border bg-background/70 p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Memory kind"
              value={addKind}
              onChange={(e) =>
                setAddKind(e.target.value as "preference" | "fact" | "hypothesis")
              }
              className="rounded border border-input bg-background px-2 py-1 text-[11px]"
            >
              <option value="preference">Confirmed preference</option>
              <option value="fact">Project fact</option>
              <option value="hypothesis">Hypothesis</option>
            </select>
            <input
              type="text"
              aria-label="Memory title"
              value={addTitle}
              onChange={(e) => setAddTitle(e.target.value)}
              placeholder="Short title..."
              className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-xs"
            />
          </div>
          <textarea
            rows={2}
            aria-label="Memory content"
            value={addContent}
            onChange={(e) => setAddContent(e.target.value)}
            placeholder="Write a clear rule, preference, or project fact..."
            className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => setShowAddForm(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || !addTitle.trim() || !addContent.trim()}
              onClick={() => void submitAdd()}
              className="h-7 px-2 text-[11px]"
            >
              {saving && <Loader2 className="size-3 animate-spin" />}
              <span>Save memory</span>
            </Button>
          </div>
        </div>
      )}

      {showWipeConfirm && scopeType === "workspace" && activeWorkspace?.id && (
        <div
          role="region"
          aria-label="Confirm workspace memory wipe"
          className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
        >
          <p className="text-xs font-medium text-foreground">
            Confirm clearing all {effectiveTotalCount} memories for {workspaceName}
          </p>
          <p className="text-[11px] text-muted-foreground">{effectiveNotice}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              aria-label="Confirm project name"
              value={wipeNameInput}
              onChange={(e) => setWipeNameInput(e.target.value)}
              placeholder={`Type project name: ${workspaceName}`}
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            />
            <input
              type="text"
              aria-label="Confirm item count"
              value={wipeCountInput}
              onChange={(e) => setWipeCountInput(e.target.value)}
              placeholder={`Type item count: ${effectiveTotalCount}`}
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => setShowWipeConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={saving || !canConfirmWipe}
              onClick={() => void submitWipe()}
              className="h-7 px-2.5 text-[11px]"
            >
              Confirm clear workspace
            </Button>
          </div>
        </div>
      )}

      {conflictMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200"
        >
          <span>{conflictMessage}</span>
          {onRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[10.5px]"
              onClick={() => void onRefresh(scopeType)}
            >
              Refresh
            </Button>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-2 text-[11px] text-muted-foreground">
          No active episodic memories in this scope.
        </p>
      ) : (
        <div className="max-h-60 space-y-2 overflow-y-auto rounded-lg border border-border/70 bg-background/60 p-2">
          {items.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div
                key={item.id}
                className="space-y-1.5 rounded-md border border-border/50 bg-background/80 p-2 text-[11.5px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                        {formatKindBadge(item)}
                      </span>
                      {item.needsReview && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-400">
                          Needs review
                        </span>
                      )}
                      <span className="font-medium text-foreground">{item.title}</span>
                    </div>
                    <p className="text-[10.5px] text-muted-foreground">
                      {formatConfirmedMeta(item)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={saving}
                      aria-label={`Correct ${item.title}`}
                      onClick={() => {
                        setEditingId(item.id);
                        setEditTitle(item.title);
                        setEditContent(item.content);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10.5px] text-foreground hover:bg-secondary"
                    >
                      <Pencil className="size-2.5" />
                      <span>Correct</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      aria-label={`Forget ${item.title}`}
                      onClick={() => void onDelete({ scopeType, id: item.id })}
                      className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-secondary hover:text-destructive"
                    >
                      <Trash2 className="size-2.5" />
                      <span>Forget</span>
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-1.5 pt-1">
                    <input
                      type="text"
                      aria-label="Edit memory title"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                    />
                    <textarea
                      rows={2}
                      aria-label="Edit memory content"
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-[10.5px]"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={saving || !editContent.trim()}
                        onClick={() => void submitEdit(item.id)}
                        className="h-6 px-2 text-[10.5px]"
                      >
                        Save correction
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="text-foreground/90">{item.content}</p>
                    {item.recallReason && (
                      <p className="text-[10.5px] text-muted-foreground">
                        Why used: {item.recallReason}
                      </p>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(hasMore || loadError) && onLoadMore && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {loadError ? (
            <span className="text-[11px] text-destructive">{loadError}</span>
          ) : (
            <span className="font-mono text-[10.5px] text-muted-foreground">
              Showing {items.length} of {effectiveTotalCount} active items
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={Boolean(loadingMore) || saving}
            onClick={() => void onLoadMore(scopeType)}
            className="h-7 gap-1.5 px-2.5 text-[11px]"
          >
            {loadingMore && <Loader2 className="size-3 animate-spin" />}
            <span>{loadError ? "Retry" : loadingMore ? "Loading..." : "Load more"}</span>
          </Button>
        </div>
      )}

      <p className="text-[10.5px] text-muted-foreground">{effectiveNotice}</p>
    </div>
  );
}
