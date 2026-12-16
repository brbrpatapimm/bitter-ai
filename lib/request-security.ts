import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const DANGEROUS_ENV_VAR_NAMES = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "PSMODULEPATH",
  "ELECTRON_RUN_AS_NODE",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "HOME",
  "USERPROFILE",
]);

/**
 * Exact loopback host check (e.g. "localhost", "localhost:3000", "127.0.0.1:3000", "[::1]:3000").
 * Strictly rejects prefix/subdomain spoofing like "localhost.attacker.com" or userinfo "@".
 */
export function isExactLoopbackHost(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed || trimmed.includes("@") || trimmed.includes("/") || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return false;
    }
    const h = parsed.hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Returns the canonical local loopback origin for internal/desktop requests without trusting
 * attacker-controlled X-Forwarded-Host / X-Forwarded-Proto headers.
 */
export function getTrustedOrigin(request: Request): string {
  const configuredSite = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const reqUrl = new URL(request.url);
  const rawHost = (request.headers.get("host") || reqUrl.host || "").trim();

  if (isLocalDesktopRuntime()) {
    const port = process.env.PORT || reqUrl.port || "3000";
    if (isExactLoopbackHost(rawHost)) {
      try {
        const parsed = new URL(`http://${rawHost}`);
        return `http://${parsed.hostname}:${parsed.port || port}`;
      } catch {
        // fall through to canonical loopback
      }
    }
    return `http://127.0.0.1:${port}`;
  }

  if (configuredSite) {
    try {
      const site = new URL(configuredSite);
      if (site.protocol === "https:" || site.protocol === "http:") {
        return site.origin;
      }
    } catch {
      // fall through
    }
  }

  const proto = reqUrl.protocol === "https:" ? "https:" : "http:";
  if (rawHost && !rawHost.startsWith("0.0.0.0") && !rawHost.includes("@") && !rawHost.includes("/")) {
    try {
      const parsed = new URL(`${proto}//${rawHost}`);
      return parsed.origin;
    } catch {
      // fall through
    }
  }
  return reqUrl.origin.replace("0.0.0.0", "localhost");
}

/**
 * Validates that a cookie-authenticated state-changing request originates from the exact same origin
 * and does not use a CORS-safelisted simple Content-Type (such as text/plain) to bypass preflight.
 */
export function verifySameOriginMutation(request: Request): { ok: boolean; reason?: string } {
  const method = (request.method || "GET").toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  // 1. Block cross-site and same-site (including cross-port localhost) browser fetches
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return { ok: false, reason: `Rejected Sec-Fetch-Site: ${secFetchSite}` };
  }

  // 2. If Origin header is present, require exact host (hostname + port) equality
  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    if (originHeader === "null") {
      return { ok: false, reason: "Rejected null Origin" };
    }
    try {
      const originUrl = new URL(originHeader);
      const reqUrl = new URL(request.url);
      const expectedHost = (request.headers.get("host") || reqUrl.host || "").trim().toLowerCase();
      if (!expectedHost || originUrl.host.toLowerCase() !== expectedHost) {
        return { ok: false, reason: "Origin host mismatch" };
      }
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
  }

  // 3. Reject CORS-safelisted simple Content-Types (e.g. text/plain, form-urlencoded) on JSON endpoints
  const contentType = request.headers.get("content-type")?.trim().toLowerCase() || "";
  if (contentType) {
    const allowed =
      contentType.startsWith("application/json") ||
      contentType.startsWith("multipart/form-data") ||
      contentType.startsWith("application/octet-stream");
    if (!allowed) {
      return { ok: false, reason: `Disallowed Content-Type: ${contentType}` };
    }
  }

  return { ok: true };
}

/**
 * Checks whether an IP literal or hostname resolves to a private, loopback, or link-local address.
 */
