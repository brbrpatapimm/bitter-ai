import { beforeEach, expect, test, vi } from "vitest";
import { runAdversarialDiffCritic } from "@/lib/adversarial-critic";
import { verifyBeforeFinalReply } from "@/lib/chat/verification-gate";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { summarizeAppliedTurnDiff } from "@/lib/chat/turn-diff";
import { createTurnRunProgress, createTurnStepProgress } from "@/lib/chat/turn-progress";
import { runProjectVerification } from "@/lib/project-intel";
import type { FileProposal } from "@/lib/types";

vi.mock("@/lib/adversarial-critic", async (importActual) => ({
  ...await importActual<typeof import("@/lib/adversarial-critic")>(),
  runAdversarialDiffCritic: vi.fn(),
}));
vi.mock("@/lib/project-intel", () => ({ runProjectVerification: vi.fn() }));

function proposal(
  path: string,
  originalContent: string,
  proposedContent: string,
  status: FileProposal["status"] = "applied",
): FileProposal {
  return { id: path, kind: "write_file", path, originalContent, proposedContent, status };
}

type GateInput = Parameters<typeof verifyBeforeFinalReply>[0];

function runInput(items: FileProposal[]) {
  const toolTurn = createToolTurnState("test-model", process.cwd());
  toolTurn.hadFileEdits = true;
  return {
    calls: [],
    toolTurn,
    turnProgress: createTurnRunProgress(null),
    canUseLocalFs: true,
    isPlanMode: false,
    collectedToolItems: items,
    send: vi.fn<GateInput["send"]>(),
    assistantTextBeforeStep: "",
    chatMessages: [],
    stepProgress: createTurnStepProgress(false),
    isDesktopControlTurn: false,
    message: "Update the fixture",
    liveCatalog: { models: [], live: false },
    modelChain: [],
    request: new Request("http://localhost"),
  } satisfies GateInput;
}

beforeEach(() => vi.resetAllMocks());

test("counts net edited lines and excludes rejected edits and unchanged files", () => {
  expect(summarizeAppliedTurnDiff([
    proposal("app.ts", "before\nkeep\n", "middle\nkeep\n"),
    proposal("app.ts", "middle\nkeep\n", "after\nkeep\n"),
    proposal("app.ts", "after\nkeep\n", "rejected\n", "rejected"),
    proposal("reset.ts", "original\n", "changed\n"),
    proposal("reset.ts", "changed\n", "original\r\n"),
    proposal("new.ts", "", "line 1\nline 2\n"),
  ])).toEqual({ editedPaths: ["app.ts", "new.ts"], changedLines: 4 });
});

test("reviews a same-length rewrite after real verification", async () => {
  vi.mocked(runProjectVerification).mockResolvedValue({
    status: "passed", ok: true, command: "npm test", exitCode: 0, output: "passed",
  });
  vi.mocked(runAdversarialDiffCritic).mockResolvedValue({
    ok: true, ran: true, verdict: "approve", criticalIssues: [], durationMs: 1, summary: "clean",
    source: "deterministic-lsp", coderFamily: "other", criticModel: null, criticFamily: null,
  });
  const original = Array.from({ length: 20 }, (_, line) => `before${line}`).join("\n");
  const replacement = Array.from({ length: 20 }, (_, line) => `after${line}`).join("\n");
  const input = runInput([proposal("app.ts", original, replacement)]);

  await verifyBeforeFinalReply(input);

  expect(input.toolTurn.verification).toEqual({ status: "passed" });
  expect(runAdversarialDiffCritic).toHaveBeenCalledWith(expect.objectContaining({ touchedPaths: ["app.ts"] }));
});

test.each(["skipped", "unavailable"] as const)("does not report %s verification as run", async (status) => {
  const output = "No applicable verifier";
  vi.mocked(runProjectVerification).mockResolvedValue({
    status, ok: status === "skipped", command: "", exitCode: status === "skipped" ? 0 : 1, output,
  });
  const input = runInput([proposal("a.ts", "", "a\n"), proposal("b.ts", "", "b\n")]);

  await verifyBeforeFinalReply(input);
  await verifyBeforeFinalReply(input);

  expect(input.toolTurn.verification).toEqual({ status, reason: output });
  expect(runProjectVerification).toHaveBeenCalledTimes(1);
  expect(runAdversarialDiffCritic).not.toHaveBeenCalled();
  expect(input.send).not.toHaveBeenCalledWith("command_request", expect.anything());
});

test("records a failed command and requests repair", async () => {
  vi.mocked(runProjectVerification).mockResolvedValue({
    status: "failed", ok: false, command: "npm test", exitCode: 1, output: "assertion failed",
  });
  const input = runInput([proposal("app.ts", "before\n", "after\n")]);

  await expect(verifyBeforeFinalReply(input)).resolves.toBe("continue");
  expect(input.toolTurn.verification).toEqual({ status: "failed" });
  expect(runAdversarialDiffCritic).not.toHaveBeenCalled();
  expect(input.send).toHaveBeenCalledWith("command_request", expect.objectContaining({ status: "executed", exitCode: 1 }));
});

test("automatically rechecks a new edit after failed verification", async () => {
  vi.mocked(runProjectVerification)
    .mockResolvedValueOnce({
      status: "failed", ok: false, command: "npm test", exitCode: 1, output: "failed",
    })
    .mockResolvedValueOnce({
      status: "passed", ok: true, command: "npm test", exitCode: 0, output: "passed",
    });
  const input = runInput([proposal("app.ts", "old", "first")]);
  await expect(verifyBeforeFinalReply(input)).resolves.toBe("continue");
  expect(input.toolTurn.verification.status).toBe("failed");

  input.toolTurn.verification = { status: "pending" };
  input.collectedToolItems.push(proposal("app.ts", "first", "fixed"));
  await verifyBeforeFinalReply(input);
  expect(runProjectVerification).toHaveBeenCalledTimes(2);
  expect(input.toolTurn.verification.status).toBe("passed");
});
