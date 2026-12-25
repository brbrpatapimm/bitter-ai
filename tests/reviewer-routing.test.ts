import { beforeEach, expect, test, vi } from "vitest";
import { planAutoSubagents, resolveSubagentModelChain } from "@/lib/subagents/routing";
import { callSubagentModel } from "@/lib/subagents/model-caller";

const { setup, cooling, complete } = vi.hoisted(() => ({
  setup: vi.fn(), cooling: vi.fn(), complete: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({
  getClientForModel: setup,
  isModelOnCooldown: cooling,
  isRateLimitOrRetryableError: () => ({ retryable: true }),
  markModelTemporarilyUnavailable: vi.fn(),
}));

const plan = (message: string) => planAutoSubagents({
  enabled: true, canUseLocalFs: true, hasWorkspaceFiles: true, hasSourceCodeFiles: true,
  isDesktopControlTurn: false, autoDeepResearch: false, hasPriorConversationTurns: true,
  repoFileCount: 12, message,
});

test.each([
  "Perbaiki typo pada satu label di tombol simpan.",
  "Run tests and fix errors in this helper. Fix bug in formatDate.",
  "Sekarang audit perubahan sejauh ini secara baca-saja.",
  "Jalankan tes publik. Jika ada kegagalan, perbaiki berdasarkan bukti.",
])("small follow-ups do not require repo-wide scouting: %s", message => {
  expect(plan(message)).toBeNull();
});
test.each(["Audit seluruh codebase dan petakan risiko", "Audit the repository for circular imports",
  "Investigasi root cause aplikasi lambat saat startup"])("keep broad diagnostics: %s", message => {
  expect(plan(message)?.reason).toBe("audit_investigate");
});

test("CLI-only catalog does not synthesize eight API aliases before the real reviewer", () => {
  const id = "antigravity::review";
  expect(resolveSubagentModelChain([{ id, name: id }], [id])).toEqual([id]);
  expect(resolveSubagentModelChain([], [id])).toEqual([id]);
});

test("fallback cannot restore known unusable models", () => {
  const models = [
    { id: "no-tools", supportsTools: false }, { id: "busy", executionStatus: "exhausted" },
    { id: "off", available: false }, { id: "light-mini" },
  ].map(m => ({ ...m, name: m.id }));
  expect(resolveSubagentModelChain(models, models.map(m => m.id))).toEqual(["light-mini"]);
});

beforeEach(() => {
  vi.resetAllMocks();
  complete.mockResolvedValue({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  setup.mockImplementation((id: string) => ({
    client: { chat: { completions: { create: complete } } }, upstreamModel: id,
  }));
});

function call(modelChain: string[], pinnedModel?: string) {
  return callSubagentModel({ modelChain, pinnedModel, tools: [], withTools: false,
    messages: [{ role: "user", content: "Review the change" }], maxTokens: 128,
    perStepTimeoutMs: 1000, signal: new AbortController().signal, onModelUsed: vi.fn() });
}

test("cooldown is applied before the six-attempt cap", async () => {
  cooling.mockImplementation(id => id !== "ready");
  await call(["a","b","c","d","e","f","ready"]);
  expect(setup.mock.calls).toEqual([["ready"]]);
});

test("client initialization failure still allows a distinct fallback", async () => {
  setup.mockImplementationOnce(() => { throw new Error("provider offline"); });
  await call(["offline", "offline", "ready"]);
  expect(setup.mock.calls).toEqual([["offline"], ["ready"]]);
});

test("pinned reviewer never silently switches provider", async () => {
  complete.mockRejectedValueOnce(new Error("Connection error"));
  await expect(call(["other"], "pin")).rejects.toThrow("Pinned model");
  expect(setup.mock.calls).toEqual([["pin"]]);
});

test("do not claim a result when every model is cooling down", async () => {
  cooling.mockReturnValue(true);
  await expect(call(["a", "b"])).rejects.toThrow(/cooldown/i);
  expect(setup).not.toHaveBeenCalled();
});
