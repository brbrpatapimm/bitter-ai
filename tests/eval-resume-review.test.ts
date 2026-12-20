// Run on the branch containing PR #14: npm run test:unit -- tests/eval-resume-review.test.ts
import { expect, test } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { evaluateLiveStopCondition } from "../scripts/eval/swebench-live-guards";

test("Resume: use only compatible task lists and leave the previous report intact on rejection", ({onTestFinished}) => {
  const root = mkdtempSync(join(tmpdir(), "bitter-eval-check-"));
  onTestFinished(() => rmSync(root,{recursive:true,force:true}));
  const output = join(root,"run.json");
  const run = (id:string, resume=false) => spawnSync(process.execPath,
    ["--conditions=react-server","--import","tsx","scripts/eval-swebench.ts","--dry-run","--only="+id,"--output="+output,...(resume?["--resume"]:[])],
    { encoding:"utf8", windowsHide:true, env:{...process.env,BITTER_DATA_DIR:join(root,"data")}, timeout:60000 });
  const read = () => JSON.parse(readFileSync(output,"utf8"));
  const first=run("SWE-07");
  expect(first.status,first.stderr).toBe(0);
  const same=run("SWE-07",true);
  expect(same.status,same.stderr).toBe(0);
  expect(read().results.map((r:{id:string})=>r.id)).toEqual(["SWE-07"]);
  const different=run("SWE-08",true);
  const final=read();
  expect(different.status,JSON.stringify({manifest:final.manifest.taskIds,actual:final.results.map((r:{id:string})=>r.id)})).toBe(1);
  expect(final.manifest.taskIds).toEqual(["SWE-07"]);
  expect(final.results).toHaveLength(1);
}, 190000);

const opts = { modelRequested:"mock", modelUsed:"mock", allowFallback:false, spentCostUsd:0, costBudgetUsd:1, spentTokens:0, tokenBudget:null, pilotOnly:false, costReadable:true };
test("Budget: allow a measured, under-budget run", () => {
  expect(evaluateLiveStopCondition({...opts, spentCostUsd:0.5}).shouldStop).toBe(false);
});
test("Budget: no next request once the entire budget was spent", () => {
  expect(evaluateLiveStopCondition({...opts, spentCostUsd:1}).shouldStop).toBe(true);
});
test("Budget: missing cost telemetry cannot be treated as a free non-pilot run", () => {
  expect(evaluateLiveStopCondition({...opts, costReadable:false}).shouldStop).toBe(true);
});
