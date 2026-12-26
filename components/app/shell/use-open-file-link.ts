import * as React from "react";
import { toast } from "sonner";
import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import { type RightTab } from "@/components/app/right-panel";
import type { WorkspaceFileData } from "@/lib/types";

import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";

interface OpenFileLinkOptions {
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "files" | "activeWorkspaceId" | "setSelectedFilePath" | "setFiles">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "localCwd" | "defaultLocalDir">;
  setShowEditor: React.Dispatch<React.SetStateAction<boolean>>;
  setRightTab: React.Dispatch<React.SetStateAction<RightTab>>;
}

function decodeLocalFileHref(rawHref: string) {
  // Decode file:///C:/Users/.../JsonUtil.java#L12-L40 -> C:\Users\...\JsonUtil.java
  const withoutHash = rawHref.split("#")[0] || rawHref;
  let decoded = withoutHash.replace(/^file:\/\//i, "");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw if malformed URI percent-encoding
  }
  if (/^\/[A-Za-z]:\//.test(decoded)) {
    decoded = decoded.slice(1);
  }
  return decoded;
}

function findWorkspaceFile(currentFiles: WorkspaceFileData[], normFwd: string) {
  // 1. Check already-loaded workspace files first (exact path match before longest suffix match)
  const targetLow = normFwd.toLowerCase();
  let matched = currentFiles.find((f) => {
    const p = f.path.replace(/\\/g, "/").toLowerCase();
    const sp = (f.storage_path || "").replace(/\\/g, "/").toLowerCase();
    return p === targetLow || sp === targetLow;
  });
  if (!matched) {
    let bestLen = -1;
    for (const f of currentFiles) {
      const p = f.path.replace(/\\/g, "/").toLowerCase();
      if (p.length > bestLen && targetLow.endsWith(`/${p}`)) {
        matched = f;
        bestLen = p.length;
      }
    }
  }
  return matched;
}

export function useOpenFileLink({
  workspace,
  desktop,
  setShowEditor,
  setRightTab,
}: OpenFileLinkOptions) {
  const { files, activeWorkspaceId, setSelectedFilePath, setFiles } = workspace;
  const { isDesktop, localCwd, defaultLocalDir } = desktop;

  const filesRef = React.useRef(files);
  filesRef.current = files;

  const handleOpenFileLink = React.useCallback(
    async (rawHref: string) => {
      if (!rawHref) return;
      const decoded = decodeLocalFileHref(rawHref);
      const normFwd = decoded.replace(/\\/g, "/");
      const normWin = decoded.replace(/\//g, "\\");

      const matched = findWorkspaceFile(filesRef.current, normFwd);
      if (matched && matched.content.length > 0) {
        setSelectedFilePath(matched.path);
        setShowEditor(true);
        setRightTab("files");
        return;
      }

      // 2. Load on demand via /api/local/files?file=... in desktop mode
      if (isDesktop) {
        try {
          const qs = new URLSearchParams({
            file: normWin,
            cwd: localCwd || defaultLocalDir || "",
            workspaceId: activeWorkspaceId || "local",
          });
          const res = await fetch(`/api/local/files?${qs.toString()}`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as {
              kind?: "file" | "directory" | "binary_or_large";
              file?: WorkspaceFileData;
              path?: string;
            };
            if (data.kind === "file" && data.file) {
              const loadedFile = data.file;
              setFiles((prev) => {
                const exists = prev.some((f) => f.path === loadedFile.path);
                return exists
                  ? prev.map((f) => (f.path === loadedFile.path ? loadedFile : f))
                  : [loadedFile, ...prev];
              });
              setSelectedFilePath(loadedFile.path);
              setShowEditor(true);
              setRightTab("files");
              return;
            }
            if ((data.kind === "directory" || data.kind === "binary_or_large") && isTauriDesktop()) {
              await invokeTauri("open_in_explorer", { path: data.path || normWin });
              return;
            }
          }
          // Fallback: reveal in OS File Explorer only if the file actually exists
          if (isTauriDesktop()) {
            try {
              await invokeTauri("open_in_explorer", { path: normWin });
              return;
            } catch {
              // Fall through to error toast
            }
          }
        } catch {
          // Fall through to error toast
        }
      }
      if (matched) {
        setSelectedFilePath(matched.path);
        setShowEditor(true);
        setRightTab("files");
        return;
      }
      toast.error(`Could not open file: ${decoded.split(/[\\/]/).pop() || decoded}`);
    },
    [isDesktop, localCwd, defaultLocalDir, activeWorkspaceId, setFiles, setRightTab, setSelectedFilePath, setShowEditor]
  );

  return {
    handleOpenFileLink,
  };
}
