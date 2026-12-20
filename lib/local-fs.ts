import "server-only";

export {
  isLocalDesktopRuntime,
  getDefaultLocalCwd,
  resolveLocalPath,
  listLocalEntries,
  readLocalImageAsDataUrl,
  listLocalWorkspaceFiles,
  deleteLocalFileSafe,
  MAX_EAGER_WORKSPACE_CONTENT_BYTES,
  type LocalWorkspaceFileEntry,
} from "@/lib/local-fs/paths";
export {
  invalidateLocalFileReadCache,
  invalidateLocalFileReadCacheForWorkspace,
  getLocalFileReadCacheStats,
  readLocalFile,
  computeLineHash,
  formatFileWithLineNumbers,
  formatFileWithHashAnchors,
  writeLocalFile,
} from "@/lib/local-fs/read-write";
export {
  normalizeWindowsPowerShellCommand,
  detectUnsupportedBashInWindows,
  resolveAdaptiveCommandTimeoutMs,
  buildSanitizedChildEnv,
  killCommandProcessTree,
  prewarmLocalShellWorker,
  shutdownWarmPowerShellWorker,
  executeLocalShellCommand,
} from "@/lib/local-fs/shell-command";