function decodeMappedIpv6Octets(h: string): [number, number, number, number] | null {
  if (!h.startsWith("::ffff:")) return null;
  const tail = h.slice("::ffff:".length);
  const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
  if (dotted) {
    return [Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4])];
  }
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (hexPair) {
    const hi = Number.parseInt(hexPair[1], 16);
    const lo = Number.parseInt(hexPair[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // AWS/GCP/Azure link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

export function isPrivateOrLinkLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "0.0.0.0" ||
    h === "::" ||
    h === "::1" ||
    h === "metadata.google.internal"
  ) {
    return true;
  }

  // IPv4 literal check
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4 && isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]))) {
    return true;
  }

  // IPv6 ULA (fc00::/7) / link-local (fe80::/10) / IPv4-mapped (decimal + WHATWG hex)
  if (h.includes(":")) {
    const mapped = decodeMappedIpv6Octets(h);
    if (mapped && isPrivateIpv4(mapped[0], mapped[1])) {
      return true;
    }
    if (
      /^fe[89ab][0-9a-f](?::|$)/.test(h) ||
      h.startsWith("fc") ||
      h.startsWith("fd")
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates outbound HTTP(S) URLs for MCP servers, custom gateways, etc.
 * Blocks non-HTTP(S) schemes, credentials in URL, cloud metadata/link-local IPs,
 * and (outside local desktop mode) all private/loopback targets.
 */
export function validateOutboundHttpUrl(
  rawUrl: string,
  options?: { allowLoopbackInDesktop?: boolean }
): { ok: boolean; normalized?: string; error?: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http:// and https:// URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed" };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const mappedOctets = decodeMappedIpv6Octets(host);
  const isMappedMetadata = Boolean(mappedOctets && mappedOctets[0] === 169 && mappedOctets[1] === 254);
  // Always block cloud metadata & link-local (169.254.x.x / metadata.google.internal / fe80::/10)
  if (
    host.startsWith("169.254.") ||
    host === "metadata.google.internal" ||
    /^fe[89ab][0-9a-f](?::|$)/.test(host) ||
    isMappedMetadata
  ) {
    return { ok: false, error: "Link-local and cloud metadata hosts are blocked" };
  }

  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (isLoopback) {
    if (options?.allowLoopbackInDesktop && isLocalDesktopRuntime()) {
      return { ok: true, normalized: parsed.href };
    }
    return { ok: false, error: "Loopback targets are only permitted in local desktop mode" };
  }

  if (isPrivateOrLinkLocalHostname(host)) {
    return { ok: false, error: "Private network targets are blocked" };
  }

  if (!isLocalDesktopRuntime() && parsed.protocol !== "https:") {
    return { ok: false, error: "Only https:// URLs are allowed in hosted mode" };
  }

  return { ok: true, normalized: parsed.href };
}

/**
 * Strictly validates GitHub skill installation inputs:
 * permits owner/repo shorthand or https:// URLs strictly on github.com / raw.githubusercontent.com.
 */
export function isAllowedGitHubSkillSource(rawInput: string): boolean {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2000) return false;

  // Allow safe shorthand like "owner/repo", "owner/repo/path/to/skill", or "owner/repo@ref"
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_./@-]*)?$/.test(trimmed) && !trimmed.includes("..")) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === "github.com" || host === "raw.githubusercontent.com";
  } catch {
    return false;
  }
}

/**
 * Strictly validates a local loopback LLM base URL (no query, hash, userinfo, or external host).
 */
