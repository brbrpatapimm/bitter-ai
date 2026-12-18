import { describe, expect, it } from "vitest";
import { parseParallelSliceSpecs } from "@/lib/workflow-orchestrator";

describe("parseParallelSliceSpecs", () => {
  it("parses up to 4 slices with owned files guidance", () => {
    const raw = `Plan:
\`\`\`json
{
  "slices": [
    { "role": "API Slice", "files": ["app/api/a.ts"], "prompt": "Update route" },
    { "role": "UI Slice", "files": ["components/b.tsx", "components/c.tsx"], "prompt": "Update UI" },
    { "role": "Store Slice", "prompt": "Update store" },
    { "role": "Test Slice", "prompt": "Add tests" },
    { "role": "Extra Fifth Slice", "prompt": "Should be capped" }
  ]
}
\`\`\``;
    const slices = parseParallelSliceSpecs(raw, "fallback prompt");
    expect(slices).toHaveLength(4);
    expect(slices[0].role).toBe("API Slice");
    expect(slices[0].prompt).toContain("Owned files (do not touch other slices): app/api/a.ts");
    expect(slices[1].prompt).toContain("components/b.tsx, components/c.tsx");
    expect(slices[2].prompt).toBe("Update store");
  });

  it("falls back to single Primary Slice Coder when JSON is missing or invalid", () => {
    const slices = parseParallelSliceSpecs("not json at all", "Do the fallback work");
    expect(slices).toEqual([
      {
        role: "Primary Slice Coder",
        prompt: "Do the fallback work",
      },
    ]);
  });
});
