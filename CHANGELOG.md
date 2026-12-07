# Changelog

## v0.3.0 — OpenHands-Class SWE Intelligence, Local Offline LLM Hub & Lightweight Runtime

### Autonomous SWE & Giant-Repo IQ (OpenHands-Inspired + Beyond)
- **4-Pattern Semantic Stuck & Oscillation Detector (`lib/swe-diagnostics.ts`)**: Detects alternating `A -> B -> A -> B` loops, blind re-read loops, zero-progress test stalls, and regression spirals — injecting crisp pivot directives and auto-escalating stalled loops directly into **Cross-Family Patch Synthesis Tournament**.
- **Multi-Framework Test Failure Digest & Regression-Delta Tracker (`lib/swe-diagnostics.ts`)**: Automatically parses `pytest`, Django `runtests.py`/`unittest`, `node:test`, `vitest`/`jest`, `tsc`, and `cargo test` outputs into compact failing-test lists, assertion diffs, repo-internal `path:line` stack hotspots (filtering stdlib/venv noise), and run-over-run `FIXED` / `NEW REGRESSIONS` deltas.
- **Core-Source-First `git grep` Ranking & Post-Edit Context Preview (`lib/code-intel.ts`)**: Prioritizes production `def`/`class`/`function` definitions ahead of `tests/` and `docs/` noise on giant repos, and returns a hash-anchored 6-line `editPreview` snippet immediately after every `edit_file`.

### Local Offline LLM Hub & Strict Air-Gapped Privacy Mode
- **Zero-Config Local Engine Auto-Discovery (`lib/local-llm-hub.ts`, `/api/local-llm`)**: Automatically discovers running local OpenAI-compatible inference servers on `127.0.0.1` in parallel (`<650ms` probe, 30s cache): **Ollama (`:11434`)**, **LM Studio (`:1234`)**, **llama.cpp (`:8080`)**, **Atomic Chat Local API (`:1337`)**, and custom loopback URLs — plus RAM-aware model recommendations and safe 1-click `ollama pull`.
- **Strict Local-Only Privacy Mode**: Persisted toggle in Overview Panel (`Local-Only ON`) that hard-filters model chains to `local-*::` loopback models only, strips all outbound web tools (`web_search`, `scrape_url`, `deep_research`, `reverse_image_search`), and disables GitHub update pings with zero cloud leakage.

### Speed, Lightweight RAM & Daily Stability
- **Non-Blocking Parallel Async Doctor (`/api/intelligence`)**: Replaced synchronous shell probes with concurrent `execFileAsync` (`Promise.all`), cutting cold startup latency from ~10s to `<1.2s` without blocking the Node.js event loop.
- **mtime+size Read-File LRU Cache (`lib/local-fs.ts`)**: Eliminates repeated disk I/O across multi-slice reads on giant files with automatic invalidation on write/edit.
- **Idle LSP & Runtime Memory Hygiene (`lib/lsp-engine.ts`, `lib/runtime-hygiene.ts`)**: Tightened concurrent TypeScript `LanguageService` cap (`6 -> 2`, 6-min idle reaper), added live RSS memory telemetry, and added a 1-click **RAM Trim** control in Overview Panel.

---

## v0.2.0 — Ultra-IQ Coding Agent & Public Desktop Release

### Phase 3: Ultra-IQ Context, Subagents & Cross-Synthesis
- **Two-Tier Context Purity (`lib/context-compactor.ts`)**:
  - **Tier-1 Micro-Compaction**: Automatically prunes stale read-only exploration payloads (`read_file`, `search_code`, etc.) into 1-line provenance stubs while preserving `tool_call_id` (100% ACP KV-cache safe), edits, and active errors.
  - **Tier-2 Structured Semantic Auto-Compaction (`/compact`) + Dead-End Ledger**: Condenses long 100+ tool-call sessions into a 6-section `<context_summary>` (`goal`, `confirmed_findings`, `files_edited`, `failed_hypotheses`, `active_errors`, `next_action`) with fast non-CLI LLM synthesis and deterministic fallback.
  - **Prefix Cache Hygiene**: Reorders volatile XML blocks to the prompt tail so the static core prefix stays byte-identical across turns and steps.
- **Giant-Repo Fast-Scout, Stateful & Worktree-Parallel Subagents (`lib/subagents.ts`)**:
  - Automatic parallel Fast-Scout on large Git repositories (`>= 500` tracked files) to locate suspect `path:line` and test commands before Step 0.
  - Resumable stateful sub-agents via `message_subagent(subagent_id, message)` with strict output compression firewall.
  - Worktree-isolated parallel writer sub-agents (`workspace: "worktree"`) that edit in detached Git worktrees, auto-merge clean diffs back, and guarantee zero leaked worktrees.
- **Cross-Family Patch Synthesis Tournament (`lib/tournament-solver.ts`)**:
  - When competing model families (e.g. Gemini + Claude) each solve part of a tough problem without passing 100% alone, Bitter AI spawns a 3rd isolated synthesis worktree fed both diffs and failure tails to fuse the winning patch and verify exit code 0.
- **Live Intelligence UI & Product Polish (`v0.2.0`)**:
  - Live **Context Budget Meter** + 1-click **`/compact`** button, real-time Intelligence event pills (Fast-Scout, Critic, Compaction, Tournament), **Learned Repo Rules Inspector** (view/forget per-repo rules), **System Doctor & Turn Trace Inspector**, and GitHub Release update checker (`/api/intelligence`, `/api/doctor`).
  - Added `scripts/self-update.ps1` for safe self-hosting rebuild & install on Windows.

### Phase 2 & Real SWE-bench Verified Hardening
- **Persistent In-Process TypeScript LSP (`6–15ms`) + Generic JSON-RPC LSP (`lib/lsp-engine.ts`)** exposed as `lsp_query`.
- **Hybrid Semantic Vector + SQLite FTS5 BM25 + AST RRF Search (`lib/semantic-code-search.ts`)** exposed as `semantic_code_search`.
- **Cross-Family Adversarial Diff Critic (`lib/adversarial-critic.ts`)**, **Autonomous E2E Browser Verifier (`lib/web-preview.ts`)**, and **Hardened Docker/WSL Sandbox (`lib/sandbox-exec.ts`)**.
- **Giant-Repo SWE-bench Verified Hardening**: C-native `git grep` (`~45ms` across 6,000+ Django files), `2MB` slice-safe bounded `read_file`, `12s` fast-fail cap for `git log -S/-G/-L`/`git blame`, and 2-Stage Escalating Action Pacing Guard — achieving **58.3% Pass@1 (7/12)** on real `princeton-nlp/SWE-bench_Verified` GitHub repositories (`django/django` & `sympy/sympy`, including hardcore `1-4 hours` issues).
