# Bitter AI v0.14.6 baseline

The immutable source for this capture is tag `v0.14.6`, commit `a1c5cb34155d9f60077926175b77168227cc086a`. The [manifest](v0.14.6/manifest.json) records the Windows machine configuration, runtime versions, and exit code and elapsed time for each attempt. Each trial has its own captured output.

| Workload | Measurement |
| --- | --- |
| Code graph | Full indexing of the tagged source into a fresh SQLite store. The raw result includes indexing time and file counts. |
| Initiative | Deterministic intent fixtures, with pass counts and command elapsed time. |
| Token optimizer | Deterministic optimizer fixtures, with pass counts and command elapsed time. |
| Streaming | Existing Chromium fixture for streaming and prompt queue. Playwright JSON includes the test outcome and elapsed time. |

The streaming scenario uses a local fixture and measures the browser test. Desktop cold startup, process memory, live first-token latency, and provider token use require a separate capture. This capture uses no live model. No model version or live performance result is inferred from fixture output.

## Repeat on Windows

Keep the release worktree detached while developing verification changes elsewhere. Install dependencies and the same Chromium build before measuring. Use a new output directory for each capture.

```powershell
git worktree add --detach ../bitter-v0.14.6 v0.14.6
npm --prefix ../bitter-v0.14.6 ci
npm --prefix ../bitter-v0.14.6 exec -- playwright install chromium --only-shell
pwsh -File scripts/benchmark/record-windows.ps1 -Checkout ../bitter-v0.14.6 -OutputDirectory ../bitter-benchmark-results
```

For later comparisons, select the candidate commit in another detached checkout and pass its ref with `-Ref`. Keep the machine, Node/npm versions, browser, and fixture configuration consistent. The first streamed browser trial can include a cold Next.js cache. Compare runs with the same cache state.

The published captures replace the local checkout prefix in the Playwright paths with `<checkout>`. Timing and result fields are retained.
