import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("57. v0.10.2 Fast Boot & Non-Blocking Splash Pipeline", async () => {
  const mainRs = fs.readFileSync(path.resolve(root, "src-tauri/src/main.rs"), "utf8");
  const windowRs = fs.readFileSync(path.resolve(root, "src-tauri/src/window.rs"), "utf8");
  const appPageSrc = fs.readFileSync(path.resolve(root, "app/app/page.tsx"), "utf8");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-workspace-boot.ts"), "utf8");

  // 1. main.rs must NOT serially block main_win.navigate on wait_for_gateway_ready(12s)
  assert.ok(!mainRs.includes("wait_for_gateway_ready(gw_port"), "main.rs must not block /app navigation on embedded FreeLLMAPI gateway boot");
  // 2. main.rs must only purge .next/cache when installed version changes (.bitter-cache-version stamp)
  assert.ok(mainRs.includes(".bitter-cache-version"), "main.rs must version-stamp .next cache purges instead of deleting on every launch");
  // 3. main.rs splash min_pre_slash must stay <= 1200ms (no artificial 2.2s+ lock)
  assert.ok(windowRs.includes("Duration::from_millis(900)"), "min_pre_slash must stay compact (900ms)");
  // 4. app/app/page.tsx SSR must use non-blocking getInitialModelsForSsr(), never blocking await fetchLiveModels()
  assert.ok(appPageSrc.includes("getInitialModelsForSsr()"), "app/app/page.tsx must seed models non-blockingly via getInitialModelsForSsr()");
  assert.ok(!appPageSrc.includes("fetchLiveModels("), "app/app/page.tsx must NOT block SSR on slow fetchLiveModels()");
  // 5. WorkspaceShell must NOT gate windowSetMode('workspace') on refreshLiveModels()
  assert.ok(shellSrc.includes("setBootVisible(false)") && !shellSrc.includes("Promise.all([waitTwoFrames, modelsWithTimeout])"), "WorkspaceShell must reveal workspace immediately without waiting on refreshLiveModels()");
});
