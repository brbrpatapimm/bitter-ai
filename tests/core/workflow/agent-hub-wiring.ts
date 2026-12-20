import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

export function checkAgentHubWiring() {
  const engApiSrc = fs.readFileSync(path.resolve(root, "app/api/engineering/route.ts"), "utf8");
  const workflowFiles = [
    "lib/workflow-orchestrator.ts",
    "lib/workflow/git/merge.ts",
    "lib/workflow/git/diff.ts",
    "lib/workflow/git/worktree.ts",
    "lib/workflow/runners/model-routing.ts",
    "lib/workflow/runners/deep-audit.ts",
    "lib/workflow/stages/approval.ts",
  ];
  const orchSrc = workflowFiles
    .map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8"))
    .join("\n");
  const metricsSrc = fs.readFileSync(path.resolve(root, "lib/engineering-metrics.ts"), "utf8");
  const sidebarSrc = fs.readFileSync(path.resolve(root, "components/app/sidebar.tsx"), "utf8");
  const agentsPaneFiles = [
    "components/app/agents-pane.tsx",
    "components/app/agents/use-agents-hub.ts",
    "components/app/agents/hub-header.tsx",
    "components/app/agents/hub-overview.tsx",
  ];
  const agentsPaneSrc = agentsPaneFiles
    .map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8"))
    .join("\n");
  const deckSrc =
    fs.readFileSync(path.resolve(root, "components/app/agent-hub-deck.tsx"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "components/app/agents/deck-helpers.tsx"), "utf8");
  const revSrc = fs.readFileSync(path.resolve(root, "components/app/agent-hub-review.tsx"), "utf8");
  const chatRouteSrc = readChatSource("tools/registry.ts", "tools/workspace-tools.ts");
  const toolDefsSrc = fs.readFileSync(path.resolve(root, "lib/chat/definitions/agents.ts"), "utf8");

  assert.ok(
    engApiSrc.includes("resolveAuth(request)") &&
    engApiSrc.includes("isLocalDesktopRuntime()") &&
    engApiSrc.includes("statSync(resolved).isDirectory()") &&
    engApiSrc.includes("status: res.ok ? 200 : 409")
  );
  assert.ok(
    orchSrc.includes("withGitRootMergeLock") &&
    orchSrc.includes("MERGE_HEAD") &&
    orchSrc.includes("reviewSucceeded") &&
    orchSrc.includes("listAllActiveWorkflowWorktreePaths") &&
    orchSrc.includes("...HEAD") &&
    orchSrc.includes("Cannot discard a workflow that has already been merged.") &&
    orchSrc.includes("isExplicitCustomModel") &&
    orchSrc.includes("disableTools: true")
  );
  assert.ok(
    metricsSrc.includes('wtBranch.startsWith("bitter-workflow/")') &&
    metricsSrc.includes("listAllActiveWorkflowWorktreePaths") &&
    metricsSrc.includes("normalizeWorktreePathKey")
  );
  assert.ok(sidebarSrc.includes("<span>Agent Hub</span>"));
  assert.ok(
    agentsPaneSrc.includes("<AgentHubDeck") &&
    agentsPaneSrc.includes("<AgentHubReview") &&
    agentsPaneSrc.includes("<ModelSelector") &&
    agentsPaneSrc.includes("Repo &amp; Agent Health Pulse") &&
    agentsPaneSrc.includes("requestSeqRef") &&
    agentsPaneSrc.includes("inFlightPostsRef") &&
    agentsPaneSrc.includes("effectiveLocalCwd") &&
    agentsPaneSrc.includes("onSelectWorkspaceFolder") &&
    agentsPaneSrc.includes("busyRunIds")
  );
  assert.ok(
    deckSrc.includes("Approve &amp; Merge") &&
    deckSrc.includes("Request Changes") &&
    deckSrc.includes("Human approval required") &&
    deckSrc.includes("busyRunIds")
  );
  assert.ok(revSrc.includes("Worktree Diff Preview") && revSrc.includes("Approve &amp; Merge"));
  assert.ok(chatRouteSrc.includes('["manage_engineering_tasks", handleManageEngineeringTasks]') && toolDefsSrc.includes('name: "manage_engineering_tasks"'));
}
