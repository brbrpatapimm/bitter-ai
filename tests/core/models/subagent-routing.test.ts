import { test } from "vitest";
import * as subagents from "@/lib/subagents";
import assert from "node:assert/strict";

test("subagents: specialist preset mapping, auto-spawn planner & fast non-CLI model routing", () => {
  assert.equal(subagents.resolveSubagentPreset("Plan Architect"), "planner");
  assert.equal(subagents.resolveSubagentPreset("Build Verifier"), "verifier");
  assert.equal(subagents.resolveSubagentPreset("Security Reviewer"), "reviewer");
  assert.equal(subagents.resolveSubagentPreset("Feature Coder"), "coder");
  assert.equal(subagents.resolveSubagentPreset("Docs Researcher"), "researcher");

  const verifierCaps = subagents.getSubagentCapabilities("verifier", true, false);
  assert.equal(verifierCaps.canWrite, false);
  assert.equal(verifierCaps.canVerify, true);

  const plannerCaps = subagents.getSubagentCapabilities("planner", true, true);
  assert.equal(plannerCaps.canWrite, false);
  assert.equal(plannerCaps.canVerify, false);

  // Auto-spawn triggers on deep audit / perf optimization / multi-module refactors in non-empty local repos
  const perfPlan = subagents.planAutoSubagents({
    message: "aplikasinya akhir-akhir ini berat banget, tolong analisa mendalam dan optimize performa",
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
  });
  assert.ok(perfPlan);
  assert.equal(perfPlan.reason, "audit_investigate");
  assert.equal(perfPlan.tasks.length, 2);
  assert.equal(perfPlan.tasks.every((t) => t.allowWrite === false), true);

  const refactorPlan = subagents.planAutoSubagents({
    message: "tolong refactor seluruh modul auth dan redesign tampilan editor biar lebih rapi",
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
  });
  assert.ok(refactorPlan);
  assert.equal(refactorPlan.reason, "multi_module_build");
  assert.equal(refactorPlan.tasks.length, 2);

  // Must return null (zero overhead) on short/trivial, empty folder, desktop control, or disabled
  assert.equal(
    subagents.planAutoSubagents({
      message: "halo bantu saya",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null
  );
  assert.equal(
    subagents.planAutoSubagents({
      message: "tolong audit performa seluruh aplikasi ini secara mendalam",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: false,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null
  );
  assert.equal(
    subagents.planAutoSubagents({
      message: "tolong audit performa seluruh aplikasi ini secara mendalam",
      enabled: false,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null
  );
  assert.equal(
    subagents.planAutoSubagents({
      message: "tolong audit performa seluruh aplikasi ini secara mendalam",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      isDesktopControlTurn: true,
      autoDeepResearch: false,
    }),
    null
  );

  // Fast non-CLI routing avoids blocking single-session CLI daemons
  const subChain = subagents.resolveSubagentModelChain(
    [
      { id: "antigravity::gemini-3-pro", name: "AGY", providerName: "Gemini", supportsTools: true, available: true },
      { id: "llama-3.3-70b-versatile", name: "Llama", providerName: "Groq", supportsTools: true, available: true },
    ],
    ["antigravity::gemini-3-pro", "llama-3.3-70b-versatile"]
  );
  assert.equal(subChain[0], "llama-3.3-70b-versatile");
  assert.equal(subChain.includes("antigravity::gemini-3-pro"), true);
});
