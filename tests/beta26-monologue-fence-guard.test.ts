import { describe, expect, it } from "vitest";
import { detectMonologueLoop } from "@/lib/stream-guard/turn-detectors";

describe("beta.26 monologue guard mid-stream code & tool fence immunity", () => {
  it("ignores repetitive lines inside an unclosed fenced code block mid-stream", () => {
    const repeatedCodeLine = "  if (val === expected) { results.push({ ok: true, key: field }); }\n";
    const midStream = "Applying the validator update now:\n```js\n" + repeatedCodeLine.repeat(20);
    expect(detectMonologueLoop(midStream).isLoop).toBe(false);
  });

  it("ignores repetitive XML tool_call blocks mid-stream", () => {
    const repeatedParam = "<parameter=item>if (a === b) return { ok: true, value: b };</parameter>\n";
    const midStream = "Updating module:\n<tool_call>\n<function=edit_file>\n" + repeatedParam.repeat(20);
    expect(detectMonologueLoop(midStream).isLoop).toBe(false);
  });

  it("still catches genuine runaway prose degeneration (>= 50% shingle repeat)", () => {
    const degenerate =
      "I will now check the file carefully and make sure everything looks good. ".repeat(14);
    const res = detectMonologueLoop(degenerate);
    expect(res.isLoop).toBe(true);
    expect(res.reason).toContain("repetitive_degeneration");
  });
});
