import { buildDiverseFailoverBackups } from "@/lib/model-failover";
import { getStreamChunkIdleTimeoutMs } from "@/lib/model-failover";
import { getStreamMaxStepDurationMs } from "@/lib/model-failover";
import { isRateLimitOrRetryableError } from "@/lib/llm";
import { editLocalFileBatch } from "@/lib/code-intel";
import { editLocalFileSurgical } from "@/lib/code-intel";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildRuntimeGuardsCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-G20-01",
      pillar: "Guardrails & State",
      name: "editLocalFileSurgical & editLocalFileBatch reject empty/directory paths gracefully without throwing EISDIR",
      run: () => {
        const r1 = editLocalFileSurgical("", "foo", "bar", tmpDataDir);
        const r2 = editLocalFileSurgical(".", "foo", "bar", tmpDataDir);
        const r3 = editLocalFileBatch("", [{ target: "foo", replacement: "bar" }], tmpDataDir);
        const r4 = editLocalFileBatch(".", [{ target: "foo", replacement: "bar" }], tmpDataDir);
        return (
          !r1.ok &&
          /missing required 'path'/i.test(r1.error || "") &&
          !r2.ok &&
          /directory/i.test(r2.error || "") &&
          !r3.ok &&
          /missing required 'path'/i.test(r3.error || "") &&
          !r4.ok &&
          /directory/i.test(r4.error || "")
        );
      },
    },
    {
      id: "AR-G20-02",
      pillar: "Boss Stress Hardening",
      name: "Mid-stream chunk idle & max-step watchdogs bound stalled streams cleanly and classify timeout as retryable",
      run: () => {
        const fastIdle = getStreamChunkIdleTimeoutMs(false, false);
        const reasonIdle = getStreamChunkIdleTimeoutMs(true, false);
        const deskIdle = getStreamChunkIdleTimeoutMs(true, true);
        const reasonMax = getStreamMaxStepDurationMs(true, false);
        const retry = isRateLimitOrRetryableError(
          new Error("Mid-stream idle timeout after 55s (stalled upstream stream)")
        );
        return (
          deskIdle === 20_000 &&
          fastIdle === 35_000 &&
          reasonIdle === 55_000 &&
          reasonMax >= 120_000 &&
          reasonMax <= 180_000 &&
          retry.retryable
        );
      },
    },
    {
      id: "AR-G20-03",
      pillar: "Boss Stress Hardening",
      name: "buildDiverseFailoverBackups caps same-provider siblings and interleaves distinct external providers",
      run: () => {
        const backups = buildDiverseFailoverBackups(
          "antigravity::gemini-4-hydrogen-high",
          [
            "antigravity::claude-sonnet-4-6",
            "antigravity::claude-opus-4-6",
            "antigravity::gemini-3-flash",
            "antigravity::gemini-3-pro",
            "openrouter::nvidia/nemotron-3-ultra-550b-a55b:free",
            "openrouter::qwen/qwen3-coder:free",
            "nvidia::deepseek-ai/deepseek-r1",
            "groq::llama-3.3-70b-versatile",
          ],
          6
        );
        const agCount = backups.filter((b) => b.startsWith("antigravity::")).length;
        const providers = new Set(backups.map((b) => b.split("::")[0]));
        return backups.length === 6 && agCount <= 2 && providers.size >= 4;
      },
    },
  ];
}
