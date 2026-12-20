import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import { runProjectVerification } from "@/lib/project-intel";
import { BitterHeadlessClient } from "@/packages/sdk/src/client";
import { executeHeadlessRun } from "@/packages/cli/src/headless-runner";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 03 reproduction — pre-fix defect proofs", () => {
  it("03.03 & T10: SSE emitter locks terminal event and rejects duplicate/late done after error or done", async () => {
    const abort = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = createChatSseEmitter(controller, abort.signal);
        send("meta", { conversationId: "conv-1" });
        send("delta", { text: "partial" });
        send("error", { message: "provider dropped" });
        // Late/duplicate done after error MUST be dropped by terminal lock
        send("done", { conversationId: "conv-1", turnOutcome: { normal: true } });
        controller.close();
      },
    });
    const text = await new Response(stream).text();
    expect(text).toContain("event: error");
    expect(text).not.toContain("event: done");
  });

  it("03.03 & 03.06: evaluateTurnOutcome exposes canonical 7-status contract and enforces priority", () => {
    const cancelled = evaluateTurnOutcome({ aborted: true, verificationFailed: true }) as unknown as Record<string, unknown>;
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.normal).toBe(false);

    const failed = evaluateTurnOutcome({ verificationFailed: true }) as unknown as Record<string, unknown>;
    expect(failed.status).toBe("failed");
    expect(failed.normal).toBe(false);

    const blocked = evaluateTurnOutcome({ awaitingApproval: true }) as unknown as Record<string, unknown>;
    expect(blocked.status).toBe("blocked");
    expect(blocked.normal).toBe(false);
  });

  it("03.04: zero-test or all-skipped test runner output with exit code 0 cannot claim passed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-stage03-zero-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "zero-test-fixture",
        scripts: { test: 'node -e "console.log(\'Test Files  0 passed (0)\\n     Tests  0 passed (0)\\nNo test files found\')"' },
      }),
      "utf8"
    );
    fs.writeFileSync(path.join(dir, "index.js"), "export const x = 1;\n", "utf8");
    const ver = await runProjectVerification(dir, "test");
    expect(ver.status).not.toBe("passed");
  });

  it("03.06: SDK and CLI propagate non-verified failed/blocked turnOutcome instead of exiting 0", async () => {
    const failedDoneStream =
      'event: meta\ndata: {"conversationId":"c1"}\n\n' +
      'event: delta\ndata: {"text":"Model claims done"}\n\n' +
      'event: done\ndata: {"conversationId":"c1","turnOutcome":{"status":"failed","normal":false,"pauseReason":"verification_failed","pauseDetail":"Verification failed"}}\n\n';

    vi.stubGlobal("fetch", async () => new Response(failedDoneStream));
    const sdkRes = await new BitterHeadlessClient({ url: "http://127.0.0.1:1" }).runHeadless({ message: "Fix bug" });
    expect(sdkRes.ok).toBe(false);
    expect(sdkRes.exitCode).toBe(1);

    vi.stubGlobal("fetch", async () => new Response(failedDoneStream));
    const cliRes = await executeHeadlessRun(
      { url: "http://127.0.0.1:1", token: "tok" },
      { prompt: "Fix bug", format: "json", mode: "build", quiet: true }
    );
    expect(cliRes.ok).toBe(false);
    expect(cliRes.exitCode).toBe(1);
  });
});
