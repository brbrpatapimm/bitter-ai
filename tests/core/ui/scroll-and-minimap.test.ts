import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("63. v0.11.5 Always-On 60fps Lenis Scroll (Reduced-Motion Exempt), Minimap Reflow Throttle, Local MCP Fast Retry & Bounded 2MB Read", async () => {
  const scrollSrc = fs.readFileSync(path.resolve(root, "components/ui/smooth-scroll-area.tsx"), "utf8");
  const chatSrc = fs.readFileSync(path.resolve(root, "components/app/chat/use-chat-scroll.ts"), "utf8");
  const mcpSrc = fs.readFileSync(path.resolve(root, "lib/mcp/types.ts"), "utf8");
  const fsSrc = fs.readFileSync(path.resolve(root, "lib/local-fs/read-write.ts"), "utf8");

  // 1. SmoothScrollArea must NOT disable Lenis Silky Momentum when Windows Animation Effects is off
  assert.ok(
    !scrollSrc.includes("prefersReducedMotion") && scrollSrc.includes('scrollBehavior: "auto"'),
    "SmoothScrollArea must keep 60fps Lenis Silky Momentum active regardless of OS prefers-reduced-motion"
  );

  // 2. ChatPane throttles minimap getBoundingClientRect scan to prevent per-frame reflow jank
  assert.ok(
    chatSrc.includes("lastMinimapScanAtRef") && chatSrc.includes("now - lastMinimapScanAtRef.current < 120"),
    "ChatPane must throttle minimap layout scans during 60fps scrolling"
  );

  // 3. Local loopback HTTP MCP servers retry failed connections every 20s instead of locking out for 30m
  assert.ok(
    mcpSrc.includes("LOCAL_FAILED_CACHE_TTL_MS = 20_000") && mcpSrc.includes("getMcpCacheTtlMs("),
    "mcp-client must use short 20s failed-cache TTL for localhost/127.0.0.1 MCP servers"
  );

  // 4. local-fs bounds large file reads to 2MB via fs.readSync before decoding UTF-8
  assert.ok(
    fsSrc.includes("fs.openSync(resolvedPath") && fsSrc.includes("fs.readSync(fd, buf, 0, 2_000_000, 0)"),
    "local-fs must cap large file reads at 2MB via fs.readSync to prevent V8 heap spikes"
  );

  // 5. web-preview CDP fetches, providers-hub OAuth fetches & code-graph SQLite LRU cap
  const webPrevSrc = fs.readFileSync(path.resolve(root, "lib/web-preview/warm-browser.ts"), "utf8").replaceAll("\r\n", "\n");
  const hubSrc = [
    "lib/providers/oauth-copilot.ts",
    "lib/providers/oauth-browser.ts",
    "lib/providers/oauth-openrouter.ts",
  ]
    .map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8"))
    .join("\n");
  const graphSrc = fs.readFileSync(path.resolve(root, "lib/code-graph/db.ts"), "utf8");
  assert.ok(
    webPrevSrc.includes("/json/list`, {\n    signal: AbortSignal.timeout(5_000)") &&
    webPrevSrc.includes("/json/close/${encodeURIComponent(tabId)}`, {\n      signal: AbortSignal.timeout(5_000)"),
    "web-preview CDP tab fetches must enforce 5s AbortSignal.timeout"
  );
  assert.ok(
    hubSrc.includes('fetch("https://oauth2.googleapis.com/token"') &&
    (hubSrc.match(/AbortSignal\.timeout\(15_000\)/g)?.length ?? 0) >= 8,
    "providers-hub OAuth fetches must enforce 15s AbortSignal.timeout"
  );
  assert.ok(
    graphSrc.includes("MAX_OPEN_CODE_GRAPH_DBS = 8") &&
    (graphSrc.includes("oldestDb?.close?.()") ||
      (graphSrc.includes("checkpointAndCloseHandle(oldestDb)") && graphSrc.includes("db.close()"))),
    "code-graph must enforce an LRU cap on open SQLite database handles"
  );
});