export function validateLocalLoopbackBaseUrl(rawUrl: string): { ok: boolean; normalized?: string; error?: string } {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, error: "Loopback base URL must not contain query strings or fragments" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid loopback URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// or https:// is allowed" };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: "Loopback base URL must not contain credentials, query strings, or fragments" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    return { ok: false, error: "Custom local LLM URL must target localhost or 127.0.0.1" };
  }
  return { ok: true, normalized: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` };
}

/**
 * Rejects dangerous process-injection environment variable names.
 */
export function isDangerousEnvVarName(name: string): boolean {
  return DANGEROUS_ENV_VAR_NAMES.has(name.trim().toUpperCase());
}

/**
 * Checks whether a path is a Windows UNC network path (\\host\share or //host/share).
 */
export function isUncPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  return trimmed.startsWith("\\\\") || trimmed.startsWith("//");
}

/**
 * Resolves a path strictly inside `rootDir` (rejecting UNC paths, traversal outside root,
 * and symlinks escaping root). Works for both existing and not-yet-created leaf files.
 */
export function resolvePathConfinedToRoot(
  targetPath: string,
  rootDir: string
): { ok: boolean; resolved?: string; error?: string } {
  if (!targetPath || !rootDir) {
    return { ok: false, error: "Path and workspace root are required" };
  }
  if (isUncPath(targetPath) || isUncPath(rootDir)) {
    return { ok: false, error: "Network UNC paths are not allowed" };
  }

  const normalizedRoot = path.resolve(rootDir);
  let realRoot = normalizedRoot;
  try {
    if (fs.existsSync(normalizedRoot)) {
      realRoot = fs.realpathSync(normalizedRoot);
    }
  } catch {
    return { ok: false, error: "Invalid workspace root" };
  }

  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(realRoot, targetPath);

  // Walk up to nearest existing ancestor to catch symlink escapes even for new files
  let probe = candidate;
  const suffixParts: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    suffixParts.unshift(path.basename(probe));
    probe = parent;
  }

  let realCandidate = candidate;
  try {
    if (fs.existsSync(probe)) {
      const realAnchor = fs.realpathSync(probe);
      realCandidate = suffixParts.length > 0 ? path.join(realAnchor, ...suffixParts) : realAnchor;
    }
  } catch {
    return { ok: false, error: "Failed to resolve target path" };
  }

  const isWin = process.platform === "win32";
  const a = isWin ? realRoot.toLowerCase() : realRoot;
  const b = isWin ? realCandidate.toLowerCase() : realCandidate;
  const rel = path.relative(a, b);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, error: "Path escapes the authorized workspace root" };
  }

  return { ok: true, resolved: realCandidate };
}

/**
 * Resolves a path through symlinks/junctions (walking up to the nearest existing ancestor
 * when the leaf does not exist yet) so sensitive-directory checks cannot be bypassed via symlinks.
 */
function resolveRealPathOrAncestor(targetPath: string): string {
  const normalized = path.resolve(targetPath);
  let probe = normalized;
  const suffixParts: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    suffixParts.unshift(path.basename(probe));
    probe = parent;
  }
  try {
    if (fs.existsSync(probe)) {
      const realAnchor = fs.realpathSync(probe);
      return suffixParts.length > 0 ? path.join(realAnchor, ...suffixParts) : realAnchor;
    }
  } catch {
    // Fall back to normalized path
  }
  return normalized;
}

/**
 * Rejects writes/reads into sensitive host agent/system config directories (e.g. ~/.bitter-ai, ~/.claude, ~/.ssh),
 * resolving symlinks/junctions along the path so symlinked workspaces or links cannot bypass the guard.
 */
export function isSensitiveHostConfigDir(dirPath: string): boolean {
  const home = os.homedir();
  if (!home) return false;
  const candidates = [path.resolve(dirPath), resolveRealPathOrAncestor(dirPath)];
  const blocked = [
    path.join(home, ".bitter-ai"),
    path.join(home, ".claude"),
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".gnupg"),
    path.join(home, ".gemini"),
  ];
  const isWin = process.platform === "win32";
  const blockedResolved = blocked.map((b) => {
    const r = resolveRealPathOrAncestor(b);
    return isWin ? r.toLowerCase() : r;
  });
  return candidates.some((cand) => {
    const targetCmp = isWin ? cand.toLowerCase() : cand;
    return blockedResolved.some(
      (cmp) => targetCmp === cmp || targetCmp.startsWith(cmp + path.sep)
    );
  });
}
