import { toast } from "sonner";
import type { useConversationsState } from "./use-conversations-state";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";

interface UndoRollbackResult {
  fileRollbackStatus?: string;
  skippedFiles?: unknown[];
}

function reportUndoResult(data: UndoRollbackResult, fileChanges: number, toastId: ReturnType<typeof toast.loading>) {
  if (data.fileRollbackStatus === "partial") {
    const skippedCount = Array.isArray(data.skippedFiles) ? data.skippedFiles.length : 0;
    toast.warning(`Percakapan dikembalikan · ${fileChanges} file dipulihkan · ${skippedCount} file dilewati`, { id: toastId });
  } else if (data.fileRollbackStatus === "unavailable") {
    toast.warning("Percakapan dikembalikan. Checkpoint untuk giliran ini tidak tersedia.", { id: toastId });
  } else if (data.fileRollbackStatus === "failed") {
    toast.warning("Percakapan dikembalikan. Pemulihan file gagal.", { id: toastId });
  } else {
    toast.success(
      fileChanges > 0
        ? `Undo selesai · konteks AI di-reset · ${fileChanges} file dikembalikan`
        : "Undo selesai · konteks AI di-reset bersih",
      { id: toastId }
    );
  }
}

interface ConversationUndoOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationId" | "messages" | "setConversations" | "setActiveConversationId" | "setMessages">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "abortByConvRef" | "setChatError" | "setLatestStreamedMsgId">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd" | "defaultLocalDir">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "wsMetaMap" | "loadWorkspaceFiles">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setActiveQuestion">;
  handleStopStreaming: () => void;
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
    rollbackFiles: boolean
  ): Promise<{ ok: boolean; restoredPrompt?: string }> => {
    if (!activeConversationId) {
      toast.error("No active conversation to undo");
      return { ok: false };
    }
    if (abortByConvRef.current.has(activeConversationId)) {
      handleStopStreaming();
    }
    const toastId = toast.loading("Mengembalikan percakapan & reset konteks AI...");
    const undoIdx = messages.findIndex((m) => m.id === messageId);
    const undoTarget = undoIdx >= 0 ? messages[undoIdx] : undefined;
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "undo_to_point",
          messageId,
          messageIndex: undoIdx >= 0 ? undoIdx : undefined,
          messageContent: undoTarget?.content?.slice(0, 4000),
          rollbackFiles,
          localCwd: getLocalCwd(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Gagal undo percakapan", { id: toastId });
        return { ok: false };
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setChatError(null);
      setActiveQuestion(null);
      setLatestStreamedMsgId(null);

      const restoredCount = Array.isArray(data.restoredFiles) ? data.restoredFiles.length : 0;
      const deletedCount = Array.isArray(data.deletedFiles) ? data.deletedFiles.length : 0;
      const fileChanges = restoredCount + deletedCount;
      if (fileChanges > 0 && activeWorkspaceId) {
        void loadWorkspaceFiles(activeWorkspaceId, localCwd);
      }
      reportUndoResult(data, fileChanges, toastId);
      return {
        ok: true,
        restoredPrompt: typeof data.restoredPrompt === "string" ? data.restoredPrompt : "",
      };
    } catch {
      toast.error("Gagal undo percakapan", { id: toastId });
      return { ok: false };
    }
  };

  return handleUndoToPoint;
}
