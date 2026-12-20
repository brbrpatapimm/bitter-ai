import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.11.7-fps-perf-overhaul: scroll rAF cache, stable markdown prefix, memoized panes, GPU keyframes & WAL caps", async () => {
  const smoothScrollSrc = fs.readFileSync(path.resolve(root, "components/ui/smooth-scroll-area.tsx"), "utf8");
  const globalsSrc = fs.readFileSync(path.resolve(root, "app/globals.css"), "utf8");
  const codeBlockSrc = fs.readFileSync(path.resolve(root, "components/ui/code-block.tsx"), "utf8");
  const settingsSrc = [
    "components/app/settings-dialog.tsx",
    "components/app/settings/use-settings-scroll.ts",
  ]
    .map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8"))
    .join("\n");
  const streamMdSrc = fs.readFileSync(path.resolve(root, "components/app/smooth-streaming-markdown.tsx"), "utf8");
  const chatSrc = [
    "components/app/chat-pane.tsx",
    "components/app/chat/message-list.tsx",
    "components/app/chat/use-chat-scroll.ts",
  ].map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8")).join("\n");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-chat-stream-state.ts"), "utf8");
  const sidebarSrc = fs.readFileSync(path.resolve(root, "components/app/sidebar.tsx"), "utf8");
  const rightPanelSrc = fs.readFileSync(path.resolve(root, "components/app/right-panel.tsx"), "utf8");
  const localFsSrc = fs.readFileSync(path.resolve(root, "lib/local-fs/paths.ts"), "utf8");
  const graphSrc = fs.readFileSync(path.resolve(root, "lib/code-graph/db.ts"), "utf8");
  const semSrc = fs.readFileSync(path.resolve(root, "lib/semantic-search/db.ts"), "utf8");

  assert.ok(smoothScrollSrc.includes("cachedMaxScroll") && smoothScrollSrc.includes("SCROLLABLE_CANDIDATE_TAGS") && !smoothScrollSrc.includes("will-change-scroll"));
  assert.ok(!settingsSrc.includes("will-change-scroll"));
  assert.ok(globalsSrc.includes("bitter-msg-item") && globalsSrc.includes("content-visibility: auto") && globalsSrc.includes("translate3d(-110%, 0, 0)") && globalsSrc.includes("scaleX(0.1)"));
  assert.ok(codeBlockSrc.includes("pageModeListeners") && codeBlockSrc.includes("sharedPageModeTeardown"));
  assert.ok(streamMdSrc.includes("splitStableMarkdownPrefix") && streamMdSrc.includes("StableMarkdownPrefix") && streamMdSrc.includes("lastProgressAtRef"));
  assert.ok(chatSrc.includes("export const ChatPane = React.memo(") && chatSrc.includes("renderedMessages = React.useMemo(") && chatSrc.includes("staticMinimapState = React.useMemo("));
  assert.ok(shellSrc.includes("streamingConvKey") && shellSrc.includes("otherConvRunningSubagentsSig"));
  assert.ok(sidebarSrc.includes("export const Sidebar = React.memo("));
  assert.ok(rightPanelSrc.includes("export const RightPanel = React.memo("));
  assert.ok(localFsSrc.includes("MAX_EAGER_WORKSPACE_CONTENT_BYTES"));
  assert.ok(graphSrc.includes("PRAGMA journal_size_limit = 8388608") && graphSrc.includes("PRAGMA wal_checkpoint(TRUNCATE)"));
  assert.ok(semSrc.includes("MAX_OPEN_SEMANTIC_DBS") && semSrc.includes("PRAGMA journal_size_limit = 8388608") && semSrc.includes("PRAGMA wal_checkpoint(TRUNCATE)"));
});
