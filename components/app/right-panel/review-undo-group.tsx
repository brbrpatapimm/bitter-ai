"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, RotateCcw } from "lucide-react";
import type {
  RefactorGroupCategory,
  RefactorGroupListItem,
  RefactorGroupListing,
  RefactorGroupPreview,
  ReviewUndoReceipt,
} from "@/lib/checkpoints/review-undo";
import { Button } from "@/components/ui/button";

const UNDO_SYNC_CHANNEL = "bitter-review-undo-sync";
const UNDO_SYNC_STORAGE_KEY = "bitter:review-undo-sync";

interface UndoSyncPayload {
  workspaceRoot: string;
  groupId: string;
  status: "restored" | "conflict";
  receiptId?: string;
  ts: number;
}

function broadcastUndoSync(payload: UndoSyncPayload) {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(UNDO_SYNC_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // ignore unsupported environments
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(UNDO_SYNC_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // ignore quota / storage restrictions
  }
}

const CATEGORY_LABELS: Record<RefactorGroupCategory, string> = {
  restorable: "Restorable",
  conflict: "Conflict",
  restored: "Restored",
};

export function ReviewUndoGroupPanel({
  workspaceRoot,
  groupId,
  taskId,
  onRefreshFiles,
}: {
  workspaceRoot: string;
  groupId?: string | null;
  taskId?: string | null;
  onRefreshFiles?: () => void;
}) {
  const [listing, setListing] = React.useState<RefactorGroupListing | null>(null);
  const [selectedGroupId, setSelectedGroupId] = React.useState<string | null>(groupId ?? null);
  const [preview, setPreview] = React.useState<RefactorGroupPreview | null>(null);
  const [receipt, setReceipt] = React.useState<ReviewUndoReceipt | null>(null);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [loadingList, setLoadingList] = React.useState(false);
  const [expandedDiffPath, setExpandedDiffPath] = React.useState<string | null>(null);
  const regionRef = React.useRef<HTMLElement | null>(null);
  const workspaceRef = React.useRef(workspaceRoot);

  // Reset stale preview/selection immediately whenever workspace changes (N73B)
  React.useEffect(() => {
    workspaceRef.current = workspaceRoot;
    setPreview(null);
    setReceipt(null);
    setErrorBanner(null);
    setSelectedGroupId(groupId ?? null);
  }, [workspaceRoot, groupId]);

  const loadListing = React.useCallback(async () => {
    if (!workspaceRoot.trim()) return;
    setLoadingList(true);
    try {
      const qs = new URLSearchParams({ workspaceRoot });
      if (taskId?.trim()) qs.set("taskId", taskId.trim());
      const res = await fetch(`/api/checkpoints/review-undo?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok || workspaceRef.current !== workspaceRoot) return;
      const data = (await res.json()) as RefactorGroupListing;
      setListing(data);
      setSelectedGroupId((current) => {
        if (groupId) return groupId;
        if (current && data.groups.some((g) => g.groupId === current)) return current;
        return data.recommendedGroupId;
      });
    } finally {
      setLoadingList(false);
    }
  }, [workspaceRoot, taskId, groupId]);

  const loadPreview = React.useCallback(
    async (targetGroupId: string | null) => {
      if (!workspaceRoot.trim() || !targetGroupId) {
        setPreview(null);
        return;
      }
      const res = await fetch(
        `/api/checkpoints/review-undo?workspaceRoot=${encodeURIComponent(workspaceRoot)}&groupId=${encodeURIComponent(targetGroupId)}`,
        { cache: "no-store" }
      );
      if (workspaceRef.current !== workspaceRoot) return;
      if (!res.ok) {
        setErrorBanner(`Preview unavailable (${res.status})`);
        setPreview(null);
        return;
      }
      const data = (await res.json()) as { preview: RefactorGroupPreview };
      setPreview(data.preview);
      if (data.preview.latestReceipt?.status === "restored") {
        setReceipt(data.preview.latestReceipt);
      } else {
        setReceipt(null);
      }
    },
    [workspaceRoot]
  );

  React.useEffect(() => {
    void loadListing();
  }, [loadListing]);

  React.useEffect(() => {
    void loadPreview(selectedGroupId);
  }, [selectedGroupId, loadPreview]);

  // Cross-tab synchronization (N73A): BroadcastChannel + localStorage storage event fallback
  React.useEffect(() => {
    const handleSync = (payload: UndoSyncPayload | null) => {
      if (!payload || payload.workspaceRoot !== workspaceRef.current) return;
      void loadListing();
      if (selectedGroupId && (!payload.groupId || payload.groupId === selectedGroupId)) {
        void loadPreview(selectedGroupId);
      }
      onRefreshFiles?.();
    };

    let ch: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        ch = new BroadcastChannel(UNDO_SYNC_CHANNEL);
        ch.onmessage = (event: MessageEvent<UndoSyncPayload>) => handleSync(event.data);
      }
    } catch {
      ch = null;
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key !== UNDO_SYNC_STORAGE_KEY || !event.newValue) return;
      try {
        handleSync(JSON.parse(event.newValue) as UndoSyncPayload);
      } catch {
        // ignore malformed storage sync payload
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      ch?.close();
    };
  }, [loadListing, loadPreview, selectedGroupId, onRefreshFiles]);

  async function confirmUndo() {
    if (!preview || busy) return;
    const requestedWorkspace = workspaceRoot;
    const targetGroupId = preview.groupId;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/checkpoints/review-undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_undo",
          workspaceRoot: requestedWorkspace,
          groupId: targetGroupId,
          previewFingerprint: preview.previewFingerprint,
          expectedGroupVersion: preview.groupVersion,
          receiptKey: `undo-${targetGroupId}-${preview.previewFingerprint}`,
        }),
      });
      if (workspaceRef.current !== requestedWorkspace) {
        setErrorBanner("Workspace switched before Undo completed; confirmation ignored.");
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        reason?: string;
        receipt?: ReviewUndoReceipt;
        preview?: RefactorGroupPreview;
      };
      if (!res.ok || data.ok === false) {
        setErrorBanner(data.reason || "Undo rejected due to conflict. Review 3-state diff before retrying.");
        if (data.preview) setPreview(data.preview);
        broadcastUndoSync({
          workspaceRoot: requestedWorkspace,
          groupId: targetGroupId,
          status: "conflict",
          ts: Date.now(),
        });
      } else if (data.receipt) {
        setReceipt(data.receipt);
        broadcastUndoSync({
          workspaceRoot: requestedWorkspace,
          groupId: targetGroupId,
          status: "restored",
          receiptId: data.receipt.receiptId,
          ts: Date.now(),
        });
        await Promise.all([loadListing(), loadPreview(targetGroupId)]);
        onRefreshFiles?.();
      }
    } finally {
      setBusy(false);
      regionRef.current?.focus();
    }
  }

  const allGroups = listing?.groups ?? [];
  if (!preview && allGroups.length === 0 && !loadingList) return null;

  const isAlreadyRestored =
    receipt?.status === "restored" ||
    (preview !== null &&
      preview.entries.length > 0 &&
      preview.entries.every((e) => e.status === "already_restored"));

  const renderGroupButtons = (items: RefactorGroupListItem[], category: RefactorGroupCategory) => {
    if (items.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1" data-undo-category={category}>
        <span className="font-mono text-[9.5px] uppercase tracking-wide text-muted-foreground">
          {CATEGORY_LABELS[category]} ({items.length}):
        </span>
        {items.map((item) => {
          const active = selectedGroupId === item.groupId;
          return (
            <button
              key={item.groupId}
              type="button"
              data-undo-group-option={item.groupId}
              data-undo-group-category={item.category}
              aria-pressed={active}
              onClick={() => {
                setErrorBanner(null);
                setSelectedGroupId(item.groupId);
              }}
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                active
                  ? "border-foreground/30 bg-secondary text-foreground"
                  : "border-border/60 text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.groupId} ({item.fileCount})
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      role="region"
      aria-label="Refactor group review and safe Undo"
      aria-busy={busy || loadingList}
      className="space-y-2 border-b border-border/70 bg-card/40 px-3 py-2.5 text-xs outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="font-medium text-foreground">
            {preview
              ? `Refactor Group: ${preview.groupId} (${preview.entries.length} files)`
              : `Refactor Groups (${allGroups.length})`}
          </div>
          <div className="font-mono text-[10px] text-muted-foreground">
            Atomic group Undo (separate from regular chat Undo)
            {preview
              ? ` · Tests: ${preview.protectingTests.join(", ") || "none"} · staged preserved: ${preview.stagedPaths.length}`
              : " · Select a group to inspect 3-state diff"}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || loadingList}
            aria-label="Refresh refactor groups"
            onClick={() => {
              void loadListing();
              if (selectedGroupId) void loadPreview(selectedGroupId);
            }}
            className="h-7 px-2 text-xs"
          >
            <RefreshCw className={`size-3 ${loadingList ? "animate-spin" : ""}`} />
          </Button>
          {preview && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || isAlreadyRestored}
              aria-label={`Confirm safe Undo ${preview.groupId}`}
              onClick={() => void confirmUndo()}
              className="h-7 gap-1 text-xs"
            >
              <RotateCcw className="size-3" />
              {busy ? "Restoring..." : isAlreadyRestored ? "Restored" : "Undo group"}
            </Button>
          )}
        </div>
      </div>

      {listing && allGroups.length > 0 && (
        <div className="space-y-1 border-t border-border/40 pt-1.5" data-testid="refactor-group-selector">
          {renderGroupButtons(listing.restorable, "restorable")}
          {renderGroupButtons(listing.conflict, "conflict")}
          {renderGroupButtons(listing.restored, "restored")}
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-2.5 py-1.5 text-[11px] text-[#cf8a92]"
        >
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          <span>{errorBanner}</span>
        </div>
      )}

      {receipt && (
        <div
          role="status"
          data-testid="refactor-undo-receipt"
          className="flex items-center gap-1.5 rounded border border-[#8ab89d]/40 bg-[#8ab89d]/10 px-2.5 py-1.5 font-mono text-[11px] text-[#8ab89d]"
        >
          <CheckCircle2 className="size-3 shrink-0" />
          <span>
            Restored {receipt.restoredPaths.length} file(s) · receipt: {receipt.receiptId}
            {receipt.idempotent ? " (idempotent)" : ""}
          </span>
        </div>
      )}

      {preview && (
        <ul className="space-y-1">
          {preview.entries.map((entry) => {
            const showThreeState =
              entry.status === "conflict_manual_edit" || expandedDiffPath === entry.relativePath;
            return (
              <li
                key={entry.relativePath}
                data-undo-file={entry.relativePath}
                data-undo-status={entry.status}
                className="rounded border border-border/60 bg-background/60 px-2 py-1 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2 font-mono">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiffPath((cur) => (cur === entry.relativePath ? null : entry.relativePath))
                    }
                    className="truncate text-left text-foreground hover:underline"
                  >
                    {entry.relativePath}
                  </button>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {entry.changeKind} · {entry.status}
                  </span>
                </div>
                {showThreeState && (
                  <div className="mt-1 grid grid-cols-3 gap-1 font-mono text-[9.5px] text-muted-foreground">
                    <div className="rounded bg-secondary/40 p-1">Before: {entry.beforePreview ?? "absent"}</div>
                    <div className="rounded bg-secondary/40 p-1">Agent: {entry.agentPreview ?? "absent"}</div>
                    <div
                      className={`rounded p-1 ${
                        entry.status === "conflict_manual_edit"
                          ? "bg-[#cf8a92]/10 text-[#cf8a92]"
                          : "bg-secondary/40"
                      }`}
                    >
                      Current: {entry.currentPreview ?? "absent"}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
