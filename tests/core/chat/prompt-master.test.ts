import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("prompt-master: built-in skill, short-prompt primacy brief & UI MCP schema pruning", async () => {
  const promptMaster = await import("@/lib/prompt-master");
  const skills = skillsStore.listAllSkills();
  const pmSkill = skills.find((s) => s.slug === "prompt-master");
  assert.ok(pmSkill, "Built-in prompt-master skill must exist");
  assert.equal(pmSkill.sourceLabel, "Bitter Built-in");

  const enabledBuiltin = skills.filter((s) => s.sourceLabel === "Bitter Built-in" && s.enabled);
  const matchedPm = skillsStore.matchAutoTriggeredSkills(
    "Buatkan prompt untuk Cursor refactor auth module",
    enabledBuiltin,
    3
  );
  assert.ok(
    matchedPm.some((s) => s.slug === "prompt-master"),
    "Prompt-writing request must auto-trigger prompt-master"
  );

  const shortBrief = promptMaster.buildPromptMasterBrief({
    message: "benerin error ini dong",
    recentContext: "app/api/chat/route.ts TS2339 on entry.name",
    workspaceCwd: "C:\\demo\\repo",
    stackHint: "Next.js, TypeScript",
  });
  assert.ok(shortBrief, "Short deictic prompt must produce a Prompt Master brief");
  assert.equal(shortBrief.intent, "fix_debug");
  assert.equal(shortBrief.hasDeicticReference, true);
  assert.ok(shortBrief.promptBlock.includes("CARRY_FORWARD_CONTEXT:"));
  assert.ok(shortBrief.promptBlock.includes("INTENT_GUIDE:"));
  assert.ok(shortBrief.promptBlock.includes("PROACTIVE_DRIVE:"));

  assert.equal(
    promptMaster.buildPromptMasterBrief({ message: "halo" }),
    null,
    "Pure greeting should not inject Prompt Master overhead"
  );

  const sampleMcp = [
    { server: { id: "shadcn", name: "shadcn" } },
    { server: { id: "tabler", name: "Tabler Icons & UI" } },
    { server: { id: "supabase", name: "Supabase" } },
  ];
  const prunedNonUi = promptMaster.filterRelevantMcpBindings(
    sampleMcp,
    "cek kenapa query database timeout"
  );
  assert.deepEqual(
    prunedNonUi.map((b) => b.server.id),
    ["supabase"],
    "Non-UI turn must prune UI MCP tool schemas while keeping database MCP"
  );
  const keptUi = promptMaster.filterRelevantMcpBindings(
    sampleMcp,
    "redesign halaman dashboard pakai icon tabler"
  );
  assert.equal(keptUi.length, 3, "UI turn must preserve UI MCP servers");

  // Regression: URL containing "Website" must NOT trigger UI MCP bloat
  const prunedCloneUrl = promptMaster.filterRelevantMcpBindings(
    sampleMcp,
    "clone project ini ke folder saya https://github.com/Informatics-2025/Website-SMPN24padang"
  );
  assert.deepEqual(
    prunedCloneUrl.map((b) => b.server.id),
    ["supabase"],
    "GitHub clone URL with 'Website' in repo name must not attach UI MCP schemas"
  );

  // Regression: simple direct command like "clone project ini https://..." must trigger DIRECT_EXECUTION_LOCK & suppress ask_user
  assert.equal(
    promptMaster.isDirectSimpleCommand(
      "clone project ini https://github.com/Informatics-2025/Website-SMPN24padang"
    ),
    true,
    "Direct git clone command must be detected as simple direct command"
  );
  const cloneBrief = promptMaster.buildPromptMasterBrief({
    message: "clone project ini https://github.com/Informatics-2025/Website-SMPN24padang",
    workspaceCwd: "C:\\Users\\Administrator\\Downloads\\Clone SMP 24",
  });
  assert.ok(cloneBrief && cloneBrief.isDirectSimple);
  assert.ok(cloneBrief.promptBlock.includes("AUTONOMOUS_EXECUTION"));
  assert.equal(
    promptMaster.isDirectSimpleCommand("install ghidra windows sampai selesai"),
    true,
    "Explicit software install / 'sampai selesai' command must trigger autonomous end-to-end execution without asking 'Balas lanjut'"
  );
  const installBrief = promptMaster.buildPromptMasterBrief({
    message: "install ghidra windows sampai selesai",
  });
  assert.ok(installBrief?.promptBlock.includes("PROACTIVE_DRIVE"));
  assert.equal(
    promptMaster.isDirectSimpleCommand("buatkan website e-commerce lengkap dengan payment gateway dari nol"),
    false,
    "Complex open-ended app build should not be misclassified as a 1-step direct command"
  );

  // Regression: CLI tool bridge must NEVER drop run_command/write_file even with 60 mcp__* tools before them
  const cliCompat = await import("@/lib/cli-provider-compat");
  const floodTools = [
    ...Array.from({ length: 60 }, (_, idx) => ({
      type: "function" as const,
      function: { name: `mcp__ui__tool_${idx}`, parameters: { type: "object", properties: {} } },
    })),
    {
      type: "function" as const,
      function: { name: "write_file", parameters: { type: "object", properties: { path: {}, content: {} } } },
    },
    {
      type: "function" as const,
      function: { name: "run_command", parameters: { type: "object", properties: { command: {} } } },
    },
  ];
  const directive = cliCompat.buildToolBridgeDirective(floodTools);
  assert.ok(directive.includes("run_command(command)"), "CLI bridge must always include run_command");
  assert.ok(directive.includes("write_file(path, content)"), "CLI bridge must always include write_file");
  assert.ok(!directive.includes("NEVER invoke your own built-in CLI tools (run_command"), "CLI bridge must not ban Bitter AI's own run_command");
  assert.ok(!directive.includes("/plan"), "CLI bridge must not mention /plan to prevent hallucinated '/plan' replies");

  // Regression: verifyResponseFilePaths must accept repo-relative paths inside a 1-level cloned subfolder
  const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-subrepo-"));
  try {
    const subRepoFile = path.join(tempParent, "Website-SMPN24padang", "src", "middleware.ts");
    fs.mkdirSync(path.dirname(subRepoFile), { recursive: true });
    fs.writeFileSync(subRepoFile, "export function middleware() {}\n", "utf8");
    const subVer = hermes.verifyResponseFilePaths(
      "Celah auth ditemukan pada `src/middleware.ts`.",
      tempParent
    );
    assert.deepEqual(
      subVer.unverifiedPaths,
      [],
      "Repo-relative path inside cloned 1-level subfolder must be verified without false bounce"
    );
  } finally {
    fs.rmSync(tempParent, { recursive: true, force: true });
  }
});
