import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";

test("v0.13.0-habits-session-tiered-docs: 2-tier global HABITS.md, scope isolation, rolling SESSION.md & lazy section-indexed docs", async () => {
  const habitsMod = (await import(
    "@/lib/habits-engine"
  )) as typeof import("@/lib/habits-engine");
  const sessionMod = (await import(
    "@/lib/session-state-doc"
  )) as typeof import("@/lib/session-state-doc");
  const docsMod = (await import(
    "@/lib/project-docs-index"
  )) as typeof import("@/lib/project-docs-index");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-v013-"));
  const tmpDataDir = path.join(tmpRoot, "data");
  const mcWorkspace = path.join(tmpRoot, "Minecraft MCP");
  const webWorkspace = path.join(tmpRoot, "next-web-app");
  fs.mkdirSync(tmpDataDir, { recursive: true });
  fs.mkdirSync(mcWorkspace, { recursive: true });
  fs.mkdirSync(webWorkspace, { recursive: true });

  try {
    // 1. 2-Tier Global HABITS.md detection & scope isolation
    const firstObs = habitsMod.observeTurnForHabits({
      userMessage: "replace mod nya ke folder mod",
      cwd: mcWorkspace,
      baseDataDir: tmpDataDir,
    });
    assert.equal(firstObs.promotedHabit, null, "1st implicit occurrence must NOT auto-promote");
    assert.equal(firstObs.candidateCount, 1);

    const secondObs = habitsMod.observeTurnForHabits({
      userMessage: "habis itu langsung replace mod nya",
      cwd: mcWorkspace,
      baseDataDir: tmpDataDir,
    });
    assert.ok(secondObs.promotedHabit, "2nd implicit occurrence must promote to candidate habit");
    assert.equal(secondObs.promotedHabit!.status, "candidate");
    assert.equal(secondObs.promotedHabit!.scope, "project:minecraft-mcp");

    // Confirm candidate -> active in Minecraft MCP, 0 tokens in unrelated Next.js workspace!
    assert.equal(habitsMod.confirmGlobalHabit(secondObs.promotedHabit!.id, tmpDataDir), true);

    const mcHabitsBlock = habitsMod.buildRelevantHabitsPromptBlock({
      cwd: mcWorkspace,
      userMessage: "build gradlew dan fix bug",
      toolProfile: "coding",
      baseDataDir: tmpDataDir,
    });
    assert.equal(mcHabitsBlock.activeCount, 1);
    assert.ok(mcHabitsBlock.promptBlock.includes("project:minecraft-mcp"));

    const webHabitsBlock = habitsMod.buildRelevantHabitsPromptBlock({
      cwd: webWorkspace,
      userMessage: "build next.js app",
      toolProfile: "coding",
      baseDataDir: tmpDataDir,
    });
    assert.equal(webHabitsBlock.activeCount, 0, "Minecraft project habit must consume 0 tokens in unrelated web repo");
    assert.equal(webHabitsBlock.promptBlock, "");

    // Explicit global habit saves immediately as confirmed & applies everywhere
    const expObs = habitsMod.observeTurnForHabits({
      userMessage: "selalu jalankan smoke test setelah fix bug logika",
      cwd: mcWorkspace,
      baseDataDir: tmpDataDir,
    });
    assert.equal(expObs.promotedHabit?.status, "confirmed");
    assert.equal(expObs.promotedHabit?.scope, "global");

    const webAfterGlobal = habitsMod.buildRelevantHabitsPromptBlock({
      cwd: webWorkspace,
      userMessage: "fix bug di auth route",
      toolProfile: "coding",
      baseDataDir: tmpDataDir,
    });
    assert.equal(webAfterGlobal.activeCount, 1);

    // 2. Rolling SESSION.md scratchpad <= 1,200 chars & preserves goal on short follow-ups
    const sampleTrace = {
      turnId: "t_1",
      conversationId: "conv-session-1",
      workspaceScope: mcWorkspace,
      turnMode: "coding" as const,
      toolProfile: "coding" as const,
      toolStrategy: "static-kv-cache" as const,
      toolCount: 10,
      prunedFromCount: 20,
      lazyMcpCount: 0,
      toolSchemaChars: 4000,
      toolSchemaCharsSaved: 2000,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1200,
      userPrompt: "Fix crash analyzer & build JAR 1.6.1",
      modelPrimary: "auto",
      modelUsed: "auto",
      phaseReached: "done" as const,
      outcome: "success" as const,
      stepsCount: 3,
      assistantChars: 420,
      skillsActivated: [],
      memoriesRecalled: 0,
      guardsTriggered: [],
      failovers: [],
      tools: [
        { name: "edit_file", ok: true, durationMs: 12, target: path.join(mcWorkspace, "CrashAnalyzer.java") },
        { name: "run_command", ok: true, durationMs: 500, target: ".\\gradlew.bat test build" },
      ],
      recoveredErrors: 0,
      unrecoveredErrors: 0,
    };
    const sess1 = sessionMod.updateSessionStateDoc(sampleTrace, {
      userMessage: "Fix crash analyzer & build JAR 1.6.1",
      assistantReply: "Gradle test build BUILD SUCCESSFUL.\n- Belum dilakukan: replace JAR ke folder mods.",
      cwd: mcWorkspace,
      baseDataDir: tmpDataDir,
    });
    assert.ok(sess1.length <= sessionMod.MAX_SESSION_DOC_CHARS);
    assert.ok(sess1.includes("CrashAnalyzer.java") && sess1.includes("Pending:") && sess1.includes("PASS"));

    const sess2 = sessionMod.updateSessionStateDoc(sampleTrace, {
      userMessage: "Ya, lanjutkan",
      assistantReply: "Sudah di-replace ke folder mods.",
      cwd: mcWorkspace,
      baseDataDir: tmpDataDir,
    });
    assert.ok(sess2.includes("Fix crash analyzer & build JAR 1.6.1"), "Short follow-up must preserve active goal");

    // 3. Tiered Section-Indexed AGENTS.md / DESIGN.md / ARCHITECTURE.md (0 lazy chars on casual!)
    fs.writeFileSync(
      path.join(webWorkspace, "AGENTS.md"),
      "# Agents\nRun `npm test` before commit.\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(webWorkspace, "DESIGN.md"),
      "# Design System\n\n## Colors\nUse calm monochrome dark zinc #111113 and soft slate accents.\n\n## Typography\nUse Inter for prose and JetBrains Mono for code.\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(webWorkspace, "ARCHITECTURE.md"),
      "# Architecture\n\n## Prompt Queue State Machine\nFIFO queue backed by node:sqlite WAL with pause gates.\n\n## Streaming Pipeline\nNext.js SSE route with delta batching.\n",
      "utf8"
    );

    const casualDocs = docsMod.buildTieredProjectDocsContext({
      cwd: webWorkspace,
      userMessage: "halo",
      toolProfile: "casual",
    });
    assert.equal(casualDocs.loadedLazyKinds.length, 0, "Casual turns must load 0 lazy DESIGN/ARCHITECTURE chars");
    assert.equal(casualDocs.lazyDynamicBlock, "");
    assert.ok(casualDocs.staticPrefixBlock.includes("AGENTS.md") && casualDocs.staticPrefixBlock.includes("DESIGN.md"));
    assert.ok(casualDocs.savedCharsEstimate > 100);

    const designDocs = docsMod.buildTieredProjectDocsContext({
      cwd: webWorkspace,
      userMessage: "ubah warna button dan typography di modal",
      toolProfile: "coding",
    });
    assert.deepEqual(designDocs.loadedLazyKinds, ["DESIGN"]);
    assert.ok(designDocs.lazyDynamicBlock.includes("Colors") && !designDocs.lazyDynamicBlock.includes("Prompt Queue State Machine"));

    const archDocs = docsMod.buildTieredProjectDocsContext({
      cwd: webWorkspace,
      userMessage: "refactor sqlite queue state machine",
      toolProfile: "coding",
    });
    assert.deepEqual(archDocs.loadedLazyKinds, ["ARCHITECTURE"]);
    assert.ok(archDocs.lazyDynamicBlock.includes("Prompt Queue State Machine") && !archDocs.lazyDynamicBlock.includes("monochrome dark zinc"));

    const singleSection = docsMod.readProjectDocSection({
      cwd: webWorkspace,
      doc: "DESIGN",
      section: "Typography",
    });
    assert.equal(singleSection.ok, true);
    assert.ok(singleSection.content?.includes("JetBrains Mono") && !singleSection.content?.includes("#111113"));

    // 4. KV-cache-friendly dynamic placement in app/api/chat/route.ts
    const chatSrc = readChatSource("system-prompt-builder.ts", "turn-user-context.ts", "tools/registry.ts");
    assert.ok(chatSrc.includes("tieredProjectDocs.staticPrefixBlock") && chatSrc.includes("dynamicContextParts") && chatSrc.includes('["read_project_doc", handleReadProjectDoc]') && chatSrc.includes('["manage_habits", handleManageHabits]'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
