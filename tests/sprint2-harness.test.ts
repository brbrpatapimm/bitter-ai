import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getSwallowedErrorSummary,
  isExpectedFsError,
  reportSwallowedError,
  resetSwallowedErrorStats,
} from "@/lib/metrics/swallowed-errors";
import { resolveProviderToolCapability } from "@/lib/providers/capabilities";
import {
  buildSplitDesktopControlTools,
  validateSplitDesktopToolArgs,
} from "@/lib/chat/definitions/desktop-control-split";
import { budgetToolResultOutput } from "@/lib/efficiency/tool-result-budgeter";
import {
  distillProceduralSkill,
  validateSemanticSkillSlug,
} from "@/lib/bitter-memory";
import {
  pruneStaleOrNoisySkills,
  recordSkillInvocationOutcome,
} from "@/lib/learning/skill-health";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sprint2-"));

afterAll(() => {
  closeWorkforceDb(path.join(tmpDir, "wf-data"));
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

describe("Sprint 2 harness (P0-3, P0-4, P1-3, P1-4)", () => {
  it("P0-3: reports swallowed errors with per-subsystem counters, redaction, and bounded 50-entry ring buffer", () => {
    resetSwallowedErrorStats();
    expect(isExpectedFsError(Object.assign(new Error("missing"), { code: "ENOENT" }))).toBe(true);
    expect(isExpectedFsError(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(false);

    const secret = "sk-proj-secret-value-1234567890";
    for (let i = 0; i < 60; i++) {
      reportSwallowedError(i % 2 === 0 ? "memory" : "mcp", `op-${i}`, new Error(`boom ${i} ${secret}`));
    }
    const summary = getSwallowedErrorSummary();
    expect(summary.total).toBe(60);
    expect(summary.bySubsystem.memory).toBe(30);
    expect(summary.bySubsystem.mcp).toBe(30);
    expect(summary.recent.length).toBe(50);
    expect(summary.recent[0]?.op).toBe("op-10");
    expect(summary.recent.every((e) => !e.message.includes(secret))).toBe(true);
  });

  it("P0-4: splits control_app into 4 strict Zod-validated tools and routes native JSON before XML bridge", () => {
    const tools = buildSplitDesktopControlTools();
    expect(tools.map((t) => t.type === "function" ? t.function.name : "")).toEqual([
      "control_browser",
      "control_window",
      "control_input",
      "control_media",
    ]);

    const goodBrowser = validateSplitDesktopToolArgs("control_browser", {
      action: "navigate_url",
      url: "https://example.com",
    });
    expect(goodBrowser.ok).toBe(true);

    const badBrowser = validateSplitDesktopToolArgs("control_browser", {
      action: "navigate_url",
      url: "not-a-url",
    });
    expect(badBrowser.ok).toBe(false);
    if (!badBrowser.ok) {
      expect(badBrowser.fieldHints.some((h) => h.includes("url"))).toBe(true);
    }

    const mediaOk = validateSplitDesktopToolArgs("control_media", { media_action: "pause" });
    expect(mediaOk.ok).toBe(true);
    if (mediaOk.ok) {
      expect(mediaOk.legacyArgs.action).toBe("media");
    }

    // Native JSON prioritized for API providers; XML bridge only for headless CLI providers
    expect(resolveProviderToolCapability("openai::gpt-5").toolProtocol).toBe("native_json");
    expect(resolveProviderToolCapability("openrouter::qwen/qwen3-coder").supportsNativeTools).toBe(true);
    expect(resolveProviderToolCapability("antigravity::gemini-helium-high").requiresXmlBridge).toBe(true);
    expect(resolveProviderToolCapability("claude-cli::sonnet").toolProtocol).toBe("xml_bridge");
  });

  it("P1-3: Tool Result Budgeter caps outputs >16KB to head/tail and saves full redacted log to disk", () => {
    const small = budgetToolResultOutput("read_file", "short ok", {
      spillDir: path.join(tmpDir, "spill"),
    });
    expect(small.truncated).toBe(false);
    expect(small.content).toBe("short ok");

    const huge = `HEAD_TOKEN\n${"x".repeat(20_000)}\nTAIL_TOKEN`;
    const capped = budgetToolResultOutput("run_command", huge, {
      spillDir: path.join(tmpDir, "spill"),
    });
    expect(capped.truncated).toBe(true);
    expect(capped.content).toContain("HEAD_TOKEN");
    expect(capped.content).toContain("TAIL_TOKEN");
    expect(capped.spillPath).toBeDefined();
    expect(fs.existsSync(capped.spillPath!)).toBe(true);
    expect(capped.content.length).toBeLessThan(huge.length);
  });

  it("P1-4: enforces semantic slugs + verification evidence for auto-distilled skills and prunes noisy/stale skills", () => {
    expect(validateSemanticSkillSlug("learned-coding-batas-terwakili-oleh-modul-lain").ok).toBe(false);
    expect(validateSemanticSkillSlug("ts-strict-refactor").ok).toBe(true);

    const skillsDir = path.join(tmpDir, "skills");
    const rejectedNoVerify = distillProceduralSkill({
      name: "ts-strict-refactor",
      description: "Refactor safely with typecheck",
      procedure: ["Run tsc"],
      autoDistilled: true,
      baseSkillsDir: skillsDir,
    });
    expect(rejectedNoVerify.ok).toBe(false);

    const candidateOk = distillProceduralSkill({
      name: "ts-strict-refactor",
      description: "Refactor safely with typecheck",
      procedure: ["Run tsc", "Apply edits"],
      verification: "npx tsc --noEmit exited 0",
      autoDistilled: true,
      baseSkillsDir: skillsDir,
    });
    expect(candidateOk.ok).toBe(true);
    expect(candidateOk.status).toBe("candidate");
    expect(candidateOk.filePath).toContain(".candidates");

    // Noisy skill (<60% success rate over >=4 runs) gets auto-demoted; stale row (>30d) gets pruned
    const ws = path.join(tmpDir, "ws");
    const dataDir = path.join(tmpDir, "wf-data");
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    const now = 2_000_000_000_000;
    for (let i = 0; i < 4; i++) {
      recordSkillInvocationOutcome({
        ownerId: "u1",
        workspaceRoot: ws,
        skillId: "noisy-skill",
        version: 1,
        outcome: i === 0 ? "success" : "failure",
        nowMs: now,
        baseDataDir: dataDir,
      });
    }
    recordSkillInvocationOutcome({
      ownerId: "u1",
      workspaceRoot: ws,
      skillId: "stale-skill",
      version: 1,
      outcome: "success",
      nowMs: now - 40 * 24 * 60 * 60 * 1000,
      baseDataDir: dataDir,
    });

    const pruned = pruneStaleOrNoisySkills({
      ownerId: "u1",
      workspaceRoot: ws,
      nowMs: now,
      baseDataDir: dataDir,
    });
    expect(pruned.noisyDemoted).toContain("noisy-skill@v1");
    expect(pruned.stalePruned).toContain("stale-skill@v1");
  });
});
