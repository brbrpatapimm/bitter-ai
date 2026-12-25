import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BARE_TS_EMPTY_CATCH_RE = /^\s*(?:\}\s*)?catch\s*(?:\([^)]*\))?\s*\{\s*\}\s*$/;

function checkBareEmptyCatches(repoRoot: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
        if (rel.includes("/ps-script") || rel.includes("/browser/") || rel === "lib/automation/uia-tabs.ts") {
          continue; // Embedded PowerShell / DOM template strings
        }
        const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (BARE_TS_EMPTY_CATCH_RE.test(line)) {
            hits.push(`${rel}:${idx + 1}`);
          }
        });
      }
    }
  };
  walk(path.join(repoRoot, "lib"));
  walk(path.join(repoRoot, "app"));
  return hits;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const bareCatches = checkBareEmptyCatches(repoRoot);
if (bareCatches.length > 0) {
  console.error("Silent empty catch block(s) detected (handle explicitly or call reportSwallowedError):");
  for (const h of bareCatches) console.error(`  - ${h}`);
  process.exit(1);
}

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
