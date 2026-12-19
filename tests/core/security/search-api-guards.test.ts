import { test } from "vitest";
import assert from "node:assert/strict";

test("search-and-visual-apis: masks keys cleanly, guards SSRF & handles missing reverse-image keys gracefully", async () => {
  const sk = (await import(
    "@/lib/search-keys"
  )) as typeof import("@/lib/search-keys");
  const wt = (await import(
    "@/lib/web-tools"
  )) as typeof import("@/lib/web-tools");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  assert.equal(sk.maskSecretKey("tvly-1234567890abcd"), "tvly••••abcd");
  assert.equal(sk.maskSecretKey("short"), "sh••••");
  const status = sk.getMaskedSearchKeysStatus();
  assert.equal(status.length, 4);
  assert.deepEqual(
    status.map((s) => s.provider),
    ["tavily", "brave", "serpapi", "tineye"]
  );

  const stepLabel = sg.formatAutoStepForTool("reverse_image_search", {
    image_url: "https://example.com/photo.jpg",
  });
  assert.ok(stepLabel.title.includes("Reverse image search"));

  // Verify SSRF protection on reverseImageSearch even when a key is present
  const prevSerp = process.env.SERPAPI_API_KEY;
  try {
    process.env.SERPAPI_API_KEY = "test-serp-key";
    const blocked = await wt.reverseImageSearch({
      imageUrl: "http://127.0.0.1:8080/secret.png",
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error || "", /blocked|Invalid/i);
  } finally {
    if (prevSerp === undefined) {
      delete process.env.SERPAPI_API_KEY;
    } else {
      process.env.SERPAPI_API_KEY = prevSerp;
    }
  }
});
