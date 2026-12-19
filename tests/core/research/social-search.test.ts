import { test } from "vitest";
import assert from "node:assert/strict";

test("social-media-research: classifies --social & social signals, boosts social ranking & formats U9 social pills", async () => {
  const vn = (await import(
    "@/lib/vane-search"
  )) as typeof import("@/lib/vane-search");
  const dr = (await import(
    "@/lib/deep-research"
  )) as typeof import("@/lib/deep-research");
  const uc = (await import(
    "@/lib/url-citation"
  )) as typeof import("@/lib/url-citation");

  const explicitSocial = vn.classifyVaneQuery("/search --social trending AI tools 2026");
  assert.ok(explicitSocial.sources.includes("social"), "--social flag must activate social focus source");

  const autoIdSocial = vn.classifyVaneQuery("cari reaksi netizen di tiktok dan instagram soal fitur baru");
  assert.ok(autoIdSocial.sources.includes("social"), "Indonesian social media query must auto-add 'social'");

  const autoEnSocial = vn.classifyVaneQuery("what are people on Reddit and Bluesky saying about Tauri v2?");
  assert.ok(autoEnSocial.sources.includes("social"), "English social media query must auto-add 'social'");

  const socialBoosted = dr.scoreResearchCandidate(
    {
      title: "Creator update on TikTok",
      url: "https://www.tiktok.com/@creator/video/12345",
      snippet: "Viral video breakdown from TikTok creator",
      source: "social",
      domain: "tiktok.com",
    },
    ["creator", "tiktok", "viral"],
    ["web", "social"]
  );
  const nonSocialScore = dr.scoreResearchCandidate(
    {
      title: "Creator update on TikTok",
      url: "https://www.tiktok.com/@creator/video/12345",
      snippet: "Viral video breakdown from TikTok creator",
      source: "social",
      domain: "tiktok.com",
    },
    ["creator", "tiktok", "viral"],
    ["web", "academic"]
  );
  assert.ok(
    socialBoosted > nonSocialScore + 5,
    `Social focus source must boost social domains (${socialBoosted} vs ${nonSocialScore})`
  );

  assert.equal(uc.extractShortDomainLabel("https://youtu.be/dQw4w9WgXcQ"), "youtube");
  assert.equal(uc.extractShortDomainLabel("https://bsky.app/profile/alice.bsky.social/post/123"), "bluesky");
  assert.equal(uc.extractShortDomainLabel("https://x.com/openai/status/12345"), "x");
  assert.equal(uc.extractShortDomainLabel("https://www.threads.net/@zuck/post/123"), "threads");
  assert.equal(uc.extractShortDomainLabel("https://www.tiktok.com/@demo/video/123"), "tiktok");
  assert.equal(uc.extractShortDomainLabel("https://www.instagram.com/reel/abc/"), "instagram");
});
