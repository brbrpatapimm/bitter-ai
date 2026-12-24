import { afterAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type OpenAI from "openai";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";
import {
  ContextBudgetExceededError,
  computeEffectiveOutputLimit,
  computeModelMessageBudget,
  estimateInlineAttachmentTokens,
  estimateMessagesTokens,
  estimateToolsTokens,
  fitMessagesToModelBudget,
} from "@/lib/chat/request-budget";
import { compactToolSchemas } from "@/lib/token-optimizer";
import {
  collectUncompactedToolCallIds,
  FileReadDedupCache,
} from "@/lib/efficiency-engine";
import { readLocalFile, invalidateLocalFileReadCache } from "@/lib/local-fs/read-write";
import { VersionedReadCache } from "@/lib/compactor/must-keep";
import { callSubagentModel } from "@/lib/subagents/model-caller";

const capturedSubagentPayloads: Array<Record<string, unknown>> = [];

vi.mock("@/lib/llm", () => ({
  getClientForModel: (id: string) => ({
    upstreamModel: id,
    client: {
      chat: {
        completions: {
          create: async (payload: Record<string, unknown>) => {
            capturedSubagentPayloads.push(payload);
            return {
              choices: [{ message: { role: "assistant", content: "Subagent done." } }],
            };
          },
        },
      },
    },
  }),
  isRateLimitOrRetryableError: () => ({ retryable: false }),
  isModelOnCooldown: () => false,
  markModelTemporarilyUnavailable: () => undefined,
}));

const tempRoot = mkdtempSync(join(tmpdir(), "bitter-ad11-budget-"));
afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

function buildLargeMcpCatalog(count: number): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const coreTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a workspace file safely with exact line range bounds and content verification.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Workspace relative file path to read." },
            start_line: { type: "number", description: "Optional starting 1-based line number." },
            end_line: { type: "number", description: "Optional ending 1-based line number." },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_file",
        description: "Apply a minimal surgical replacement to an existing workspace file.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Target file path." },
            target: { type: "string", description: "Exact existing snippet to replace." },
            replacement: { type: "string", description: "Replacement snippet." },
          },
          required: ["path", "target", "replacement"],
        },
      },
    },
  ];
  const mcpTools: OpenAI.Chat.Completions.ChatCompletionTool[] = Array.from({ length: count }, (_, idx) => ({
    type: "function",
    function: {
      name: idx === 0 ? "mcp__github__list_issues" : `mcp__catalog${idx}__inspect_resource_${idx}`,
      description: `Detailed remote MCP capability #${idx} for querying external metadata, pagination tokens, and verbose audit logs across environments.`,
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: `Verbose filter query parameter for resource #${idx}.` },
          limit: { type: "number", description: "Maximum number of items returned in one page." },
        },
      },
    },
  }));
  return [...coreTools, ...mcpTools];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

