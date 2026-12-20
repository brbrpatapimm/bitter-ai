"use client";

import * as React from "react";
import { AlertTriangle, ChevronDown, ChevronRight, FileText, Loader2, Trash2 } from "lucide-react";
import type { UndoPreviewEntryItem, UndoPreviewPayload } from "./chat-types";

const REASON_LABELS: Record<string, string> = {
  external_or_manual_edit: "Diedit manual atau di luar giliran ini",
  concurrent_external_edit_after_write: "Diedit eksternal tepat setelah penulisan agen",
  partial_chain_stopped_at_conflict: "Dipulihkan sebagian — berhenti pada konflik giliran lebih lama",
  created_file_modified: "File baru telah diedit setelah dibuat agen",
  deleted_file_recreated: "File yang dihapus telah dibuat ulang",
  file_deleted_externally: "File telah dihapus di luar giliran ini",
  modified_by_newer_turn_or_chat: "Diubah giliran atau chat lain yang lebih baru",
  legacy_checkpoint_no_after_hash: "Checkpoint lama tanpa hash akhir",
  incomplete_operation_needs_review: "Operasi belum selesai saat crash",
  corrupt_or_missing_backup: "Salinan cadangan hilang atau rusak",
  outside_workspace: "Di luar workspace",
  symlink_escape: "Tautan simbolik keluar workspace",
  already_at_before_state: "Isi sudah sama seperti kondisi awal",
  verified_restore: "Akan dipulihkan persis ke kondisi awal",
  verified_delete: "File baru hasil agen akan dihapus",
};

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function PreviewRow({
  entry,
  forced,
  onToggleForce,
  disabled,
}: {
  entry: UndoPreviewEntryItem;
  forced: boolean;
  onToggleForce: (targetPath: string) => void;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const isConflict =
    entry.category === "conflict" ||
    entry.category === "legacy_unverified" ||
    entry.category === "incomplete_operation";
  const isDelete = entry.category === "delete";
  const hasDiff = Boolean(entry.diffPreview);

  return (
    <div className="rounded-md border border-border/80 bg-background/60 px-2.5 py-2 text-[11px]">
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => hasDiff && setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
        >
          {hasDiff ? (
            expanded ? <ChevronDown className="mt-0.5 size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
          ) : isConflict ? (
            <AlertTriangle className="mt-0.5 size-3 shrink-0 text-amber-500" />
          ) : isDelete ? (
            <Trash2 className="mt-0.5 size-3 shrink-0 text-rose-500" />
          ) : (
            <FileText className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-foreground">{entry.relativePath}</span>
            <span className="block text-[10px] text-text-secondary">
              {REASON_LABELS[entry.reason] ?? entry.reason}
              {" · "}
              {entry.currentIsBinary || entry.beforeIsBinary ? "Biner" : "Teks"}
              {" · "}
              {formatBytes(entry.currentExisted ? entry.currentSizeBytes : null)}
              {" → "}
              {entry.beforeExisted ? formatBytes(entry.beforeSizeBytes) : "dihapus"}
            </span>
          </span>
        </button>
      </div>
      {isConflict && entry.canForceRestore && (
        <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-[10px] text-text-secondary">
          <input
            type="checkbox"
            checked={forced}
            disabled={disabled}
            onChange={() => onToggleForce(entry.targetPath)}
            className="accent-foreground"
          />
          <span>
            {forced
              ? "Paksa pulihkan (versi sekarang disimpan ke cadangan)"
              : "Pertahankan versi sekarang (bawaan aman)"}
          </span>
        </label>
      )}
      {expanded && entry.diffPreview && (
        <pre className="mt-2 max-h-40 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[10px] leading-relaxed text-foreground">
          {entry.diffPreview}
        </pre>
      )}
    </div>
  );
}

export function UndoPreviewPanel({
  preview,
  loading,
  error,
  forceSet,
  onToggleForce,
  onRetryPreview,
  onUndoChatOnly,
  disabled,
}: {
  preview: UndoPreviewPayload | null;
  loading: boolean;
  error: string | null;
  forceSet: Set<string>;
  onToggleForce: (targetPath: string) => void;
  onRetryPreview?: () => void;
  onUndoChatOnly?: () => void;
  disabled: boolean;
}) {
  if (loading) {
    return (
      <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[11px] text-text-secondary">
        <Loader2 className="size-3.5 animate-spin" />
        <span>Memeriksa perubahan file & konflik...</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="mt-2.5 space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
        <p>Pratinjau tidak tersedia: {error}</p>
        <div className="flex flex-wrap gap-2">
          {onRetryPreview && (
            <button
              type="button"
              disabled={disabled}
              onClick={onRetryPreview}
              className="rounded border border-amber-400/50 px-2 py-0.5 text-[10px] font-medium hover:bg-amber-500/20"
            >
              Muat ulang pratinjau
            </button>
          )}
          {onUndoChatOnly && (
            <button
              type="button"
              disabled={disabled}
              onClick={onUndoChatOnly}
              className="rounded border border-border px-2 py-0.5 text-[10px] font-medium text-foreground hover:bg-secondary/60"
            >
              Undo chat saja
            </button>
          )}
        </div>
      </div>
    );
  }
  if (!preview || preview.entries.length === 0) return null;

  const groups: Array<{ title: string; items: UndoPreviewEntryItem[] }> = [
    { title: `Akan dipulihkan (${preview.summary.restore})`, items: preview.entries.filter((e) => e.category === "restore") },
    { title: `Akan dihapus (${preview.summary.delete})`, items: preview.entries.filter((e) => e.category === "delete") },
    {
      title: `Konflik & perlu ditinjau (${preview.summary.conflict + preview.summary.legacyUnverified + preview.summary.incompleteOperation})`,
      items: preview.entries.filter((e) => e.category === "conflict" || e.category === "legacy_unverified" || e.category === "incomplete_operation"),
    },
    { title: `Tanpa salinan cadangan (${preview.summary.missingBackup})`, items: preview.entries.filter((e) => e.category === "missing_backup") },
    { title: `Tidak berubah (${preview.summary.unchanged})`, items: preview.entries.filter((e) => e.category === "unchanged") },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="mt-2.5 max-h-56 space-y-2.5 overflow-y-auto rounded-lg border border-border bg-secondary/20 p-2.5">
      {groups.map((group) => (
        <div key={group.title} className="space-y-1">
          <div className="text-[10px] font-medium uppercase tracking-wide text-text-secondary">
            {group.title}
          </div>
          {group.items.map((item) => (
            <PreviewRow
              key={item.targetPath}
              entry={item}
              forced={forceSet.has(item.targetPath)}
              onToggleForce={onToggleForce}
              disabled={disabled}
            />
          ))}
        </div>
      ))}
      {preview.retention && (
        <p className="border-t border-border/60 pt-1.5 text-[10px] text-text-secondary">
          Retensi: {preview.retention.count}/{preview.retention.maxCount} checkpoint · maks {preview.retention.maxAgeDays} hari
          {preview.retention.protectedCount > 0 ? ` · ${preview.retention.protectedCount} dilindungi` : ""}
        </p>
      )}
    </div>
  );
}
