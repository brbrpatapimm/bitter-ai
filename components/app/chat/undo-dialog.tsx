"use client";

import * as React from "react";
import { Loader2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChatPaneProps, UndoPreviewPayload, UndoTarget } from "./chat-types";
import { UndoPreviewPanel } from "./undo-preview-panel";
import type { ChatComposerState } from "./use-chat-composer";

export function useChatUndo() {
  const [undoTarget, setUndoTarget] = React.useState<UndoTarget | null>(null);
  const [undoRollbackFiles, setUndoRollbackFiles] = React.useState(true);
  const [undoBusy, setUndoBusy] = React.useState(false);

  React.useEffect(() => {
    if (!undoTarget || undoBusy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUndoTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoTarget, undoBusy]);

  return { undoTarget, setUndoTarget, undoRollbackFiles, setUndoRollbackFiles, undoBusy, setUndoBusy };
}

export function UndoDialog({ props, undo, draft }: {
  props: Pick<ChatPaneProps, "activeConversation" | "isDesktop" | "localCwd" | "onUndoToPoint">;
  undo: ReturnType<typeof useChatUndo>;
  draft: Pick<ChatComposerState, "setInput" | "setCursorPos" | "composerRef">;
}) {
  const { activeConversation, isDesktop, localCwd, onUndoToPoint } = props;
  const { undoTarget, setUndoTarget, undoRollbackFiles, setUndoRollbackFiles, undoBusy, setUndoBusy } = undo;
  const { setInput, setCursorPos, composerRef } = draft;
  const [preview, setPreview] = React.useState<UndoPreviewPayload | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = React.useState(0);
  const [forcePaths, setForcePaths] = React.useState<string[]>([]);

  React.useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    setForcePaths([]);
    if (!undoTarget || !isDesktop || !localCwd || !activeConversation?.id || undoTarget.editedFilesAfter <= 0) {
      setPreviewLoading(false);
      return;
    }
    const controller = new AbortController();
    setPreviewLoading(true);
    fetch(`/api/conversations/${activeConversation.id}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        action: "undo_preview",
        messageId: undoTarget.messageId,
        messageIndex: undoTarget.messageIndex,
        messageContent: undoTarget.content?.slice(0, 4000),
        localCwd,
      }),
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok || !data?.ok) {
          setPreviewError(data?.error || "Failed to load rollback preview");
          return;
        }
        setPreview(data as UndoPreviewPayload);
      })
      .catch((err) => {
        if (err?.name !== "AbortError") setPreviewError("Failed to load rollback preview");
      })
      .finally(() => setPreviewLoading(false));
    return () => controller.abort();
  }, [undoTarget, activeConversation?.id, isDesktop, localCwd, previewNonce]);

  const forceSet = React.useMemo(() => new Set(forcePaths), [forcePaths]);
  const toggleForce = (targetPath: string) => {
    setForcePaths((prev) =>
      prev.includes(targetPath) ? prev.filter((p) => p !== targetPath) : [...prev, targetPath]
    );
  };

  if (!undoTarget) return null;
  const showFileControls = isDesktop && Boolean(localCwd) && undoTarget.editedFilesAfter > 0;
  const blockFileConfirm = showFileControls && undoRollbackFiles && (previewLoading || Boolean(previewError) || !preview);

  const runUndo = async (rollbackFilesFlag: boolean) => {
    if (!onUndoToPoint || !undoTarget) return;
    setUndoBusy(true);
    try {
      const res = rollbackFilesFlag && preview
        ? await onUndoToPoint(undoTarget.messageId, true, {
            messageIndex: undoTarget.messageIndex,
            previewHashes: preview.previewHashes,
            previewScope: preview.previewScope,
            ...(forcePaths.length > 0 ? { forcePaths } : {}),
          })
        : await onUndoToPoint(undoTarget.messageId, rollbackFilesFlag);
      if (res.requiresFreshPreview) {
        setPreviewError("File or message scope changed since preview. Refresh preview to continue.");
        setPreview(null);
        return;
      }
      if (res.ok) {
        const restored = res.restoredPrompt ?? undoTarget.content;
        setUndoTarget(null);
        if (restored) {
          setInput(restored);
          setCursorPos(restored.length);
          window.requestAnimationFrame(() => {
            const el = composerRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(restored.length, restored.length);
            }
          });
        }
      }
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={() => { if (!undoBusy) setUndoTarget(null); }}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-border bg-card p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <RotateCcw className="size-4 text-foreground" />
            <h3 className="text-sm font-semibold text-foreground">Undo to this point?</h3>
          </div>
          <button
            type="button"
            disabled={undoBusy}
            onClick={() => setUndoTarget(null)}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-text-secondary">
          {undoTarget.removedCount} message{undoTarget.removedCount === 1 ? "" : "s"} from this point
          onward will be removed and the AI session context will reset — the agent will not remember
          replies after this point. Your prompt will be restored to the input box.
        </p>

        {undoTarget.content && (
          <div className="mt-3 rounded-lg border border-border bg-background/70 px-3 py-2 text-xs text-foreground">
            <p className="line-clamp-3 whitespace-pre-wrap break-words">{undoTarget.content}</p>
          </div>
        )}

        {showFileControls && (
          <>
            <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2.5 text-xs text-foreground">
              <input
                type="checkbox"
                checked={undoRollbackFiles}
                disabled={undoBusy}
                onChange={(e) => setUndoRollbackFiles(e.target.checked)}
                className="mt-0.5 accent-foreground"
              />
              <span className="leading-relaxed">
                <span className="font-medium">Restore workspace file changes</span>
                <span className="block text-[11px] text-text-secondary">
                  Roll back automatic checkpoints for {undoTarget.editedFilesAfter} edited{" "}
                  {undoTarget.editedFilesAfter === 1 ? "file" : "files"} after this point.
                </span>
              </span>
            </label>
            {undoRollbackFiles && (
              <UndoPreviewPanel
                preview={preview}
                loading={previewLoading}
                error={previewError}
                forceSet={forceSet}
                onToggleForce={toggleForce}
                onRetryPreview={() => setPreviewNonce((n) => n + 1)}
                onUndoChatOnly={() => {
                  setUndoRollbackFiles(false);
                  void runUndo(false);
                }}
                disabled={undoBusy}
              />
            )}
          </>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={undoBusy} onClick={() => setUndoTarget(null)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={undoBusy || blockFileConfirm}
            onClick={() => void runUndo(undoRollbackFiles)}
          >
            {undoBusy ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                Processing...
              </>
            ) : (
              <>
                <RotateCcw className="mr-1.5 size-3.5" />
                Undo to this point
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
