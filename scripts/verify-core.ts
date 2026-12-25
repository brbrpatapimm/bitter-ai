import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BARE_TS_EMPTY_CATCH_RE = /^\s*(?:\}\s*)?catch\s*(?:\([^)]*\))?\s*\{\s*\}\s*$/;
const TS_IGNORE_RE = /@ts-ignore\b/;
const FORBIDDEN_CORE_IMPORT_RE = /from\s+["']@\/lib\/visual-flow/;

function checkStaticHarnessGuards(repoRoot: string): {
  bareCatches: string[];
  tsIgnores: string[];
  layerViolations: string[];
  largeModules: string[];
} {
  const bareCatches: string[] = [];
  const tsIgnores: string[] = [];
  const layerViolations: string[] = [];
  const largeModules: string[] = [];

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
        const skipEmbeddedTemplates =
          rel.includes("/ps-script") || rel.includes("/browser/") || rel === "lib/automation/uia-tabs.ts";
        const content = fs.readFileSync(full, "utf8");
        const lines = content.split(/\r?\n/);
        if (rel.startsWith("lib/") && lines.length > 600) {
          largeModules.push(`${rel} (${lines.length} LOC)`);
        }
        lines.forEach((line, idx) => {
          if (!skipEmbeddedTemplates && BARE_TS_EMPTY_CATCH_RE.test(line)) {
            bareCatches.push(`${rel}:${idx + 1}`);
          }
          if (TS_IGNORE_RE.test(line)) {
            tsIgnores.push(`${rel}:${idx + 1}`);
          }
          if (rel.startsWith("lib/chat/") && FORBIDDEN_CORE_IMPORT_RE.test(line)) {
            layerViolations.push(`${rel}:${idx + 1}`);
          }
        });
      }
    }
  };
  walk(path.join(repoRoot, "lib"));
  walk(path.join(repoRoot, "app"));
  return { bareCatches, tsIgnores, layerViolations, largeModules };
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const guards = checkStaticHarnessGuards(repoRoot);
if (guards.bareCatches.length > 0) {
  console.error("Silent empty catch block(s) detected (handle explicitly or call reportSwallowedError):");
  for (const h of guards.bareCatches) console.error(`  - ${h}`);
  process.exit(1);
}
if (guards.tsIgnores.length > 0) {
  console.error("@ts-ignore directive(s) detected (fix types instead of suppressing):");
  for (const h of guards.tsIgnores) console.error(`  - ${h}`);
  process.exit(1);
}
if (guards.layerViolations.length > 0) {
  console.error("Core harness layer boundary violation(s) detected:");
  for (const h of guards.layerViolations) console.error(`  - ${h}`);
  process.exit(1);
}
if (guards.largeModules.length > 0) {
  console.warn(`[verify-core] Note: ${guards.largeModules.length} lib/ module(s) exceed 600 LOC.`);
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
