import fs from "node:fs";
import path from "node:path";
import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { getToolMetadata } from "@/lib/chat/tool-definitions";
import { collectSafeLeadingParallelCalls } from "@/lib/chat/parallel-tools";
import { shouldAutoEscalateToTournament } from "@/lib/adversarial-critic";
import { shouldRunAutoAdversarialCritic } from "@/lib/adversarial-critic";
import { previewWebPage } from "@/lib/web-preview";
import { buildDockerSandboxArgs } from "@/lib/sandbox-exec";
import { executeSandboxedCommand } from "@/lib/sandbox-exec";
import { selectDockerSandboxImage } from "@/lib/sandbox-exec";
import { toWslMountPath } from "@/lib/sandbox-exec";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildProviderRuntimeCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P2-04",
      pillar: "Guardrails & State",
      name: "Auto-escalation tournament policy & adversarial critic gates trigger strictly on eligible coding turns",
      run: () => {
        const noEsc1 = shouldAutoEscalateToTournament({
          consecutiveVerifyFailures: 1,
          alreadyEscalated: false,
          isGitRepo: true,
          isLocalMode: true,
          isPlanMode: false,
          isDesktopControlTurn: false,
          hadFileEdits: true,
        });
        const yesEsc2 = shouldAutoEscalateToTournament({
          consecutiveVerifyFailures: 2,
          alreadyEscalated: false,
          isGitRepo: true,
          isLocalMode: true,
          isPlanMode: false,
          isDesktopControlTurn: false,
          hadFileEdits: true,
        });
        const noEscPlan = shouldAutoEscalateToTournament({
          consecutiveVerifyFailures: 3,
          alreadyEscalated: false,
          isGitRepo: true,
          isLocalMode: true,
          isPlanMode: true,
          isDesktopControlTurn: false,
          hadFileEdits: true,
        });
        const criticMulti = shouldRunAutoAdversarialCritic({
          editedFilesCount: 2,
          totalDiffLines: 12,
          alreadyRan: false,
          isPlanMode: false,
          isDesktopControlTurn: false,
          isLocalMode: true,
        });
        const criticTiny = shouldRunAutoAdversarialCritic({
          editedFilesCount: 1,
          totalDiffLines: 8,
          alreadyRan: false,
          isPlanMode: false,
          isDesktopControlTurn: false,
          isLocalMode: true,
        });
        return !noEsc1 && yesEsc2 && !noEscPlan && criticMulti && !criticTiny;
      },
    },
    {
      id: "AR-P2-05",
      pillar: "Guardrails & State",
      name: "lsp_query & semantic_code_search register in auto/plan modes as readOnly fs tools and batch in parallel scheduler",
      run: () => {
        const planTools = buildAgentTools(true, tmpDataDir, false, [], "plan", true).map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        const autoTools = buildAgentTools(true, tmpDataDir, false, [], "auto", true).map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        const mLsp = getToolMetadata("lsp_query");
        const mSem = getToolMetadata("semantic_code_search");
        const batch = collectSafeLeadingParallelCalls([
          { id: "1", name: "semantic_code_search", arguments: '{"query":"payment"}' },
          { id: "2", name: "lsp_query", arguments: '{"action":"hover","path":"a.ts"}' },
          { id: "3", name: "read_file", arguments: '{"path":"a.ts"}' },
          { id: "4", name: "edit_file", arguments: '{"path":"a.ts"}' },
          { id: "5", name: "lsp_query", arguments: '{"action":"diagnostics","path":"a.ts"}' },
        ]);
        return (
          planTools.includes("lsp_query") &&
          planTools.includes("semantic_code_search") &&
          autoTools.includes("lsp_query") &&
          autoTools.includes("semantic_code_search") &&
          mLsp.readOnly &&
          !mLsp.mutatesFiles &&
          mLsp.category === "fs" &&
          mSem.readOnly &&
          !mSem.mutatesFiles &&
          mSem.category === "fs" &&
          batch.map((b) => b.id).join(",") === "1,2,3"
        );
      },
    },
    {
      id: "AR-P2-06",
      pillar: "Boss Stress Hardening",
      name: "Autonomous Browser E2E Verifier serves local ESM HTML via ephemeral HTTP, runs click + assert_text, and catches 404 failedRequests",
      run: async () => {
        const webDir = path.join(tmpDataDir, "p2-e2e-web");
        fs.mkdirSync(webDir, { recursive: true });
        fs.writeFileSync(
          path.join(webDir, "logic.mjs"),
          `export function nextLabel(n) { return 'Count: ' + (n + 1); }\n`,
          "utf8"
        );
        fs.writeFileSync(
          path.join(webDir, "index.html"),
          `<!doctype html>
<html>
<head><meta charset="utf-8"><title>E2E Probe</title></head>
<body>
  <h1>E2E Probe</h1>
  <div id="status">Count: 0</div>
  <button id="inc">Increment</button>
  <script type="module">
    import { nextLabel } from "./logic.mjs";
    let n = 0;
    document.getElementById("inc").addEventListener("click", () => {
      n += 1;
      document.getElementById("status").textContent = nextLabel(n - 1);
    });
    fetch("./missing-api-404.json").catch(() => {});
  </script>
</body>
</html>`,
          "utf8"
        );

        const res = await previewWebPage({
          target: "index.html",
          cwd: webDir,
          viewports: [{ name: "desktop", width: 1280, height: 720, mobile: false }],
          waitMs: 450,
          interactions: [
            { action: "click", selector: "#inc", waitMs: 180 },
            { action: "assert_text", selector: "#status", text: "Count: 1" },
            { action: "assert_selector", selector: "#inc" },
            { action: "assert_absent", selector: "#nonexistent-banner" },
          ],
        });

        // If headless browser isn't installed on a CI host, skip gracefully; on Windows with Edge/Chrome/Brave assert full E2E!
        if (!res.ok && /No Chromium browser/i.test(res.error || "")) return true;

        return (
          res.ok &&
          res.consoleErrors.length === 0 &&
          res.pageErrors.length === 0 &&
          (res.interactionAudit?.assertionsPassed ?? 0) === 3 &&
          (res.interactionAudit?.assertionsFailed ?? 1) === 0 &&
          Boolean(res.failedRequests?.some((r) => r.status === 404 && r.url.includes("missing-api-404.json")))
        );
      },
    },
    {
      id: "AR-P2-07",
      pillar: "Guardrails & State",
      name: "Docker/WSL sandbox executor builds hardened container args (--network=none, RAM/CPU/PIDs) & runs local fallback cleanly",
      run: async () => {
        const dArgs = buildDockerSandboxArgs({
          cwd: tmpDataDir,
          command: "pytest -q",
        });
        const imgPy = selectDockerSandboxImage(tmpDataDir, "python -m unittest");
        const wslPath = toWslMountPath("C:\\Users\\Dev\\MyRepo");
        const localRes = await executeSandboxedCommand("node -v", tmpDataDir, {
          sandbox: "local",
          timeoutMs: 10_000,
        });
        return (
          dArgs.includes("--network=none") &&
          dArgs.includes("--memory=1g") &&
          dArgs.includes("--pids-limit=256") &&
          dArgs.includes("--security-opt=no-new-privileges:true") &&
          imgPy.startsWith("python:") &&
          wslPath === "/mnt/c/Users/Dev/MyRepo" &&
          localRes.exitCode === 0 &&
          localRes.backendUsed === "local" &&
          /^v\d+\./.test(localRes.output.trim())
        );
      },
    },
  ];
}
