import path from "node:path";
import { defineConfig } from "@playwright/test";
import { appOrigin, appPort, e2eDataDir, fixtureOrigin } from "./tests/e2e/fixtures/settings.mjs";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 90_000,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: appOrigin,
    browserName: "chromium",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node tests/e2e/fixtures/server.mjs",
      url: `${fixtureOrigin}/health`,
      reuseExistingServer: false,
    },
    {
      command: `npm run dev -- --hostname 127.0.0.1 --port ${appPort}`,
      url: `${appOrigin}/api/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: fixtureOrigin,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "bitter-playwright-fixture",
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.resolve("tests/e2e/fixtures/fonts.cjs"),
        BITTER_LOCAL_MODE: "1",
        BITTER_DATA_DIR: e2eDataDir,
        FREELLMAPI_BASE_URL: `${fixtureOrigin}/v1`,
        FREELLMAPI_API_KEY: "bitter-playwright-local-key",
      },
    },
  ],
});
