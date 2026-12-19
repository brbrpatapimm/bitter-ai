# Mini SWE-bench task set

The benchmark contains 20 isolated Git repositories. SWE-01–06 cover a large monorepo, concurrency, Python, multi-file refactoring, SQL and pagination, and frontend state. SWE-07–20 cover pagination, deduplication, dates, defaults, immutable sorting, role matching, configuration parsing, retry, cache recovery, URL encoding, settings, HTML escaping, bounded concurrency, and input validation.

Each task starts from a broken repository and has a protected test file. A live run passes only if Bitter reports a successful turn, the independent test command succeeds, and the protected test file is unchanged.

Run all fixture checks without a model:

```powershell
rtk npm run eval:swebench -- --dry-run
```

For consistency, start a signed-in local Bitter instance and select the same model for each run. The following runs every task five times in separate fresh repositories and records structured per-task results after each completed trial:

```powershell
rtk npm run eval:swebench -- --live --model=<model-id> --repeat=5 --output=results.json
```

Use `--only=SWE-04,SWE-07` to select tasks and `--url=http://127.0.0.1:3000` for the target instance. The JSON contains each trial, task status, model reported by Bitter, duration, tool counts, and a bounded test-output excerpt. Keep stdout separately for the complete console output. Preserve commit hash, gateway/model version, machine settings, and model configuration alongside results when comparing releases. A repeated run can consume substantial model quota.

Dry-run demonstrates that the initial fixture fails. It does not measure Bitter's success. Model fallback must be checked in recorded results before treating trials as a comparison of the same model.
