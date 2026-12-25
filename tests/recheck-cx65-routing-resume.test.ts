import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AvailableModel } from "@/lib/models";
import type { AgentToolItem, SubagentGroupItem } from "@/lib/types";
import type { ToolTurnState } from "@/lib/chat/tools/context";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";
import { saveSubagentSession } from "@/lib/subagents/sessions";
import { resumeSubagentSession } from "@/lib/subagents/parallel";
import { launchAutomaticSubagents } from "@/lib/chat/automatic-subagents";
import { readAgentPreferences, writeAgentPreferences } from "@/lib/agent-context";

const { getClientMock, isCooldownMock, markCooldownMock, listLocalEntriesMock } = vi.hoisted(() => ({
  getClientMock: vi.fn(),
  isCooldownMock: vi.fn(),
  markCooldownMock: vi.fn(),
  listLocalEntriesMock: vi.fn(),
}));

vi.mock("@/lib/llm", () => ({
  getClientForModel: getClientMock,
  isModelOnCooldown: isCooldownMock,
  isRateLimitOrRetryableError: (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/\b401\b|\b403\b|invalid api key|unauthorized/i.test(msg)) return { retryable: false, status: 401 };
    if (/\b429\b|rate limit/i.test(msg)) return { retryable: true, status: 429 };
    return { retryable: /connection|timeout|5\d\d/i.test(msg) };
  },
  markModelTemporarilyUnavailable: markCooldownMock,
}));

vi.mock("@/lib/local-fs", () => ({
  listLocalEntries: listLocalEntriesMock,
}));

function makeClient(impl: (model: string) => Promise<unknown>) {
  return (id: string) => ({
    upstreamModel: id,
    client: {
      chat: {
        completions: {
          create: () => impl(id),
        },
      },
    },
  });
}

