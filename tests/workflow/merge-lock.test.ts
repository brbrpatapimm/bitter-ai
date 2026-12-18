import { describe, expect, it } from "vitest";
import { withGitRootMergeLock } from "@/lib/workflow/git/merge-lock";
import { getWorkflowRuntimeState } from "@/lib/workflow/registry";

describe("withGitRootMergeLock & singleton registry", () => {
  it("returns the exact same runtime registry instance across calls", () => {
    const a = getWorkflowRuntimeState();
    const b = getWorkflowRuntimeState();
    expect(a).toBe(b);
  });

  it("serializes concurrent operations targeting the same gitRoot", async () => {
    const order: string[] = [];
    const repoPath = "C:\\Temp\\SameRepo";

    const p1 = withGitRootMergeLock(repoPath, async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 35));
      order.push("end-1");
      return 1;
    });
    const p2 = withGitRootMergeLock(repoPath.toLowerCase(), async () => {
      order.push("start-2");
      order.push("end-2");
      return 2;
    });

    const results = await Promise.all([p1, p2]);
    expect(results).toEqual([1, 2]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
    expect(getWorkflowRuntimeState().mergeLocks.size).toBe(0);
  });
});
