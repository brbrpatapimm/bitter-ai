import { test } from "vitest";
import assert from "node:assert/strict";

test("deep-research-gpt-researcher: /research trigger, comparison planner, authority ranking, excerpt extraction & recursive R2", async () => {
  const dr = await import("@/lib/deep-research");

  assert.equal(dr.isDeepResearchPrompt("/research Tauri v2 vs Electron performance 2026"), true);
  assert.equal(dr.isDeepResearchPrompt("fix bug di route.ts"), false);

  const vsAngles = dr.buildResearchAngles("Tauri v2 vs Electron");
  assert.equal(vsAngles.length, 4);
  assert.ok(vsAngles.some((q) => q.includes("Tauri v2") && q.includes("Electron")));
  assert.ok(vsAngles.some((q) => q.toLowerCase().includes("tradeoffs")));

  const kws = ["tauri", "electron", "memory", "benchmark"];
  const scoreGithub = dr.scoreResearchCandidate(
    {
      title: "Tauri v2 vs Electron memory benchmark 2026",
      url: "https://github.com/tauri-apps/tauri",
      domain: "github.com",
      snippet: "Detailed memory benchmark comparing Tauri v2 and Electron in 2026.",
      source: "web",
    },
    kws
  );
  const scoreSpam = dr.scoreResearchCandidate(
    {
      title: "Random thread",
      url: "https://www.quora.com/random",
      domain: "quora.com",
      snippet: "short",
      source: "web",
    },
    kws
  );
  assert.ok(scoreGithub > scoreSpam + 15, "Authoritative domain must strongly outrank low-signal domain");

  const rawDoc = [
    "Cookie Policy: Accept all cookies to browse our menu links and sign up for newsletter.",
    "Navigation: Home | About | Pricing | Contact | Careers | Legal | Privacy | Terms",
    "In 2026 benchmarks, Tauri v2 uses 42MB idle RAM compared to Electron using 210MB RAM — a 80% memory reduction in production desktop apps.",
    "Another unrelated footer paragraph discussing copyright notices and trademark disclosures.",
  ].join("\n\n");
  const excerpt = dr.extractHighSignalExcerpts(rawDoc, kws, 260);
  assert.ok(excerpt.includes("42MB idle RAM"), "High-signal benchmark paragraph must be preserved over boilerplate");

  const r2 = dr.buildRecursiveFollowUpQueries("Tauri v2 vs Electron", vsAngles, [
    { title: "Overview", snippet: "General architecture summary" },
  ]);
  assert.equal(r2.length, 2);
  assert.ok(r2.some((q) => /benchmark|metric|security|limitation/i.test(q)));
});
