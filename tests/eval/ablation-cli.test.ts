import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { STAGE05_FEATURES, type AblationReport } from "@/scripts/eval/ablation";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

function runCli(args: string[]) {
  return spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", "scripts/eval-ablation.ts", ...args],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 }
  );
}

describe("Stage 05 — Ablation Report CLI", () => {
  it("runs --demo-local and outputs sanitized JSON and Markdown across all 6 features without changing defaults", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-abl-cli-"));
    tmpDirs.push(dir);
    const outJson = path.join(dir, "ablation.json");
    const outMd = path.join(dir, "ablation.md");

    const res = runCli(["--demo-local", `--output=${outJson}`, `--report-md=${outMd}`]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("no product defaults were changed");

    const report = JSON.parse(fs.readFileSync(outJson, "utf8")) as AblationReport;
    expect(report.mode).toBe("simulated");
    expect(report.features).toHaveLength(STAGE05_FEATURES.length);
    for (const f of report.features) {
      expect(f.completePairs).toBe(1);
      expect(f.wins).toBe(1);
      expect(f.decision).toBe("unmeasured_hold");
    }
    const md = fs.readFileSync(outMd, "utf8");
    for (const f of STAGE05_FEATURES) {
      expect(md).toContain(f.label);
    }
  });

  it("rejects missing arguments and malformed input files cleanly", () => {
    expect(runCli([]).status).toBe(1);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-abl-bad-"));
    tmpDirs.push(dir);
    const badFile = path.join(dir, "bad.json");
    fs.writeFileSync(badFile, '{"notPairs":true}');
    expect(runCli([`--input=${badFile}`]).status).toBe(1);
  });
});
