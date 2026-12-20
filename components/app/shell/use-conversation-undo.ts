import { toast } from "sonner";
import type { UndoApplyOptions } from "@/components/app/chat/chat-types";
import type { useConversationsState } from "./use-conversations-state";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";

interface UndoRollbackResult {
  fileRollbackStatus?: string | null;
  restoredFiles?: unknown[];
  deletedFiles?: unknown[];
  skippedFiles?: unknown[];
  conflictFiles?: unknown[];
  unchangedFiles?: unknown[];
  failedFiles?: unknown[];
  backupPaths?: unknown[];
}

function countArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function buildUndoParts(data: UndoRollbackResult): { parts: string[]; changed: number; failed: number } {
  const restored = countArray(data.restoredFiles);
  const deleted = countArray(data.deletedFiles);
  const skipped = countArray(data.skippedFiles);
  const failed = countArray(data.failedFiles);
  const unchanged = countArray(data.unchangedFiles);
  const backups = countArray(data.backupPaths);
  const entries: Array<[number, string]> = [
    [restored, "dipulihkan"],
    [deleted, "dihapus"],
    [skipped, "dilewati/konflik"],
    [failed, "gagal"],
    [unchanged, "tidak berubah"],
    [backups, "cadangan disimpan"],
  ];
  const parts = entries.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return { parts, changed: restored + deleted, failed };
}

function reportUndoResult(data: UndoRollbackResult, toastId: ReturnType<typeof toast.loading>) {
  const { parts, changed, failed } = buildUndoParts(data);
  const summary = ["Percakapan dikembalikan", ...parts].join(" · ");
  const status = data.fileRollbackStatus;
  if (status === "partial" || status === "conflict") {
    toast.warning(summary, { id: toastId });
    return;
  }
  if (status === "unavailable") {
    toast.warning("Percakapan dikembalikan. Checkpoint file tidak tersedia atau tidak dapat diverifikasi.", { id: toastId });
    return;
  }
  if (status === "failed") {
    toast.warning(failed > 0 ? summary : "Percakapan dikembalikan. Pemulihan file gagal.", { id: toastId });
    return;
  }
  if (status === "unchanged") {
    toast.success("Percakapan dikembalikan · file sudah sesuai kondisi awal", { id: toastId });
    return;
  }
  toast.success(changed > 0 ? `Undo selesai · konteks AI di-reset · ${parts.join(" · ")}` : "Undo selesai · konteks AI di-reset bersih", { id: toastId });
}

interface ConversationUndoOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationId" | "messages" | "setConversations" | "setActiveConversationId" | "setMessages">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "abortByConvRef" | "setChatError" | "setLatestStreamedMsgId">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd" | "defaultLocalDir">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "wsMetaMap" | "loadWorkspaceFiles">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setActiveQuestion">;
  handleStopStreaming: () => void;
}

function buildUndoRequestBody(params: {
  messageId: string;
  messageIndex: number;
  messageContent?: string;
  rollbackFiles: boolean;
  localCwd?: string;
  options?: UndoApplyOptions;
}) {
  const { messageId, messageIndex, messageContent, rollbackFiles, localCwd, options } = params;
  const resolvedIndex = options?.messageIndex !== undefined ? options.messageIndex : messageIndex;
  return {
    action: "undo_to_point",
    messageId,
    messageIndex: resolvedIndex >= 0 ? resolvedIndex : undefined,
    messageContent,
    rollbackFiles,
    localCwd,
    ...(options?.previewHashes ? { previewHashes: options.previewHashes } : {}),
    ...(options?.previewScope ? { previewScope: options.previewScope } : {}),
    ...(options?.forcePaths?.length ? { forcePaths: options.forcePaths } : {}),
    ...(options?.allowLegacy ? { allowLegacy: true } : {}),
  };
}

export function useConversationUndo({ conversation, stream, desktop, workspace, presentation, handleStopStreaming }: ConversationUndoOptions) {
  const { activeConversationId, messages, setMessages } = conversation;
  const { abortByConvRef, setChatError, setLatestStreamedMsgId } = stream;
  const { isDesktop, terminalMode, localCwd, defaultLocalDir } = desktop;
  const { activeWorkspaceId, wsMetaMap, loadWorkspaceFiles } = workspace;
  const { setActiveQuestion } = presentation;

  const getLocalCwd = () => {
    if (!isDesktop || terminalMode !== "local") return undefined;
    return (activeWorkspaceId ? wsMetaMap[activeWorkspaceId]?.localPath : undefined) || localCwd || defaultLocalDir;
  };

  const handleUndoToPoint = async (
    messageId: string,
    rollbackFiles: boolean,
    options?: UndoApplyOptions
  ): Promise<{ ok: boolean; restoredPrompt?: string; requiresFreshPreview?: boolean }> => {
    if (!activeConversationId) {
      toast.error("No active conversation to undo");
      return { ok: false };
    }
    if (abortByConvRef.current.has(activeConversationId)) handleStopStreaming();
    const toastId = toast.loading("Mengembalikan percakapan & reset konteks AI...");
    const messageIndex = options?.messageIndex !== undefined ? options.messageIndex : messages.findIndex((m) => m.id === messageId);
    const messageContent = messageIndex >= 0 ? messages[messageIndex]?.content?.slice(0, 4000) : undefined;
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildUndoRequestBody({
          messageId, messageIndex, messageContent, rollbackFiles, localCwd: getLocalCwd(), options,
        })),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Gagal undo percakapan", { id: toastId });
        return { ok: false, requiresFreshPreview: Boolean(data?.requiresFreshPreview) };
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setChatError(null);
      setActiveQuestion(null);
      setLatestStreamedMsgId(null);
      if (countArray(data.restoredFiles) + countArray(data.deletedFiles) > 0 && activeWorkspaceId) {
        void loadWorkspaceFiles(activeWorkspaceId, localCwd);
      }
      reportUndoResult(data, toastId);
      return { ok: true, restoredPrompt: typeof data.restoredPrompt === "string" ? data.restoredPrompt : "" };
    } catch {
      toast.error("Gagal undo percakapan", { id: toastId });
      return { ok: false };
    }
  };

  return handleUndoToPoint;
}
