import { defineConfig } from "vitest/config";
import baseConfig from "./vitest.config.mts";

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ["tests/core/**/*.test.ts"],
    exclude: ["node_modules", ".next", "packages", "src-tauri", ".agents"],
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