describe("Recheck-CX65: auto-subagent routing, resume catalog, and R06 prefs", () => {
  const catalog: AvailableModel[] = [
    { id: "antigravity::gemini-helium-high", name: "Helium High", supportsTools: true, available: true },
    { id: "antigravity::gemini-neon-high", name: "Neon High", supportsTools: true, available: true },
    { id: "openrouter::explorer-fast", name: "Explorer Fast", supportsTools: true, available: true },
    { id: "openrouter::reviewer-alt", name: "Reviewer Alt", supportsTools: true, available: true },
  ];

  let tmpDataDir = "";
  const prevDataDir = process.env.BITTER_DATA_DIR;

  beforeEach(() => {
    vi.resetAllMocks();
    isCooldownMock.mockReturnValue(false);
    listLocalEntriesMock.mockReturnValue({ entries: ["src", "package.json"] });
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-recheck-r06-"));
    process.env.BITTER_DATA_DIR = tmpDataDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.BITTER_DATA_DIR;
    else process.env.BITTER_DATA_DIR = prevDataDir;
    if (tmpDataDir) fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  test("launchAutomaticSubagents skips pre-flight CLI-only inherit_parent when no fast non-CLI model is allowed", async () => {
    const calledModels: string[] = [];
    getClientMock.mockImplementation(
      makeClient(async (model) => {
        calledModels.push(model);
        return { choices: [{ message: { role: "assistant", content: `ok from ${model}` } }] };
      })
    );

    const collectedToolItems: AgentToolItem[] = [];
    const send = vi.fn();
    await launchAutomaticSubagents({
      agentPrefs: {
        autoMemoryEnabled: true,
        autoSubagentsEnabled: true,
        defaultEffort: "high",
        outputStyle: "concise",
        customStylePrompt: "",
        personalization: {
          traits: [],
          responseLength: "balanced",
          language: "auto",
          liveUpdate: "brief",
          customInstructions: "",
        },
        localOnlyPrivacyMode: false,
        customLocalLlmUrl: "",
        subagentRouting: {
          mode: "inherit_parent",
          allowCrossProviderFallback: false,
          roleModels: {},
        },
      },
      canUseLocalFs: true,
      autoDeepResearch: false,
      request: new Request("http://127.0.0.1/api/chat", { method: "POST" }),
      toolTurn: { currentLocalCwd: process.cwd(), modelUsed: "antigravity::gemini-helium-high" } as ToolTurnState,
      message: "Audit codebase architecture and investigate performance bottlenecks across modules.",
      hasImageAttachments: false,
      isDesktopControlTurn: false,
      isPlanMode: false,
      priorHistoryRows: [],
      subagentModelChain: ["antigravity::gemini-helium-high"],
      send,
      liveCatalog: { models: catalog } as PreparedChatTurn["liveCatalog"],
      modelChain: ["antigravity::gemini-helium-high"],
      fileMap: new Map(),
      turnCheckpointId: "chk_auto_inherit_cli",
      collectedToolItems,
      toolsUsed: [],
      chatMessages: [],
    });

    expect(calledModels).toEqual([]);
    expect(collectedToolItems).toEqual([]);
  });

  test("launchAutomaticSubagents routes explorer and reviewer to their own custom models when CLI reviewer chain was passed", async () => {
    const calledModels: string[] = [];
    getClientMock.mockImplementation(
      makeClient(async (model) => {
        calledModels.push(model);
        return { choices: [{ message: { role: "assistant", content: `evidence from ${model}` } }] };
      })
    );

    const collectedToolItems: AgentToolItem[] = [];
    const send = vi.fn();
    await launchAutomaticSubagents({
      agentPrefs: {
        autoMemoryEnabled: true,
        autoSubagentsEnabled: true,
        defaultEffort: "high",
        outputStyle: "concise",
        customStylePrompt: "",
        personalization: {
          traits: [],
          responseLength: "balanced",
          language: "auto",
          liveUpdate: "brief",
          customInstructions: "",
        },
        localOnlyPrivacyMode: false,
        customLocalLlmUrl: "",
        subagentRouting: {
          mode: "custom",
          allowCrossProviderFallback: false,
          roleModels: {
            explorer: "openrouter::explorer-fast",
            reviewer: "openrouter::reviewer-alt",
          },
        },
      },
      canUseLocalFs: true,
      autoDeepResearch: false,
      request: new Request("http://127.0.0.1/api/chat", { method: "POST" }),
      toolTurn: { currentLocalCwd: process.cwd(), modelUsed: "antigravity::gemini-helium-high" } as ToolTurnState,
      message: "Audit codebase architecture and investigate performance bottlenecks across modules.",
      hasImageAttachments: false,
      isDesktopControlTurn: false,
      isPlanMode: false,
      priorHistoryRows: [],
      // Deliberately simulate reviewer-only CLI chain from turn-orchestrator
      subagentModelChain: ["antigravity::gemini-neon-high"],
      send,
      liveCatalog: { models: catalog } as PreparedChatTurn["liveCatalog"],
      modelChain: ["antigravity::gemini-helium-high"],
      fileMap: new Map(),
      turnCheckpointId: "chk_auto_custom",
      collectedToolItems,
      toolsUsed: [],
      chatMessages: [],
    });

    expect(calledModels).toContain("openrouter::explorer-fast");
    expect(calledModels).toContain("openrouter::reviewer-alt");
    expect(calledModels).not.toContain("antigravity::gemini-neon-high");
    const group = collectedToolItems.find(
      (item): item is SubagentGroupItem => item.kind === "subagent_group"
    );
    expect(group?.agents.length).toBe(2);
    const explorer = group?.agents.find((a) => /explorer/i.test(a.role));
    const reviewer = group?.agents.find((a) => /reviewer/i.test(a.role));
    expect(explorer?.modelUsed).toBe("openrouter::explorer-fast");
    expect(reviewer?.modelUsed).toBe("openrouter::reviewer-alt");
  });

  test("resumeSubagentSession validates pinnedModel against latest liveModels catalog", async () => {
    const calledModels: string[] = [];
    getClientMock.mockImplementation(
      makeClient(async (model) => {
        calledModels.push(model);
        return { choices: [{ message: { role: "assistant", content: "should-not-run" } }] };
      })
    );

    const subId = "sub_recheck_resume_removed_pin";
    saveSubagentSession({
      id: subId,
      role: "Reviewer",
      preset: "reviewer",
      allowWrite: false,
      canUseLocalFs: false,
      localCwd: process.cwd(),
      allowMutations: false,
      modelChain: ["openrouter::removed-after-spawn"],
      pinnedModel: "openrouter::removed-after-spawn",
      routingMode: "inherit_parent",
      allowCrossProviderFallback: false,
      messages: [],
      lastUsedAt: Date.now(),
    });

    const res = await resumeSubagentSession({
      subagentId: subId,
      message: "Re-check after model removal",
      fileMap: new Map(),
      signal: new AbortController().signal,
      liveModels: catalog,
    });

    expect(res.status).toBe("failed");
    expect(calledModels).toEqual([]);
    expect(res.error || res.summary).toMatch(/not available|catalog|pinned model/i);
  });

  test("R06: writeAgentPreferences persists, clears individual roleModels, and resets subagentRouting", () => {
    const saved = writeAgentPreferences({
      subagentRouting: {
        mode: "custom",
        allowCrossProviderFallback: false,
        roleModels: {
          explorer: "openrouter::explorer-fast",
          reviewer: "openrouter::reviewer-alt",
        },
      },
    });
    expect(saved.subagentRouting?.mode).toBe("custom");
    expect(saved.subagentRouting?.roleModels.explorer).toBe("openrouter::explorer-fast");
    expect(saved.subagentRouting?.roleModels.reviewer).toBe("openrouter::reviewer-alt");

    const cleared = writeAgentPreferences({
      subagentRouting: {
        mode: "custom",
        allowCrossProviderFallback: false,
        roleModels: {
          explorer: "",
          reviewer: "openrouter::reviewer-alt",
        },
      },
    });
    expect(cleared.subagentRouting?.roleModels.explorer).toBeUndefined();
    expect(cleared.subagentRouting?.roleModels.reviewer).toBe("openrouter::reviewer-alt");

    const reset = writeAgentPreferences({
      subagentRouting: {
        mode: "inherit_parent",
        allowCrossProviderFallback: false,
        roleModels: {},
      },
    });
    expect(reset.subagentRouting).toEqual({
      mode: "inherit_parent",
      allowCrossProviderFallback: false,
      roleModels: {},
    });
    expect(readAgentPreferences().subagentRouting).toEqual({
      mode: "inherit_parent",
      allowCrossProviderFallback: false,
      roleModels: {},
    });
  });
});
