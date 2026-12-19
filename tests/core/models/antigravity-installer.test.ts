import { test } from "vitest";
import assert from "node:assert/strict";

test("antigravity-installer: extracts official manifest base URL and exposes clean Gemini install label", async () => {
  const hub = await import("@/lib/providers-hub");
  assert.equal(
    hub.extractAgyDownloadBaseUrl(
      '$DOWNLOAD_BASE_URL = "https://custom-updater.run.app/"\n$TARGET_DIR = "foo"'
    ),
    "https://custom-updater.run.app"
  );
  assert.ok(
    hub.extractAgyDownloadBaseUrl("no url here").startsWith("https://antigravity-cli-auto-updater"),
    "Falls back to official Google Antigravity auto-updater base URL"
  );
  const status = hub.listProvidersHubStatus();
  const gemini = status.providers.find((p) => p.id === "gemini");
  assert.ok(gemini, "Gemini provider must exist in hub");
  assert.ok(
    gemini.installCommand?.includes("Google Antigravity CLI"),
    "Gemini Runtime install label must advertise Google Antigravity CLI, not legacy @google/gemini-cli"
  );
});
