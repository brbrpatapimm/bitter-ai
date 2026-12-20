import "server-only";
import type { CachedToolsEntry, McpInspectionResult, PersistentStdioSession } from "./types";

const gMcp = globalThis as unknown as {
  __bitterMcpToolsCache?: Map<string, CachedToolsEntry>;
  __bitterMcpInFlight?: Map<string, Promise<McpInspectionResult>>;
  __bitterMcpStdioSessions?: Map<string, PersistentStdioSession>;
  __bitterMcpShutdownHooked?: boolean;
};

if (!gMcp.__bitterMcpToolsCache) gMcp.__bitterMcpToolsCache = new Map<string, CachedToolsEntry>();
if (!gMcp.__bitterMcpInFlight) gMcp.__bitterMcpInFlight = new Map<string, Promise<McpInspectionResult>>();
if (!gMcp.__bitterMcpStdioSessions) gMcp.__bitterMcpStdioSessions = new Map<string, PersistentStdioSession>();

export const toolsCache = gMcp.__bitterMcpToolsCache;
export const inspectInFlight = gMcp.__bitterMcpInFlight;
export const stdioSessions = gMcp.__bitterMcpStdioSessions;

export function closeMcpStdioSession(serverId?: string): void {
  if (serverId) {
    const existing = stdioSessions.get(serverId);
    if (existing) {
      stdioSessions.delete(serverId);
      existing.close();
    }
    return;
  }
  for (const [id, session] of stdioSessions.entries()) {
    stdioSessions.delete(id);
    session.close();
  }
}

if (!gMcp.__bitterMcpShutdownHooked) {
  gMcp.__bitterMcpShutdownHooked = true;
  process.once("exit", () => closeMcpStdioSession());
}

export function invalidateMcpToolsCache(serverId?: string): void {
  if (serverId) {
    toolsCache.delete(serverId);
    closeMcpStdioSession(serverId);
  } else {
    toolsCache.clear();
    closeMcpStdioSession();
  }
}

export function getCachedMcpStatusMap(): Record<string, McpInspectionResult> {
  const out: Record<string, McpInspectionResult> = {};
  for (const [id, entry] of toolsCache.entries()) out[id] = entry.result;
  return out;
}

export function getActiveStdioMcpSessionCount(): number {
  let count = 0;
  for (const s of stdioSessions.values()) if (!s.closed) count++;
  return count;
}
