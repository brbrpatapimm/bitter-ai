import "server-only";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { isExactLoopbackHost } from "@/lib/request-security";

function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function isLoopbackIp(raw: string): boolean {
  const clean = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1";
}

/**
 * Guards Bitter AI's local MCP endpoints strictly to loopback connections.
 * Allows loopback-only `x-forwarded-for` values because Next.js 15 `base-server.js`
 * populates `x-forwarded-for` with `socket.remoteAddress` (e.g. `127.0.0.1` or `::1`).
 * Any non-loopback proxy hop is still strictly rejected.
 */
export function isLoopbackMcpRequest(request: Request): boolean {
  if (!isLocalDesktopRuntime()) return false;
  if (!isExactLoopbackHost((request.headers.get("host") || "").trim())) return false;

  const xff = (request.headers.get("x-forwarded-for") || "").trim();
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length === 0 || !hops.every(isLoopbackIp)) return false;
  }

  const origin = (request.headers.get("origin") || "").trim();
  if (origin && !isLoopbackOrigin(origin)) return false;

  const secFetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") return false;
  return true;
}
