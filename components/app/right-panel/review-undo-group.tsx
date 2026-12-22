"use client";

import * as React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import type { RefactorGroupPreview, ReviewUndoReceipt } from "@/lib/checkpoints/review-undo";
import { Button } from "@/components/ui/button";

export function ReviewUndoGroupPanel({
  workspaceRoot,
  groupId,
}: {
  workspaceRoot: string;
  groupId: string;
}) {
  const [preview, setPreview] = React.useState<RefactorGroupPreview | null>(null);
  const [receipt, setReceipt] = React.useState<ReviewUndoReceipt | null>(null);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadPreview = React.useCallback(async () => {
    const res = await fetch(
      `/api/checkpoints/review-undo?workspaceRoot=${encodeURIComponent(workspaceRoot)}&groupId=${encodeURIComponent(groupId)}`,
      { cache: "no-store" }
    );
    if (!res.ok) {
      setErrorBanner(`Preview unavailable (${res.status})`);
      return;
    }
    const data = (await res.json()) as { preview: RefactorGroupPreview };
    setPreview(data.preview);
  }, [workspaceRoot, groupId]);

  React.useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  async function confirmUndo() {
    if (!preview) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/checkpoints/review-undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_undo",
          workspaceRoot,
          groupId,
          previewFingerprint: preview.previewFingerprint,
          receiptKey: `undo-${groupId}-${preview.previewFingerprint}`,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reason?: string;
        receipt?: ReviewUndoReceipt;
        preview?: RefactorGroupPreview;
      };
      if (!res.ok || data.ok === false) {
        setErrorBanner(data.reason || "Undo rejected due to conflict.");
        if (data.preview) setPreview(data.preview);
      } else if (data.receipt) {
        setReceipt(data.receipt);
        await loadPreview();
      }
    } finally {
      setBusy(false);
    }
  }

  if (!preview) return null;

  return (
    <section
      role="region"
      aria-label="Refactor group review and safe Undo"
      className="space-y-2 border-b border-border/70 bg-card/40 px-3 py-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="font-medium text-foreground">
            Group: {preview.groupId} ({preview.entries.length} files)
          </div>
          <div className="font-mono text-[10px] text-muted-foreground">
            Tests: {preview.protectingTests.join(", ") || "none"} · staged preserved:{" "}
            {preview.stagedPaths.length}
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-label={`Confirm safe Undo ${preview.groupId}`}
          onClick={() => void confirmUndo()}
          className="h-7 gap-1 text-xs"
        >
          <RotateCcw className="size-3" />
          Undo group
        </Button>
      </div>

      {errorBanner && (
        <div role="alert" className="flex items-start gap-1.5 rounded border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-2.5 py-1.5 text-[11px] text-[#cf8a92]">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          <span>{errorBanner}</span>
        </div>
      )}

      {receipt && (
        <div role="status" className="rounded border border-[#8ab89d]/40 bg-[#8ab89d]/10 px-2.5 py-1.5 font-mono text-[11px] text-[#8ab89d]">
          Restored {receipt.restoredPaths.length} file(s) · receipt: {receipt.receiptId}
        </div>
      )}

      <ul className="space-y-1">
        {preview.entries.map((entry) => (
          <li
            key={entry.relativePath}
            data-undo-file={entry.relativePath}
            className="rounded border border-border/60 bg-background/60 px-2 py-1 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2 font-mono">
              <span className="truncate text-foreground">{entry.relativePath}</span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {entry.changeKind} · {entry.status}
              </span>
            </div>
            {entry.status === "conflict_manual_edit" && (
              <div className="mt-1 grid grid-cols-3 gap-1 font-mono text-[9.5px] text-muted-foreground">
                <div className="rounded bg-secondary/40 p-1">Before: {entry.beforePreview ?? "absent"}</div>
                <div className="rounded bg-secondary/40 p-1">Agent: {entry.agentPreview ?? "absent"}</div>
                <div className="rounded bg-[#cf8a92]/10 p-1 text-[#cf8a92]">Current: {entry.currentPreview ?? "absent"}</div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
