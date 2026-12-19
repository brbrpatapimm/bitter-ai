import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const vitestCli = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const config = fileURLToPath(new URL("../vitest.core.config.mts", import.meta.url));
const result = spawnSync(
  process.execPath,
  [vitestCli, "run", "--config", config, ...process.argv.slice(2)],
  { stdio: "inherit", windowsHide: true },
);

if (result.error) {
  console.error(result.error);
}
process.exitCode = result.status ?? 1;
