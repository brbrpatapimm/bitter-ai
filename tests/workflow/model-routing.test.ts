import { describe, expect, it } from "vitest";
import type { AvailableModel } from "@/lib/models";
import { resolveWorkflowModelChains } from "@/lib/workflow/runners/model-routing";

const sampleCatalog: AvailableModel[] = [
  {
    id: "antigravity::gemini-4-neon-high",
    name: "Gemini 4 Neon (High)",
    providerId: "antigravity",
    providerName: "Gemini",
    available: true,
    supportsTools: true,
    executionStatus: "ready",
  },
  {
    id: "openrouter::nvidia/nemotron-3-ultra-550b-a55b:free",
    name: "Nemotron 3 Ultra",
    providerId: "openrouter",
    providerName: "OpenRouter",
    available: true,
    supportsTools: true,
    executionStatus: "ready",
  },
];

describe("resolveWorkflowModelChains", () => {
  it("honors explicit custom model across all chains without downgrading reviewerChain", () => {
    const res = resolveWorkflowModelChains(
      "custom:antigravity::gemini-4-neon-high",
      sampleCatalog
    );
    expect(res.isExplicitCustomModel).toBe(true);
    expect(res.effectiveSmart[0]).toBe("antigravity::gemini-4-neon-high");
    expect(res.effectiveFast[0]).toBe("antigravity::gemini-4-neon-high");
    expect(res.reviewerChain[0]).toBe("antigravity::gemini-4-neon-high");
  });

  it("uses auto routing when preset is smartest", () => {
    const res = resolveWorkflowModelChains("smartest", sampleCatalog);
    expect(res.isExplicitCustomModel).toBe(false);
    expect(res.effectiveSmart.length).toBeGreaterThan(0);
    expect(res.reviewerChain.length).toBeGreaterThan(0);
  });
});
