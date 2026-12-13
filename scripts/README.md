# `scripts/` — Verification Suites, Evals & Release Automation

- `verify-core.ts` — Deterministic unit & regression test suite (`npm test`).
- `eval-arena.ts` — 90-case hardening & routing scorecard (`npm run eval:arena`).
- `eval-swebench.ts` — 6-task local Mini SWE-bench fixture runner (`npm run eval:swebench`).
- `eval-initiative.ts` — 15-case initiative & self-healing harness (`npm run eval:initiative`).
- `prepare-tauri-server.mjs` & `self-update.ps1` — Standalone Node/FreeLLMAPI bundler and silent Windows desktop self-updater.
