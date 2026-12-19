const { mkdtempSync, realpathSync, rmSync } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");

const root = process.cwd();
const { syncCodeGraph } = require(path.join(root, "lib/code-graph/indexer.ts"));
const { closeCodeGraphDb } = require(path.join(root, "lib/code-graph/db.ts"));
const baseDataDir = mkdtempSync(path.join(tmpdir(), "bitter-bench-index-"));

try {
  const { dbPath, ...stats } = syncCodeGraph(root, { baseDataDir });
  console.log(JSON.stringify(stats, null, 2));
  if (!stats.ok || stats.totalFiles === 0 || stats.truncated) process.exitCode = 1;
} finally {
  closeCodeGraphDb(root, baseDataDir);
  const resolved = realpathSync(baseDataDir);
  const parent = realpathSync(tmpdir());
  if (path.dirname(resolved) !== parent || !path.basename(resolved).startsWith("bitter-bench-index-")) {
    throw new Error("Unexpected temporary index path");
  }
  rmSync(resolved, { recursive: true, force: true });
}
