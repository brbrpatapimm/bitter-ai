# Mini SWE-bench task set

The benchmark contains 100 isolated Git repositories across seven categories.

| Category | Tasks |
| --- | ---: |
| Bug fixing | 20 |
| Feature implementation | 20 |
| Refactoring | 15 |
| Test writing | 10 |
| Cross-file changes | 15 |
| Failure recovery | 10 |
| Long-context reasoning | 10 |

SWE-01–06 cover a large monorepo, concurrency, Python, cross-file API changes, SQL, and frontend state. SWE-07–20 and BUG-19–20 cover focused bug fixes. FEATURE-01–20 add small features. UT-01–10 ask the agent to write tests that pass correct code and reject several mutants. RECOVERY-01–09 cover retries, fallback, rollback, resumption, and related error handling.

REFACTOR-01–15, CROSS-01–14, and CONTEXT-01–10 reuse the functional contracts from the feature set with different structural requirements or project context. Their scores are correlated and should not be interpreted as independent product-level tasks. The context cases contain synthetic historical notes and one current requirement. The recovery cases test code written to handle failures in fixtures. Live interruption and session recovery require separate end-to-end tests.

The coding tasks begin failing. Each task protects its evaluator and reference inputs. A live run passes only when Bitter reports a successful turn, the independent test command succeeds, and protected files are unchanged. These are synthetic fixtures and do not replace review of real project tasks.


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
