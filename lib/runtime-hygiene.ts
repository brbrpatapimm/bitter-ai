import "server-only";

import {
  getLocalFileReadCacheStats,
  invalidateLocalFileReadCache,
  invalidateLocalFileReadCacheForWorkspace,
} from "@/lib/local-fs";
import {
  disposeIdleLspServices,
  disposeLspForWorkspace,
  getActiveLspCounts,
} from "@/lib/lsp-engine";
import { clearLocalLlmDiscoveryCache } from "@/lib/local-llm-hub";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { closeSemanticSearchDb } from "@/lib/semantic-code-search";

export interface RuntimeMemorySnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  readCacheFiles: number;
  readCacheKb: number;
  activeTsLsp: number;
  activeStdioLsp: number;
  uptimeSec: number;
}

export function getRuntimeMemorySnapshot(): RuntimeMemorySnapshot {
  const mem = process.memoryUsage();
  const cache = getLocalFileReadCacheStats();
  const lsp = getActiveLspCounts();
  return {
    rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    readCacheFiles: cache.files,
    readCacheKb: Math.round(cache.bytes / 1024),
    activeTsLsp: lsp.tsServices,
    activeStdioLsp: lsp.stdioClients,
    uptimeSec: Math.round(process.uptime()),
  };
}

/**
 * Releases idle or all transient runtime caches (file read LRU, persistent TypeScript
 * LanguageServices, SQLite code-graph/semantic handles, local LLM cache) so Bitter AI
 * stays crisp and lightweight during all-day desktop sessions.
 */
export function trimIdleRuntimeMemory(aggressive = false): {
  beforeRssMb: number;
  afterRssMb: number;
  freedReadCacheFiles: number;
  disposedTsLsp: number;
  disposedStdioLsp: number;
} {
  const before = getRuntimeMemorySnapshot();
  const cacheBefore = getLocalFileReadCacheStats().files;
  invalidateLocalFileReadCache();
  clearLocalLlmDiscoveryCache();
  const lspRes = disposeIdleLspServices(aggressive ? 0 : 6 * 60 * 1000);
  if (aggressive) {
    try {
      closeCodeGraphDb();
    } catch {
      // Non-fatal
    }
    try {
      closeSemanticSearchDb();
    } catch {
      // Non-fatal
    }
  }
  const after = getRuntimeMemorySnapshot();
  return {
    beforeRssMb: before.rssMb,
    afterRssMb: after.rssMb,
    freedReadCacheFiles: cacheBefore,
    disposedTsLsp: lspRes.disposedTs,
    disposedStdioLsp: lspRes.disposedStdio,
  };
}

/**
 * Releases transient LSP, SQLite code-graph/semantic handles, and file read cache
 * belonging only to `workspaceRoot` when switching away from or closing a workspace.
 * Active resources for other workspaces remain untouched.
 */
export function releaseWorkspaceRuntimeResources(
  workspaceRoot: string,
  baseDataDir?: string
): {
  released: boolean;
  workspaceRoot: string;
  before: RuntimeMemorySnapshot;
  after: RuntimeMemorySnapshot;
  freedReadCacheFiles: number;
} {
  const cleanRoot = (workspaceRoot || "").trim();
  const before = getRuntimeMemorySnapshot();
  if (!cleanRoot) {
    return {
      released: false,
      workspaceRoot: "",
      before,
      after: before,
      freedReadCacheFiles: 0,
    };
  }
  const freedReadCacheFiles = invalidateLocalFileReadCacheForWorkspace(cleanRoot);
  try {
    disposeLspForWorkspace(cleanRoot);
  } catch {
    // Non-fatal
  }
  try {
    closeCodeGraphDb(cleanRoot, baseDataDir);
  } catch {
    // Non-fatal
  }
  try {
    closeSemanticSearchDb(cleanRoot, baseDataDir);
  } catch {
    // Non-fatal
  }
  const after = getRuntimeMemorySnapshot();
  return {
    released: true,
    workspaceRoot: cleanRoot,
    before,
    after,
    freedReadCacheFiles,
  };
}
