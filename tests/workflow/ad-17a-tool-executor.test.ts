import { expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";
import { runProjectVerification } from "@/lib/project-intel";

vi.mock("@/lib/project-intel", async (original) => ({
  ...(await original<typeof import("@/lib/project-intel")>()),
  runProjectVerification: vi.fn(),
}));

it("real executeSubagentToolCall only marks verified on genuine passing checks and honors abort on shell commands", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad17a-exec-"));
  try {
    let verifiedCount = 0;
    const ctrl = new AbortController();
    const ctx = {
      canUseLocalFs: true,
      canWrite: true,
      canVerify: true,
      localCwd: cwd,
      fileMap: new Map<string, string>(),
      role: "coder",
      subCheckpointId: "cp-test",
      signal: ctrl.signal,
      onFileEdited: () => {},
      onProjectVerified: () => {
        verifiedCount += 1;
      },
    };

    // Skipped / zero-test exit 0 must NOT mark verified
    vi.mocked(runProjectVerification).mockResolvedValueOnce({
      exitCode: 0,
      status: "skipped",
      ok: false,
      output: "No tests found",
      command: "node --test",
      zeroTestsDetected: true,
    });
    await executeSubagentToolCall("run_verification", { kind: "test" }, ctx);
    expect(verifiedCount).toBe(0);

    // Genuine passing verification marks verified
    vi.mocked(runProjectVerification).mockResolvedValueOnce({
      exitCode: 0,
      status: "passed",
      ok: true,
      output: "3 passed",
      command: "node --test",
    });
    await executeSubagentToolCall("run_verification", { kind: "test" }, ctx);
    expect(verifiedCount).toBe(1);

    // Aborted signal cancels run_command immediately before execution
    ctrl.abort();
    const abortedOut = JSON.parse(
      await executeSubagentToolCall("run_command", { command: "echo SHOULD_NOT_RUN" }, ctx)
    );
    expect(abortedOut.exitCode).toBe(130);
    expect(abortedOut.output).not.toContain("SHOULD_NOT_RUN");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
