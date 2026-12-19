import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { readLocalFile } from "@/lib/local-fs";
import { resolveAdaptiveCommandTimeoutMs } from "@/lib/local-fs";
import { findSymbolInWorkspace } from "@/lib/code-intel";
import { searchCodeInWorkspace } from "@/lib/code-intel";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildSwebenchCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-SWE-01",
      pillar: "Boss Stress Hardening",
      name: "Giant-repo git grep search_code & find_symbol locate matches past file #1,100 (zero 900-file truncation)",
      run: () => {
        const giantDir = path.join(tmpDataDir, "swe-giant-grep");
        fs.mkdirSync(giantDir, { recursive: true });
        for (let i = 0;i < 1100;i++) {
          const d = path.join(giantDir, `a_pkg_${String(Math.floor(i / 100)).padStart(2, "0")}`);
          fs.mkdirSync(d, { recursive: true });
          fs.writeFileSync(path.join(d, `f_${String(i).padStart(4, "0")}.py`), `def decoy_${i}():\n    return ${i}\n`, "utf8");
        }
        const zDir = path.join(giantDir, "z_final");
        fs.mkdirSync(zDir, { recursive: true });
        fs.writeFileSync(
          path.join(zDir, "needle.py"),
          `def resolve_window_aggregate_bug(x):\n    return x + 1\n`,
          "utf8"
        );
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@t",
        };
        execFileSync("git", ["init", "-q"], { cwd: giantDir, env, windowsHide: true });
        execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: giantDir, env, windowsHide: true });
        execFileSync("git", ["add", "-A"], { cwd: giantDir, env, windowsHide: true });
        execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: giantDir, env, windowsHide: true });

        const sRes = searchCodeInWorkspace(giantDir, "resolve_window_aggregate_bug");
        const fRes = findSymbolInWorkspace(giantDir, "resolve_window_aggregate_bug");
        return (
          sRes.matches.some((m) => m.file === "z_final/needle.py" && m.line === 1) &&
          fRes.definitions.some((d) => d.file === "z_final/needle.py" && d.line === 1)
        );
      },
    },
    {
      id: "AR-SWE-02",
      pillar: "Boss Stress Hardening",
      name: "Slow git pickaxe/blame timeout capped at 12s & >250KB file slices read cleanly while unsliced reads bound at 450 lines",
      run: () => {
        const pickaxeMs = resolveAdaptiveCommandTimeoutMs("git log -L 1173,1184:django/forms/models.py");
        const pickaxeS = resolveAdaptiveCommandTimeoutMs("git -c gc.auto=0 log -n 5 -S SECRET_KEY --oneline");
        const blameMs = resolveAdaptiveCommandTimeoutMs("git blame django/db/models/sql/query.py");
        const normalLogMs = resolveAdaptiveCommandTimeoutMs("git log -n 10 --oneline");
        const pytestMs = resolveAdaptiveCommandTimeoutMs("pytest -q tests/test_core.py");

        const bigFile = path.join(tmpDataDir, "huge_django_module.py");
        const lines: string[] = [];
        for (let i = 1;i <= 5200;i++) {
          lines.push(`# line ${i} padding ` + "x".repeat(52));
        }
        lines[5099] = "def deep_line_5100_target(): return True";
        fs.writeFileSync(bigFile, lines.join("\n"), "utf8"); // >350KB!

        const readRes = readLocalFile(bigFile, tmpDataDir);
        const deepSlice = formatFileWithHashAnchors(readRes.content ?? "", 5098, 5102, {
          maxUnslicedLines: 450,
          maxSliceLines: 600,
          includeHeader: true,
        });
        const unsliced = formatFileWithHashAnchors(readRes.content ?? "", undefined, undefined, {
          maxUnslicedLines: 450,
          maxSliceLines: 600,
          includeHeader: true,
        });

        return (
          pickaxeMs === 12_000 &&
          pickaxeS === 12_000 &&
          blameMs === 12_000 &&
          normalLogMs === 45_000 &&
          pytestMs === 180_000 &&
          !readRes.error &&
          deepSlice.includes("5100#") &&
          deepSlice.includes("deep_line_5100_target") &&
          deepSlice.includes("[Lines 5098-5102 of 5200 total]") &&
          unsliced.includes("Showing lines 1-450 of 5200 total") &&
          !unsliced.includes("5100#")
        );
      },
    },
  ];
}