describe("Card 11 — Unified model budget, versioned read cache, and telemetry", () => {
  it("applies the unified budget formula without double-counting attachments across main chat, provider switch, and subagents", async () => {
    const mcpCatalog = buildLargeMcpCatalog(40);
    const messagesWithInlineImage: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: "System instructions for Bitter AI." },
      { role: "user", content: "Jangan edit src/billing/core.ts." },
      { role: "assistant", content: "Noted." },
      {
        role: "user",
        content: [
          { type: "text", text: "Periksa screenshot UI & kode Unicode: 日本語 🚀 — cek fungsi pembayaran." },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        ],
      },
      { role: "assistant", content: Array.from({ length: 600 }, (_, i) => `codeLine_${i}();`).join("\n") },
      { role: "user", content: "Lanjutkan perbaikan berdasarkan github issue terbaru." },
    ];

    // Inline attachment counted ONCE via estimateInlineAttachmentTokens (not double-counted)
    expect(estimateInlineAttachmentTokens(messagesWithInlineImage)).toBe(256);
    const budget = computeModelMessageBudget({
      contextWindow: 4096,
      tools: mcpCatalog.slice(0, 2),
      requestedMaxOutputTokens: 1024,
      uncountedAttachmentTokens: 128,
      marginTokens: 128,
    });
    expect(budget.reservedOutputTokens).toBe(1024);
    expect(budget.uncountedAttachmentTokens).toBe(128);
    expect(budget.availableMessageTokens).toBe(
      4096 - budget.reservedOutputTokens - budget.reservedToolTokens - 128 - 128
    );
    expect(budget.tokenCountSource).toBe("estimated");

    // Main chat builder + provider switch: big -> small -> big without mutating original history
    const snapshotBefore = JSON.stringify(messagesWithInlineImage);
    const { buildReqPayload } = createModelRequestBuilder({
      chatMessages: messagesWithInlineImage,
      liveCatalogById: new Map([
        ["big-model", { id: "big-model", name: "Big", contextWindow: 128000, maxOutputTokens: 4096, supportsTools: true }],
        ["small-model", { id: "small-model", name: "Small", contextWindow: 4096, maxOutputTokens: 1024, supportsTools: true }],
        ["tiny-model", { id: "tiny-model", name: "Tiny", contextWindow: 350, maxOutputTokens: 256, supportsTools: false }],
      ]),
      stepProgress: {},
      effectiveEffort: "medium",
      step: 1,
      turnProgress: {},
      toolTurn: { verification: { status: "idle" } },
      isActiveDesktopContext: false,
      loadedLazyMcpTools: new Map(),
      agentTools: mcpCatalog,
      message: "Lanjutkan perbaikan berdasarkan github issue terbaru.",
      recentContextText: "",
      conversationId: "conv-11",
      currentTurnId: "turn-11",
      useFreshAcpSessionThisStep: false,
    } as never);

    const bigReq = buildReqPayload("big-model");
    expect(JSON.stringify(bigReq.messages)).toContain("codeLine_599");
    expect(bigReq.max_tokens).toBe(4096);

    const smallReq = buildReqPayload("small-model");
    const smallToolTokens = estimateToolsTokens(smallReq.tools);
    const smallMsgTokens = estimateMessagesTokens(smallReq.messages);
    const smallEffectiveOut = computeEffectiveOutputLimit({
      contextWindow: 4096,
      inputTokens: smallMsgTokens,
      reservedToolTokens: smallToolTokens,
      overheadTokens: 128,
      requestedMaxOutputTokens: 1024,
    });
    expect(smallReq.max_tokens).toBe(smallEffectiveOut);
    expect(smallMsgTokens + smallToolTokens + (smallReq.max_tokens ?? 0) + 128).toBeLessThanOrEqual(4096);
    // Optional irrelevant MCP tools pruned on tight window while keeping relevant mcp__github__list_issues & core tools
    const smallToolNames = (smallReq.tools ?? [])
      .filter((t): t is Extract<OpenAI.Chat.Completions.ChatCompletionTool, { type: "function" }> => t.type === "function")
      .map((t) => t.function.name);
    expect(smallToolNames).toContain("read_file");
    expect(smallToolNames).toContain("mcp__github__list_issues");
    expect(smallToolNames.length).toBeLessThan(mcpCatalog.length);
    // Active constraint preserved even on tight small model
    expect(JSON.stringify(smallReq.messages)).toContain("src/billing/core.ts");

    // Original history strictly unmutated
    expect(JSON.stringify(messagesWithInlineImage)).toBe(snapshotBefore);

    // Impossible tiny window rejected with exact ContextBudgetExceededError
    expect(() => buildReqPayload("tiny-model")).toThrow(ContextBudgetExceededError);

    // Subagent path also uses unified budget calculator without mutating caller messages
    capturedSubagentPayloads.length = 0;
    const subMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: "Subagent system instructions." },
      { role: "user", content: "Jangan edit src/billing/core.ts." },
      { role: "assistant", content: "x".repeat(16_000) },
      { role: "user", content: "Summarize billing state." },
    ];
    const subBefore = JSON.stringify(subMessages);
    await callSubagentModel({
      modelChain: ["small-sub"],
      messages: subMessages,
      tools: mcpCatalog.slice(0, 6),
      withTools: true,
      maxTokens: 2048,
      contextWindow: 4096,
      perStepTimeoutMs: 5000,
      signal: new AbortController().signal,
      onModelUsed: () => undefined,
    });
    expect(JSON.stringify(subMessages)).toBe(subBefore);
    expect(capturedSubagentPayloads).toHaveLength(1);
    const subSent = capturedSubagentPayloads[0];
    const sentMsgs = subSent.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[];
    const sentTools = subSent.tools as OpenAI.Chat.Completions.ChatCompletionTool[] | undefined;
    const sentMaxTok = Number(subSent.max_tokens);
    expect(estimateMessagesTokens(sentMsgs) + estimateToolsTokens(sentTools) + sentMaxTok + 128).toBeLessThanOrEqual(4096);
    expect(JSON.stringify(sentMsgs)).toContain("src/billing/core.ts");
  });

  it("serves zero stale cache responses across same-size/same-mtime mid-file edits, renames, undo, external edits, git checkout, and post-compaction re-reads", () => {
    const repoDir = mkdtempSync(join(tempRoot, "repo-"));
    const filePath = join(repoDir, "service.ts");
    const fixedTime = new Date(1710000000000);

    // Initialize temp git repo for checkout verification
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir, stdio: "ignore", windowsHide: true });

    const v1 = "export const HEADER = 'v1';\nexport const MIDDLE = 'AAAA_1111';\nexport const FOOTER = 'end';\n";
    const v2SameSizeMidEdit =
      "export const HEADER = 'v1';\nexport const MIDDLE = 'BBBB_2222';\nexport const FOOTER = 'end';\n";
    expect(v1.length).toBe(v2SameSizeMidEdit.length);

    writeFileSync(filePath, v1, "utf8");
    utimesSync(filePath, fixedTime, fixedTime);
    execFileSync("git", ["add", "service.ts"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "v1"], { cwd: repoDir, stdio: "ignore", windowsHide: true });

    const dedup = new FileReadDedupCache();
    const versioned = new VersionedReadCache();
    const activeIds = new Set<string>(["tc-1"]);

    // 1. Initial read & cache hit when unchanged + still present in active context
    const r1 = readLocalFile("service.ts", repoDir);
    expect(r1.content).toBe(v1);
    const d1 = dedup.checkAndRecord({
      workspace: repoDir,
      filePath: r1.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "hash-anchored",
      content: r1.content!,
      step: 1,
      toolCallId: "tc-1",
      activeFullToolCallIds: activeIds,
    });
    expect(d1.hit).toBe(false);

    const d1Hit = dedup.checkAndRecord({
      workspace: repoDir,
      filePath: r1.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "hash-anchored",
      content: r1.content!,
      step: 2,
      toolCallId: "tc-2",
      activeFullToolCallIds: activeIds,
    });
    expect(d1Hit.hit).toBe(true);
    expect(d1Hit.reason).toBe("hit");

    // Different format or workspace MUST NOT reuse cache entry
    const dFormatDiff = dedup.checkAndRecord({
      workspace: repoDir,
      filePath: r1.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "raw",
      content: r1.content!,
      step: 2,
      toolCallId: "tc-2-raw",
      activeFullToolCallIds: activeIds,
    });
    expect(dFormatDiff.hit).toBe(false);

    const dWsDiff = dedup.checkAndRecord({
      workspace: `${repoDir}-other`,
      filePath: r1.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "hash-anchored",
      content: r1.content!,
      step: 2,
      toolCallId: "tc-2-ws",
      activeFullToolCallIds: activeIds,
    });
    expect(dWsDiff.hit).toBe(false);

    // 2. Same size + same mtime mid-file edit (external editor change) -> ZERO stale response
    writeFileSync(filePath, v2SameSizeMidEdit, "utf8");
    utimesSync(filePath, fixedTime, fixedTime);
    const r2 = readLocalFile("service.ts", repoDir);
    expect(r2.content).toBe(v2SameSizeMidEdit);
    const d2 = dedup.checkAndRecord({
      workspace: repoDir,
      filePath: r2.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "hash-anchored",
      content: r2.content!,
      step: 3,
      toolCallId: "tc-3",
      activeFullToolCallIds: activeIds,
    });
    expect(d2.hit).toBe(false);
    expect(d2.reason).toBe("content_changed");
    activeIds.add("tc-3");

    // 3. Post-compaction: when prior tool output was compacted/dropped, re-read is allowed
    const compactedMessages = [
      { role: "tool", tool_call_id: "tc-3", content: "[Micro-Compacted read_file(\"service.ts\") — pruned]" },
    ];
    const afterCompactIds = collectUncompactedToolCallIds(compactedMessages);
    expect(afterCompactIds.has("tc-3")).toBe(false);
    const dPostCompact = dedup.checkAndRecord({
      workspace: repoDir,
      filePath: r2.resolvedPath,
      startLine: 1,
      endLine: 3,
      format: "hash-anchored",
      content: r2.content!,
      step: 4,
      toolCallId: "tc-4",
      activeFullToolCallIds: afterCompactIds,
    });
    expect(dPostCompact.hit).toBe(false);
    expect(dPostCompact.reason).toBe("compacted_away");
    expect(dedup.getStats().reReadsAfterCompaction).toBe(1);
    expect(dedup.getStats().staleContentRejects).toBe(1);

    // 4. Git checkout branch switch -> fresh bytes, zero stale read
    execFileSync("git", ["checkout", "-b", "feature-v2"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    const laterTime = new Date(1710000060000);
    utimesSync(filePath, laterTime, laterTime);
    execFileSync("git", ["add", "service.ts"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "v2"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["checkout", "-"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    expect(readLocalFile("service.ts", repoDir).content).toBe(v1);

    // 5. Undo simulation + VersionedReadCache format isolation
    versioned.set(repoDir, "service.ts", 1, 3, d1.contentHash, v1, "hash-anchored");
    expect(versioned.get(repoDir, "service.ts", 1, 3, d1.contentHash, "hash-anchored")).toBe(v1);
    expect(versioned.get(repoDir, "service.ts", 1, 3, d1.contentHash, "raw")).toBeNull();
    versioned.invalidatePath(repoDir, "service.ts");
    expect(versioned.get(repoDir, "service.ts", 1, 3, d1.contentHash, "hash-anchored")).toBeNull();

    // 6. Rename invalidates old path and reads new path cleanly
    const renamedPath = join(repoDir, "service-renamed.ts");
    renameSync(filePath, renamedPath);
    invalidateLocalFileReadCache("service.ts", repoDir);
    dedup.invalidatePath(r1.resolvedPath, repoDir);
    expect(readLocalFile("service.ts", repoDir).error).toBeTruthy();
    expect(readLocalFile("service-renamed.ts", repoDir).content).toBe(v1);
  });

  it("compares baseline vs optimized configuration on Indonesian, code, Unicode, attachment, and large MCP fixtures with p50/p95 telemetry", () => {
    const rawMcpCatalog = buildLargeMcpCatalog(50);
    const compactedCatalog = compactToolSchemas(rawMcpCatalog);

    const fixtureMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: "Aturan proyek: pertahankan kompatibilitas API dan jangan hapus tes." },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "Tolong audit modul autentikasi — teks Indonesia + Unicode (日本語, café, 🚀) serta lampiran dummy.",
          },
          { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
        ],
      },
      ...Array.from({ length: 12 }, (_, idx) => [
        {
          role: "assistant" as const,
          content: null,
          tool_calls: [
            {
              id: `tc-dup-${idx}`,
              type: "function" as const,
              function: { name: "read_file", arguments: JSON.stringify({ path: "src/auth.ts" }) },
            },
          ],
        },
        {
          role: "tool" as const,
          tool_call_id: `tc-dup-${idx}`,
          // Duplicate identical reads of src/auth.ts across earlier turns
          content: `export function verifyToken(raw: string): boolean {\n${"  // repeated auth code block\n".repeat(18)}  return raw.length > 0;\n}`,
        },
      ]).flat(),
      { role: "user", content: "Fokus periksa issue github untuk auth token." },
    ];

    const baselineToolTokens = estimateToolsTokens(rawMcpCatalog);
    const compactedToolTokens = estimateToolsTokens(compactedCatalog);
    expect(compactedToolTokens).toBeLessThan(baselineToolTokens);

    const latenciesMs: number[] = [];
    let lastOptimized: ReturnType<typeof fitMessagesToModelBudget> | null = null;
    for (let sample = 0; sample < 25; sample++) {
      const t0 = performance.now();
      lastOptimized = fitMessagesToModelBudget({
        model: "tight-8k",
        messages: fixtureMessages,
        contextWindow: 8192,
        tools: compactedCatalog,
        supportsTools: true,
        requestedMaxOutputTokens: 1024,
        measuredInputTokens: null,
      });
      latenciesMs.push(performance.now() - t0);
    }

    const sortedLat = latenciesMs.slice().sort((a, b) => a - b);
    const p50 = percentile(sortedLat, 50);
    const p95 = percentile(sortedLat, 95);

    expect(lastOptimized).not.toBeNull();
    expect(lastOptimized!.telemetry.tokenCountSource).toBe("estimated");
    expect(lastOptimized!.telemetry.droppedOptionalToolsCount).toBeGreaterThan(0);
    expect(lastOptimized!.telemetry.trimReasons.length).toBeGreaterThan(0);
    expect(lastOptimized!.telemetry.blockTokens.systemHead).toBeGreaterThan(0);
    expect(lastOptimized!.telemetry.blockTokens.activeTurn).toBeGreaterThan(0);
    expect(lastOptimized!.estimatedTokens).toBeLessThanOrEqual(lastOptimized!.availableMessageTokens!);
    expect(p50).toBeGreaterThanOrEqual(0);
    expect(p95).toBeLessThan(500);
  });
});
