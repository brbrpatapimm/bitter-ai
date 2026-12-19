import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { getLocalFileReadCacheStats } from "@/lib/local-fs";
import { invalidateLocalFileReadCache } from "@/lib/local-fs";
import { readLocalFile } from "@/lib/local-fs";
import { writeLocalFile } from "@/lib/local-fs";
import { editLocalFileSurgical } from "@/lib/code-intel";
import { searchCodeInWorkspace } from "@/lib/code-intel";
import { filterModelChainForLocalPrivacy } from "@/lib/local-llm-hub";
import { getHardwareLocalModelRecommendations } from "@/lib/local-llm-hub";
import { isLocalOfflineModelId } from "@/lib/local-llm-hub";
import { resolveLocalEngineEndpoint } from "@/lib/local-llm-hub";
import { trimIdleRuntimeMemory } from "@/lib/runtime-hygiene";
import { computeRegressionDelta } from "@/lib/swe-diagnostics";
import { formatTestFailureDigestBlock } from "@/lib/swe-diagnostics";
import { parseTestFailureDigest } from "@/lib/swe-diagnostics";
import { SemanticStuckDetector } from "@/lib/swe-diagnostics";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildAutomationCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P4-01",
      pillar: "Guardrails & State",
      name: "Local Offline LLM Hub resolves Ollama/LM Studio/llama.cpp/Atomic loopback endpoints & Privacy Mode blocks 100% of cloud models",
      run: () => {
        const ol = resolveLocalEngineEndpoint("local-ollama::qwen2.5-coder:14b");
        const lm = resolveLocalEngineEndpoint("local-lmstudio::deepseek-r1-14b");
        const ac = resolveLocalEngineEndpoint("local-atomic::qwen3:8b");
        const cloud = resolveLocalEngineEndpoint("openrouter::anthropic/claude-sonnet-4");
        const filtered = filterModelChainForLocalPrivacy(
          [
            "antigravity::gemini-4-hydrogen-high",
            "openrouter::openai/gpt-5",
            "local-ollama::qwen2.5-coder:14b",
          ],
          [
            {
              id: "local-atomic::qwen3:8b",
              name: "Qwen3 8B",
              contextWindow: 32768,
              supportsTools: true,
              available: true,
            },
          ]
        );
        const recs16 = getHardwareLocalModelRecommendations(16);
        const fits14b = recs16.find((r) => r.modelTag === "qwen2.5-coder:14b")?.fitsHardware;
        const fits32b = recs16.find((r) => r.modelTag === "qwen2.5-coder:32b")?.fitsHardware;
        return (
          ol?.baseUrl === "http://127.0.0.1:11434/v1" &&
          lm?.baseUrl === "http://127.0.0.1:1234/v1" &&
          ac?.baseUrl === "http://127.0.0.1:1337/v1" &&
          cloud === null &&
          filtered.length === 2 &&
          filtered.every((id) => isLocalOfflineModelId(id)) &&
          fits14b === true &&
          fits32b === false
        );
      },
    },
    {
      id: "AR-P4-02",
      pillar: "Boss Stress Hardening",
      name: "mtime+size Read-File LRU Cache accelerates repeated reads, invalidates on write/edit & trims cleanly",
      run: () => {
        invalidateLocalFileReadCache();
        const cacheFile = path.join(tmpDataDir, "cached_sample.py");
        writeLocalFile(cacheFile, "x = 1\ny = 2\n", tmpDataDir);
        const r1 = readLocalFile(cacheFile, tmpDataDir);
        const statsAfterRead = getLocalFileReadCacheStats();
        writeLocalFile(cacheFile, "x = 100\ny = 200\n", tmpDataDir);
        const r2 = readLocalFile(cacheFile, tmpDataDir);
        const trimRes = trimIdleRuntimeMemory(false);
        const statsAfterTrim = getLocalFileReadCacheStats();
        return (
          r1.content === "x = 1\ny = 2\n" &&
          statsAfterRead.files >= 1 &&
          r2.content === "x = 100\ny = 200\n" &&
          trimRes.freedReadCacheFiles >= 1 &&
          statsAfterTrim.files === 0
        );
      },
    },
    {
      id: "AR-P4-03",
      pillar: "Boss Stress Hardening",
      name: "SWE Test Failure Digest parses pytest/Django tracebacks, filters venv noise & detects new regressions across runs",
      run: () => {
        const out1 = [
          'File "/usr/lib/python3.12/site-packages/pytest/runner.py", line 99, in run',
          'File "django/db/models/sql/query.py", line 420, in get_aggregation',
          "FAILED tests/agg/tests.py::test_window_sum - AssertionError: 2 != 1",
          "FAILED tests/agg/tests.py::test_window_avg - AssertionError: 3 != 1",
          "2 failed, 10 passed in 0.42s",
        ].join("\n");
        const out2 = [
          'File "django/db/models/sql/query.py", line 425, in get_aggregation',
          "FAILED tests/agg/tests.py::test_window_avg - AssertionError: 3 != 1",
          "FAILED tests/agg/tests.py::test_group_by_count - OperationalError: bad sql",
          "2 failed, 10 passed in 0.41s",
        ].join("\n");
        const d1 = parseTestFailureDigest("pytest -q tests/agg/tests.py", out1, 1);
        const d2 = parseTestFailureDigest("pytest -q tests/agg/tests.py", out2, 1);
        if (!d1 || !d2) return false;
        const delta = computeRegressionDelta(d1, d2);
        const block = formatTestFailureDigestBlock(d2, delta);
        return (
          d1.failedCount === 2 &&
          d1.passedCount === 10 &&
          d1.stackHotspots.some((h) => h.includes("django/db/models/sql/query.py:420")) &&
          !d1.stackHotspots.some((h) => h.includes("site-packages")) &&
          delta.fixedTests.includes("tests/agg/tests.py::test_window_sum") &&
          delta.newRegressions.includes("tests/agg/tests.py::test_group_by_count") &&
          block.includes("WARNING NEW REGRESSIONS")
        );
      },
    },
    {
      id: "AR-P4-04",
      pillar: "Guardrails & State",
      name: "OpenHands-inspired 4-Pattern SemanticStuckDetector catches A->B->A->B oscillation, re-read loops & test stalls",
      run: () => {
        const det = new SemanticStuckDetector();
        det.recordAction("edit_file", "query.py");
        det.recordAction("run_command", "pytest");
        det.recordAction("edit_file", "query.py");
        det.recordAction("run_command", "pytest");
        const osc = det.checkOscillationOrReadLoop();

        const det2 = new SemanticStuckDetector();
        for (let i = 0;i < 5;i++) det2.recordAction("read_file", "big.py");
        const reread = det2.checkOscillationOrReadLoop();

        const det3 = new SemanticStuckDetector();
        const failDigest = {
          framework: "pytest" as const,
          passedCount: 12,
          failedCount: 1,
          errorCount: 0,
          failingTests: ["tests/test_auth.py::test_cycle"],
          assertionSnippets: ["AssertionError: equal"],
          stackHotspots: ["django/contrib/auth/__init__.py:112"],
        };
        const r1 = det3.recordTestDigest(failDigest);
        const r2 = det3.recordTestDigest(failDigest);
        const r3 = det3.recordTestDigest(failDigest);
        return (
          osc.stuck &&
          osc.kind === "oscillation_ab_loop" &&
          reread.stuck &&
          reread.kind === "blind_re_read_loop" &&
          !r1.stuck.stuck &&
          !r2.stuck.stuck &&
          r3.stuck.stuck &&
          r3.stuck.kind === "no_progress_test_stall" &&
          r3.stuck.severity === "escalate_tournament"
        );
      },
    },
    {
      id: "AR-P4-05",
      pillar: "Boss Stress Hardening",
      name: "Core-Source-First git grep ranks production definitions ahead of tests/ & docs/ noise",
      run: () => {
        const prioRepo = path.join(tmpDataDir, "p4-grep-prio");
        fs.mkdirSync(path.join(prioRepo, "docs"), { recursive: true });
        fs.mkdirSync(path.join(prioRepo, "tests"), { recursive: true });
        fs.mkdirSync(path.join(prioRepo, "src"), { recursive: true });
        for (let i = 0;i < 20;i++) {
          fs.writeFileSync(
            path.join(prioRepo, "docs", `a_doc_${String(i).padStart(2, "0")}.md`),
            `Reference to compute_window_rank in docs ${i}\n`,
            "utf8"
          );
          fs.writeFileSync(
            path.join(prioRepo, "tests", `b_test_${String(i).padStart(2, "0")}.py`),
            `assert compute_window_rank(1) == ${i}\n`,
            "utf8"
          );
        }
        fs.writeFileSync(
          path.join(prioRepo, "src", "z_engine.py"),
          "def compute_window_rank(x):\n    return x * 2\n",
          "utf8"
        );
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@t",
        };
        execFileSync("git", ["init", "-q"], { cwd: prioRepo, env, windowsHide: true });
        execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: prioRepo, env, windowsHide: true });
        execFileSync("git", ["add", "-A"], { cwd: prioRepo, env, windowsHide: true });
        execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: prioRepo, env, windowsHide: true });

        const res = searchCodeInWorkspace(prioRepo, "compute_window_rank", { maxMatches: 10 });
        return res.matches.length > 0 && res.matches[0].file === "src/z_engine.py";
      },
    },
    {
      id: "AR-P4-06",
      pillar: "Boss Stress Hardening",
      name: "Post-Edit Hash-Anchored Context Preview returns surrounding lines immediately after edit_file",
      run: () => {
        const f = path.join(tmpDataDir, "preview_edit.py");
        fs.writeFileSync(f, "line1 = 1\nline2 = 2\nline3 = 3\nline4 = 4\nline5 = 5\n", "utf8");
        const res = editLocalFileSurgical(f, "line3 = 3", "line3 = 333", tmpDataDir);
        return (
          res.ok &&
          typeof res.editPreview === "string" &&
          res.editPreview.includes("3#") &&
          res.editPreview.includes("line3 = 333")
        );
      },
    },
  ];
}
