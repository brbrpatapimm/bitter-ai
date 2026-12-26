# Changelog

## v0.16.0-beta.26 — Round 2 Smoke50 Fix: Mid-Stream Code/Tool Fence Monologue Guard

- **Leaked Prompt Envelope Strip (User-Reported Bug):** Added `<additional_metadata>`, `<system_message>`, `<ephemeral_message>` block stripping and stray `</?user_request>` tag removal across `StreamSanitizer`, `sanitizeHistoryAssistantText`, and `stripMetaSelfTalk` (`lib/stream-guard/types.ts`, `lib/stream-guard/sanitizer.ts`) with chunk-boundary partial prefix holdback.
- **R2-BUG-1 (False Monologue Loop Abort):** Updated `detectMonologueLoop` (`lib/stream-guard/turn-detectors.ts`) to strip unclosed trailing fenced code blocks and `<tool_call>`/`<parameter>`/`<function>` XML payloads mid-stream and raised the shingle degeneration threshold from `42%` → `50%` (`prose.length >= 480`). Avoided cooling down an explicitly pinned model on transient monologue aborts in `lib/chat/model-candidate-failure.ts`.
- **Regression Tests:** Added `tests/beta26-monologue-fence-guard.test.ts` verifying mid-stream code/tool immunity and genuine runaway degeneration detection.


## v0.16.0-beta.25 — Round 1 Smoke50 Fixes: Question Classification, Test Fixture Integrity & Read-First Pivot

- **R1-BUG-1 (Task Kind Classification):** Expanded `QUESTION_LEAD_RE` (`lib/chat/turn-outcome/decision.ts`) with Indonesian/English comparison starters (`mending`, `apakah`, `lebih baik`, `manakah`, `which`, `should`, `compare`, etc.) and stripped technical noun `JSON Patch` before testing `EDIT_REQUEST_RE`, preventing opinion questions from being misclassified as `edit` tasks.
- **R1-BUG-2 (Test Integrity Fixture False Positives):** Stripped quoted string literals before checking `SKIP_MARKER_RE` and `EMPTY_CATCH_SWALLOW_RE` in `inspectSingleTestDiff` (`lib/chat/turn-outcome/verifier.ts`), eliminating false `skip_added`/`assertion_weakened` warnings on tests that inspect diff fixture strings while preserving strict detection on real test code.
- **R1-BUG-3 (`READ BEFORE OVERWRITE` Contradiction):** Separated `READ BEFORE OVERWRITE` from `SURGICAL EDIT REQUIRED` in `lib/chat/tools/write-file-tool.ts` so `requiredNextTool` consistently directs `read_file` first instead of contradicting the error with `edit_file`.
- **Regression Tests:** Added `tests/beta25-r1-fixes.test.ts`.


## v0.16.0-beta.24 — Already-Satisfied Test-Fix Verification

- **Edit Verifier Polish:** Expanded `ALREADY_SATISFIED_RE` and exported `isEditAlreadySatisfied` (`lib/chat/turn-outcome/persist-helper.ts`) to recognize green conditional test-fix turns (e.g. `"no failing tests or fixes were needed"`, `"no fixes needed"`, or fresh passing `npm test` `exitCode === 0` for `"fix any"` prompts) as `already_satisfied` (`success`) instead of false `no_changes` (`error`). Preserved strict failure when edits fail, tests fail, or verification is stale.
- **Regression Tests:** Added `tests/beta24-already-satisfied.test.ts` covering positive and negative cases.


## v0.16.0-beta.23 — Human-Like Communication Style & Real-Session Audit Fixes (BUG-A..F)

- **Human-Like Communication Style:** Added `adaptive_stance` trait (`lib/types.ts`, `lib/personalization.ts`) — decisive on clear facts (bugs/errors/security risks), neutral and balanced on opinions/trade-offs. Refined `direct` for natural 1-sentence leads and updated `no_tables` to allow Markdown tables only for numeric/data comparisons with `>= 3` rows.
- **BUG-A (Edit Verifier):** Recognized explicit shell file mutations (`Set-Content`, `Out-File`, `[IO.File]::WriteAllText`, `Copy-Item`, `Move-Item`, `Remove-Item`, `fs.writeFile`, `sed -i`) in `lib/chat/turn-outcome/persist-helper.ts` and `decision.ts` as `completed_unverified` instead of falsely marking successful shell-based fixes as `no_changes` (`error`).
- **BUG-B (`outside_workspace` Error Clarity):** Improved blocked checkpoint edit error message in `lib/chat/tools/edit-file-tool.ts` to instruct adding/switching the workspace folder rather than implying an unexpected failure (workspace safety boundary preserved).
- **BUG-C (Duplicate `/goal` Message):** Skipped `recordLocalSessionMessage` on `isRegenerateRetry` turns in `lib/chat/turn-conversation.ts` to prevent duplicate consecutive user messages.
- **BUG-D (Sidebar Spinner Cleanup):** Cleared `streamsByConv` immediately on SSE `error` in `components/app/shell/chat-stream-results.ts` (including mapped `resolvedConvId`).
- **BUG-E (Multi-Keyword `load_mcp_tools`):** Upgraded `resolveLazyMcpToolSchemas` (`lib/token-optimizer.ts`) from strict `.every()` AND matching to tokenized OR-ranking sorted by keyword hits and tool-name matches.
- **BUG-F (Offline MCP Log Spam):** Suppressed consecutive identical offline failure logs across all servers in `lib/mcp/runner.ts` while still logging first failures, error changes, and reconnects.


## v0.16.0-beta.22 — Strict Per-Folder Memory Isolation & `/goal` Terminal Status Guard

- **Cross-Folder Memory Isolation Fix (HIGH):** Added canonical `resolveMemoryWorkspaceKey` (`lib/memory/workspace-identity.ts`) using `fs.realpathSync.native` + normalized paths so local desktop/MCP turns isolate workspace memory, episodic recall, auto-learned habits, `save_memory`, and `manage_habits` strictly by `localCwd` rather than collapsing distinct folders into the shared fallback `workspaceId`. Cloud-only turns continue scoping by `workspaceId`.
- **`/goal stop` / `/goal cancel` Terminal Guard (LOW):** Preserved already-`completed` goal state in `cancelGoal` (`lib/chat/goal-store.ts`) and returned accurate `"Goal is already **completed**."` / `"Goal is already **cancelled**."` responses in `handleGoalControlCommand` (`lib/chat/goal-loop.ts`) instead of `"Goal paused."`.
- **Regression Tests:** Added `tests/beta22-memory-isolation-and-goal-stop.test.ts` verifying per-folder isolation under a shared default `workspaceId`, `handleSaveMemory` scoping, and terminal goal state preservation.


## v0.16.0-beta.21 — MCP Model Alias Fix & Final UTF-8 BOM Read Sweep

- **MCP `bitter_send_prompt` Model Alias Fix:** Honored `model` and `modelPreset` aliases alongside canonical `model_preset` (falling through empty/whitespace values), preventing silent fallback to the default preset when callers pass `model: "custom-*"`.
- **Final UTF-8 BOM Read Sweep:** Eliminated the remaining 5 BOM-unsafe `JSON.parse(fs.readFileSync(...))` reads across `lib/file-batch/safe-refactor.ts`, `lib/learning/heldout-eval.ts`, `lib/lsp-diagnostics/runner.ts`, `lib/visual-doc/pdf-to-pptx.ts`, and `lib/project-intel.ts`, including BOM stripping before JSON syntax diagnostic position calculation.
- **Regression Tests:** Added `model_preset`/`modelPreset`/`model` forwarding coverage in `tests/mcp-send-prompt-safety.test.ts` and BOM-read runtime tests in `tests/qa-round5-batch.test.ts`.


## v0.16.0-beta.20 — Hermes Round 2: 30/30 Recall Precision & Skill Health Auto-Archive

- **Precision Recall (30/30 Benchmark):** Expanded FTS5 noise stopwords (including 2-letter prepositions like `in` that previously prefix-matched `internal`/`installer`, plus generic words `file`/`add`) and added optional `minScore` support in `recallRelevantMemories`, improving `npm run eval:hermes-memory` from **28/30 → 30/30** (`recalled=21/21`, `used=21/21`, `ftsMiss=0/21`, `falsePos=0/15`, `supersededLeak=0`, `scopeLeak=0`, `capViolations=0`).
- **Skill Health Maintenance & Auto-Archive:** Added `lib/skills/maintenance.ts` (`getSkillHealthMaintenanceReport`, `archiveUnusefulSkills`, `listArchivedSkills`, `restoreArchivedSkill`) to safely archive failing (`autoDisabled` / low success rate) or stale unused `learned-*` skills into `.archived/<slug>` with restore metadata (never touching built-ins or user skills). Exposed `GET ?health=1`, `GET ?archived=1`, `POST archive_unused`, and `POST restore_archived` via `/api/customizations/skills`.


## v0.16.0-beta.19 — Hermes Round 1: 30-Scenario Memory Benchmark, Small-Model Lesson Extractor & Approval Gate

- **30-Scenario Cross-Session Memory Benchmark:** Added `scripts/eval-hermes-memory.ts` (`npm run eval:hermes-memory`) measuring recalled, used-in-prompt, FTS miss rate, false positives, superseded leaks, scope leaks, and top-5 cap violations. Baseline: `28/30` (recalled `21/21`, FTS misses `0/21` → embeddings not needed yet, `2/15` distractor false positives targeted in Round 2).
- **Small-Model Structured Lesson Extractor:** Added `lib/learning/structured-lesson-extractor.ts` and `lib/learning/small-model-runner.ts` with fixed Zod JSON schema (`situation`, `action`, `evidence`, `scope: "global"|"repo"`, `kind: "user_correction"|"verified_fix"`), secret/hypothesis/unverified filtering, duplicate merging, and contradicting rule superseding.
- **User Approval Gate:** Staged extracted lessons as `pending_approval` (never silently modifying active memory) and exposed `pending_lessons_list`, `pending_lesson_approve`, and `pending_lesson_reject` via `/api/memory`. Wired post-turn background execution in `lib/chat/turn-learning.ts`.


## v0.16.0-beta.18 — QA Round 4: Full Workforce Route Guard Coverage & Complete BOM Sweep

- **100% Workforce Route Guards:** Added `rejectSensitiveWorkspaceRoot` (`HTTP 403`) to the remaining 6 `/api/workforce/*` routes (`action-review`, `interactive-board`, `skills`, `teach`, `timeline`, `usage`), completing sensitive host directory protection across all 13 workforce endpoints.
- **Complete UTF-8 BOM Sweep:** Stripped leading `\uFEFF` before `JSON.parse` across all remaining 19 reads in `lib/migration/scope-migration.ts`, `lib/migration/startup-preflight.ts`, `lib/providers/cli-env.ts`, `lib/providers/codex-desktop.ts`, `lib/providers/local-import.ts`, `lib/testing/impact-verification.ts`, `lib/testing/journey-evidence.ts`, `lib/workforce/native-resident-lifecycle.ts`, and `lib/workflow/stages/verification.ts`.
- **Regression & XML Stress Tests:** Added `tests/qa-round4-batch.test.ts` verifying 13/13 workforce guard coverage, 0 unguarded BOM JSON reads across those 9 modules, and parallel XML `<content>` tag handling.


## v0.16.0-beta.17 — QA Round 3: Checkpoints/Workforce Security Guards, BOM Migration & Matcher Modularity

- **Sensitive Config Directory Guards:** Added shared `rejectSensitiveWorkspaceRoot` helper (`lib/workforce/workspace-guard.ts`) and enforced `HTTP 403` on sensitive host config directories across `/api/checkpoints`, `/api/checkpoints/review-undo`, `/api/workforce/profiles`, `/api/workforce/board`, `/api/workforce/routines`, `/api/workforce/handoffs`, `/api/workforce/worker`, `/api/workforce/messages`, and `/api/workforce/inbox`.
- **BOM Safety & Atomic Writes:** Migrated `lib/local-sessions.ts`, `lib/mcp-store.ts`, `lib/search-keys.ts`, `lib/mcp-server/send-prompt.ts`, and `lib/llm/gateway.ts` to `readJsonFileSync`, stripped UTF-8 BOM in `lib/memory/workspace-identity.ts`, and switched `lib/mcp-store.ts` and `lib/local-sessions.ts` writes to `writeFileAtomicSync`.
- **Modularity:** Extracted rule sets/constants from `lib/skills/matcher.ts` (372 LOC → <290 LOC) into `lib/skills/matcher-rules.ts`.


## v0.16.0-beta.16 — QA Round 2: API Validation, Local Path Guards, MCP Version & Shared BOM Helper

- **Automations & Prompt Queue Validation:** Rejected invalid `intervalMinutes` (must be finite `5..10080`) with `HTTP 400` and returned `400`/`404` on empty/missing automation IDs in `/api/automations` (with atomic writes in `automations-store.ts`); rejected malformed UUIDs with `HTTP 400` in `/api/prompt-queue`.
- **Local Workspace Path Guards:** Prevented `/api/local/search` and `/api/local/files` from silently falling back to `Downloads` when an explicit `cwd` does not exist (`HTTP 404`), and enforced `isSensitiveHostConfigDir` (`HTTP 403`) across `/api/local/search`, `/api/local/files`, and `/api/local/workspace-health`.
- **Workforce Board & MCP Server:** Sanitized `cursor`/`limit`/`revision`/`attempt` bounds in `/api/workforce/board`, and replaced hardcoded `"0.1.0"` with `BITTER_APP_VERSION` in `/api/mcp`.
- **Shared UTF-8 BOM Helper & English Sweep:** Added `lib/local-fs/json-file.ts` (`stripUtf8Bom`, `readJsonFileSync`) and adopted it across 9 core config/state stores (`automations-store`, `local-cli-auth`, `agent-context`, `providers/store`, `skills/lifecycle`, `skills/types`, `skills/scanner`, `screen-monitor/settings`, `habits-engine`); translated remaining Indonesian WhatsApp errors in `lib/browser/whatsapp-send.ts`.


## v0.16.0-beta.15 — Empty `write_file` Guard, Skill Precision Gate, BOM Safety & English Runtime Sweep

- **Empty `write_file` Fix (`#163`):** Stopped `lib/stream-guard/tool-normalizer.ts` from fabricating `content: ""` when content is missing/dropped (also accepts `contents`, `fileContent`, `body` aliases), and rejected 0-byte writes on non-marker files inside `lib/chat/tools/write-file-tool.ts`.
- **Single-Word Skill Trigger Gate (`#163`):** Tightened uncurated single-word non-builtin slugs (e.g. `type` / `taste-style-type`) in `lib/skills/matcher.ts` so common coding terms do not hijack unrelated prompts.
- **English Runtime & API Sweep (`#163`):** Translated remaining Indonesian runtime/API strings across `lib/automation/fast-path.ts`, `lib/stream-guard/turn-detectors.ts`, `lib/prompt-queue-store.ts`, `lib/skills/builtins.ts`, and `app/api/conversations/[id]/actions/route.ts`.
- **BOM Safety & Diagnostics (`#163`):** Stripped leading UTF-8 BOM in `session-recovery.ts`, `background-jobs/store-and-git.ts`, and `cloud-providers/store.ts`; returned `HTTP 400` on invalid UUIDs in `/api/goals`; replaced `(cloud workspace)` with `(no workspace selected)` in local `/api/doctor`.


## v0.16.0-beta.14 — Full English UI Sweep, Spec-Aware Critic, Candidate Skill Manager & `/goal` Hardening

- **English UI & Server Sweep (`#159`):** Translated remaining hardcoded Indonesian UI/error/toast strings across Undo Dialog, Undo Preview Panel, Conversation Undo, Manual Compaction, Chat Composer, Main Pane, and Desktop Control confirmation prompts (keeping safety input-intent regexes intact).
- **`/goal` Hardening & Visibility (`#159`):** Fixed `totalToolCalls` under-counting via `turnProgress.toolCallsExecutedInRound`, stripped leading UTF-8 BOM in `goal-store.ts`, added a live round-limit dropdown (`6`, `12`, `24`, `Unlimited (∞)`) in `GoalStatusBanner`, and added sidebar `/goal` status dots hydrated via `GET /api/goals`.
- **Spec-Aware Adversarial Critic (`#160`):** Expanded `userRequest` context to 1,200 chars, required verbatim `evidence` snippets, and filtered out speculative nitpicks, ungrounded `unknown` files, and false-positive absolute-path demands when filenames were requested.
- **Candidate Skill Review UI (`#160`):** Added path-traversal-safe `.candidates/` helpers (`lib/skills/candidates.ts`), `GET ?candidates=1` + `POST delete_candidate` + directory promotion in `/api/customizations/skills`, and the English `CandidateSkillsSection` in Extensions → Skills with Preview, Promote, and Delete.
- **Modularity & Playwright E2E (`#161`):** Split `lib/chat/goal-mode.ts` (624 LOC) into warning-free `goal-types.ts`, `goal-parser.ts`, and `goal-evaluator.ts` behind a clean barrel, and added `tests/e2e/goal-banner.spec.ts` covering sidebar goal dot, banner rendering, limit updates, Cancel, and Dismiss.


## v0.16.0-beta.13 — Persistent Multi-Round Autonomous `/goal` Engine

- Upgraded **`/goal`** into a persistent, multi-round autonomous execution loop with configurable flags (`--max-rounds=N`, `--unlimited`, `--steps=N`, `--timeout=Nm`, `--no-auto-continue`) and lifecycle commands (`status`, `pause`, `resume`, `cancel`) (#157).
- Added atomic per-conversation goal state persistence (`<dataDir>/goals/<id>.goal.json`), in-process active-run tracking, and safe restart reconciliation (`reconcileGoalAfterRestart`) so interrupted runs transition cleanly to `paused` (#157).
- Added server-side continuation audit loops inside `turn-orchestrator.ts` that enforce `<!-- GOAL_COMPLETE -->` + verification gates, anti-stall detection, repeated loop-breaker escalation, Stop compliance, and sentinel stripping before display (#157).
- Added authenticated `GET`/`POST /api/goals` recovery and control routes, live SSE `goal_state` events, and the docked English `GoalStatusBanner` above the chat composer (#157).
- Re-synced persisted goal state in `finish-chat-stream.ts` immediately after Stop/abort/error interrupts so the banner flips from `Running` to `Paused` live, and omitted conflicting `round="1"` contracts on `/goal resume` (#158).


## v0.16.0-beta.12 — ACP XML Bridge Hardening, Language-Agnostic Learning, English UI & `/goal` Mode

- Fixed parallel ACP XML `write_file`/`read_file`/`edit_file` parameter drops and empty-content writes (`0`-byte guard), plus stripped lone unmatched trailing `</content>` wrapper leaks while keeping valid XML/HTML intact (#155).
- Tightened external skill matching (language-agnostic precision gate requiring `>= 2` distinct matches unless curated/explicitly invoked) to eliminate `prototype` and `migrate-to-shoehorn` false triggers (#155).
- Switched auto-distilled `.candidates/` skill slugs from natural-language stopwords to language-agnostic tool-target & code-token derivation with deduplicated `pitfalls` (#155).
- Added explicit `requiredNextTool: "edit_file"` pivot directives on overwrite-guard rejections and trimmed core system prompt guidance (`<=3 files/step & check applied:true`, `2,715 chars`) (#155).
- Converted remaining Indonesian UI/UX strings to English across Automations starter routines, Plan Approval Card, UI Reference Preview (`Revise`, `Select`, `Use This`), Visual Flow Canvas, and file-write errors (#155).
- Added the autonomous **`/goal`** slash command (`lib/chat/goal-mode.ts`, 24-step / 20-minute safe cap, `<goal_execution_contract>`, completion sentinel, Stop compliance, composer autocomplete with `Target` icon & `Auto` badge) (#155).


## v0.16.0-beta.11 — Master Harness Improvement Roadmap (Sprints 1–4)

- **Foundation (`#150`):** Isolated repo rule scopes to canonical `.git`/manifest roots, refactored system prompt into a 3-zone KV-cache-safe layout with prefix-cache metrics, added mode-aware `ToolLoopBreaker` (`audit_readonly` / `research`), wired offline deterministic eval gates (`--report-json`, `eval-compare.ts`, baseline) into CI, and fixed silent `beforeExit` in `lib/warm-shell.ts`.
- **Harness Stabilization (`#151`):** Added redacted swallowed-error telemetry (`lib/metrics/swallowed-errors.ts`) surfaced via `/api/doctor` and wired across 12 background handlers, split `control_app` into Zod-validated `control_browser`/`control_window`/`control_input`/`control_media` with native JSON capability routing, added top-8 lexical skill matching and 16KB tool-result budgeter with spill logs, and routed auto-distilled skills to `.candidates/` with verification gating and health pruning.
- **Quality & Security (`#152`):** Added `>= 0.8` confidence gating for auto-research, extended 2× failure auto-escalation to `solve_with_tournament` inside `run_verification`, returned 10-line mismatch snippets on `edit_file` failures, added static PowerShell 5.1 syntax warnings (`&&`/`||`), upgraded `fast_scout` to structured JSON with adaptive `3 → 8` step budgets and up to 4 parallel read-only API sub-agents, and added `T1`–`T4` tool risk tiers with turn taint tracking and audit metadata.
- **Polish & Scale (`#153`):** Removed duplicate sidebar `Search Ctrl K`, capped Inbox/Agent Hub badges at `99+`, added chat header truncation with tooltip, added `ruff server` Python LSP fallback and forwarded `mismatchContext` to the live model, split `lib/workforce/action-reviewer.ts` into `<350` LOC modules, moved root logo to `docs/assets/bitter-logo.png`, removed scratch reference image, added `docs/CONTRIBUTING_HARNESS.md`, and enforced bare-catch / `@ts-ignore` / core layer boundary guards in `scripts/verify-core.ts`.


## v0.16.0-beta.10 — Cross-Session Search Stability, Error Labels & Explicit Failover

- Fixed `TypeError: syns is not iterable` in `searchCrossSessionEvidence` caused by `Object.prototype` property lookups (such as `constructor`) on plain-object concept and source-policy maps (#148).
- Separated internal non-network JS runtime errors (`TypeError`, `ReferenceError`, `SyntaxError`, `RangeError`) from `Gateway error:` messages and added redacted server-side stack logging (#148).
- Restricted explicit parent model selection to the requested provider by default, only appending cross-provider backups or running Wave 2 recovery when `allowCrossProviderFallback` is enabled (#148).
- Extended cooldown for `404` / `model_not_found` / stale upstream models from 90 seconds to 30 minutes (#148).


## v0.16.0-beta.9 — Sub-Agent Routing Controls, Provider Slots & MCP Safety

- Enforced session-inherited sub-agent routing (`inherit_parent`) with cross-provider fallback off by default, strict pinned-model isolation, allowlisted failover, and 90s CLI reasoning step timeout (#146).
- Added global runtime `provider-slots.ts` serialization across concurrent sub-agent groups and API-to-CLI fallbacks, plus strict rejection of models missing from non-empty live catalogs (#146).
- Forwarded per-task `preset`, `roleModels`, and routing mode to pre-flight auto-subagents and propagated latest `liveModels` into `resumeSubagentSession` (#146).
- Wired R06 sub-agent routing controls into **Settings → Agent** (`inherit_parent` / `auto` / `custom`, cross-provider fallback toggle, per-role pickers, unavailable-model warning, and Reset) (#146).
- Prevented MCP `conversationId` deduplication collisions, forwarded abort signals cleanly in `bitter_send_prompt`, rejected incomplete chat streams before `done`, and surfaced structured reviewer telemetry (#145, #146).
- Resolved Review-141 control-independence and rollout consistency issues (#144).


## v0.16.0-beta.8 — Local MCP Loopback Fix & Live Activity Stream

- Fixed local MCP server `403 Forbidden` caused by Next.js 15 populating loopback `x-forwarded-for` headers while still blocking non-loopback proxy hops and spoofed hosts (#142).
- Added real-time SSE activity feed (`/api/mcp/events`) and a **Live Activity** viewer in the Bitter AI MCP Server card with secret-redacted call summaries (#142).
- Replaced hardcoded `toolCount: 8` with real `BITTER_MCP_TOOLS.length` (`20`) and exposed `toolNames` (#142).


## v0.16.0-beta.7 — Verification Gate Hardening & Self-Learning Safety

- Required explicit, independent negative-control checks (`.bitter/verification.json` or `scripts["test:negative-control"]`) instead of inferring controls from test names (#139).
- Separated `lint`, `typecheck`, and `build` evidence from `unit`, rejected unknown assertion counts, and enforced real oracle-isolated `node --test` sandboxes for skill holdout evaluation (#136, #137).
- Fixed consecutive rollback selection so quarantined versions are never re-selected, persisted `auto_demoted` only after successful quarantine/rollback with retryable status and `eventKey` idempotency, and backfilled legacy heldout rows as ineligible (#140).
- Added automatic bound-job outcome telemetry (`finalizeBoundSkillJob`), journey evidence tiers separating `synthetic`/`component`/`partial` from `connected` completion rates, connected backend Q02 proof, and faster Windows process-tree stop handling (#138, #140).


## v0.16.0-beta.6 — Universal GitHub Skills & Multi-Round Question Dock

- Added a universal skill runtime bridge mapping Claude Code, Codex, and Antigravity tool names (`Skill`, `AskUserQuestion`, `Bash`, `TodoWrite`, etc.) and auto-resolving wrapper skill delegations (#44).
- Unlocked multi-round interactive interviews (`QuestionDock`) with one-question-at-a-time guidance when context is not yet established (#44).
- Added flexible `ask_user` payload normalization and multi-question fallback parsing for `Q1..Qn` and bulleted decision rounds, respected `disable-model-invocation`, and prevented false `systematic-debugging` triggers (#44).


## v0.16.0-beta.5 — Joined Workspace Shell & Clean Sidebar Tree

- Joined titlebar and sidebar into one seamless shell and fused chat and overview panels across a 1px divider (#42).
- Fixed sidebar workspace action buttons shifting horizontally when expanding or collapsing sessions (#42).
- Removed redundant chevron and chat bubble icons from sidebar workspace items for cleaner alignment (#42).


## v0.16.0-beta.4 — Midnight Glass Theme & Rounded 3-Panel Workspace

- Adopted the soft Midnight Glass palette (`#090a0a` outer shell, `#131415` left sidebar, `#0f1010` chat workspace, `#151718` composer, `#1a1c1d` user bubbles) with matching soft light mode and whisper-fine borders (#40).
- Wrapped the left sidebar and center chat workspace in smooth `16px` rounded floating cards with subtle top-rim lighting (#40).
- Styled the right Overview panel with Apple-style frosted glass (`blur(26px) saturate(175%)`, specular sheen, and subtle ambient frost glow) (#40).


## v0.16.0-beta.3 — Quiet Floating Sheet, Spacious Files & Interactive Terminal

- Rebuilt the Open Editor right panel as a floating rounded sheet (`03 · Quiet Floating Sheet`) with a seamless `Overview` header, compact collapsible `Activity`, soft count pills, and no duplicate action buttons (#38).
- Made `Files` spacious by auto-widening the panel for editor views and switching narrow widths to full-width Explorer / Editor navigation (#38).
- Enabled direct interactive typing inside `Terminal` (`xterm.js` blinking cursor, live prompt, command history, editing keys, `Ctrl+C`, `Ctrl+L`, `clear`) without a separate bottom form input (#38).


## v0.16.0-beta.2 — Unified Open Editor, Live Session Docs & Smooth UX

- Redesigned the Open Editor panel into a clean vertical Obsidian Hairline layout with a single `Overview` header, Spring Snap open/close animation, and auto-open on first prompt.
- Added live per-session `task.md`, `plan.md`, and `session.md` docs with automatic updates, green task progress, conditional Project/Global `.md` docs, and merged Scratchpad under `Docs`.
- Fixed GitHub skill installation to discover nested `SKILL.md` files via recursive Git trees, resolve `owner/repo/skill` shorthands (such as `mattpocock/skills/grill-me`), and skip repo-index `README.md` stubs (#34).
- Updated the `/` slash popover to a clean 2-line layout with block truncation, hidden repetitive default badges, and filtered auto-learned skills out of the slash menu (#36).
- Added a global 60/120/144Hz smooth scroll enhancer across scrollable panels while respecting Monaco, xterm, `SmoothScrollArea`, and `prefers-reduced-motion` (#36).


## v0.16.0-beta.1 — Reliability, Safety & Beta Release

- Hardened Undo checkpoints (v2) to protect manual edits, handle conflicts, recover after crashes, and verify write ownership.
- Isolated tournament worktree baselines, enforced eligibility before scoring, and blocked empty/skipped test runs from passing verification.
- Unified 7 evidence-based turn statuses across chat, queue, Agent Hub, CLI, SDK, history, and the Activity panel.
- Added strict eval manifests/resume/budget guards, locked real-repo runner, and paired feature ablation CLI.
- Preserved all active context restrictions with full workspace-relative path matching and per-model request budgets.
- Isolated project-scoped auto-corrections, enforced consistent memory TTL, migrated unambiguous legacy notes with backups, separated active counts from pagination, exported all pages, and validated workspace wipes transactionally.
- Optimized chat rendering, lazy panels, code-graph indexing, and SQLite cleanup; added T01–T16 failure-matrix tests.
- Added MIT `LICENSE`, contributor/security/troubleshooting docs, and split CI into `verify`, `build`, and `rust-check`.
- **Known beta limits:** Windows installer is unsigned (SmartScreen warning), files >512 KiB are safely blocked from Undo (`file_too_large`), and live model benchmarks, clean-VM NSIS tests, DPI screenshots, and 8-hour soak tests are not yet complete.


## v0.15.1 — Modular Architecture & Zero-Warning Codebase

- Decomposed all remaining monolithic modules (>500 logical LOC) across `app/`, `components/`, `lib/`, and `packages/cli/src/` into cohesive, focused submodules.
- Preserved existing public APIs and imports through thin compatibility facades with zero circular dependencies across 805 source files.
- Registered all modularized domain boundaries in `eslint.config.mjs` and resolved all remaining lint warnings (0 errors, 0 warnings).
- Updated source-inspection regression tests to track modularized submodule paths while keeping every assertion intact.
- Renamed legacy `codex/*` branches to clean, descriptive branch names and merged PR #10 into `main` with full CI passing (lint, typegen, TypeScript, Vitest, CLI build, core suite, and Playwright Chromium E2E).


## v0.15.0 — Architecture, Reliability & Hardening

- Measure net inserted and deleted lines in applied chat file edits and distinguish completed verification from skipped or unavailable verification.
- Stop requested sandbox executions when the backend is unavailable, keep WSL as an explicit host-access backend, and share tool permission checks between dispatch paths.
- Narrow handler context dependencies, organize tool schemas by domain, and modularize the Tauri desktop runtime.
- Require successful verification for workflow auto-merge and repeat automatic verification when a new edit follows a failed check.
- Package only public desktop configuration, keeping local API and service-role keys out of installers.
- Expand the repeatable Mini SWE-bench dataset to 100 synthetic scenarios with per-trial results and explicit limits on cross-scenario independence.


## v0.14.6 — Architecture refactoring and verification

- Modularized ChatPane, WorkspaceShell, chat orchestration, and verification tooling.
- Added lint, TypeScript, Vitest, core regression, and Chromium streaming checks to GitHub Actions.
- Scoped Undo checkpoints to the selected turn and clarified incomplete SDK and CLI chat streams.


## v0.4.2 — Cloudflare Security Audit Hardening Release

- **Eliminated PowerShell Unicode-Quote Command Injection (`app/api/auth/desktop/route.ts`, `app/api/local/folder/route.ts`, `src-tauri/src/main.rs`)**: Replaced all PowerShell `-Command` string interpolation with out-of-band environment variables (`BITTER_AUTH_URL`, `BITTER_PICKER_DIR`, `BITTER_EXT_URL`), enforced strict canonical `URL` & local-directory checks, rejected Windows UNC network paths (`\\host\share`), and added `--` argument terminators on macOS/Linux.
- **Global Same-Origin CSRF & Loopback Guards (`lib/request-security.ts`, `lib/auth.ts`, `app/api/mcp/route.ts`)**: Enforced `Origin`, `Sec-Fetch-Site`, and `Content-Type: application/json` validation on all cookie-authenticated mutating API routes; locked `/api/mcp` behind `isLocalDesktopRuntime()`, exact loopback `Host` equality (blocking `localhost.attacker.com`), `X-Forwarded-For` rejection, and trusted loopback origin for `bitter_send_prompt`.
- **Host-Boundary & Secret Protection Across Local/Admin APIs (`app/api/customizations/mcp`, `app/api/gateway`, `app/api/providers`, `app/api/team-bundle`, `app/api/customizations/skills`, `app/api/local/files`, `app/api/local-llm`, `app/api/proposals/apply`, `app/api/terminal/run`, `app/api/automations`, `app/api/background-jobs`, `app/api/intelligence`, `app/api/memory`, `app/api/monitor`, `app/api/checkpoints`, `app/api/search-keys`, `app/api/cli-tokens`, `app/auth/*`)**: Enforced `isLocalDesktopRuntime()` gates on all host-disk/local-runtime routes, cleared preserved MCP/provider secrets when destination URL or command changes, restricted `install_github` strictly to GitHub HTTPS/shorthand, blocked dangerous env vars (`NODE_OPTIONS`, `LD_PRELOAD`, `PATH`, etc.), defaulted imported team-bundle MCP servers to `enabled: false`, enforced workspace confinement on local writes/proposals, verified message ownership in `/api/terminal/run`, and wrote local MCP tokens with `0o600` permissions.
- **Agent Privacy Air-Gap, Tool Allowlist & UI Exfiltration Defenses (`app/api/chat/route.ts`, `components/app/chat-pane.tsx`, `components/app/explore-pane.tsx`)**: Enforced `canUseLocalFs` over client-supplied `localContext.enabled`, extended `localOnlyPrivacyMode` to disable auto-deep-research, Wave-2 cloud failover, URL redirect resolution, and `generate_image`; enforced per-step active `allowedAgentToolNames` across parallel and main tool dispatch; removed LLM-controlled `args.confirmed` shortcut on `control_app`; sanitized `git_action(commit)` messages; blocked zero-click external Markdown `<img>` fetching; showed full unwrapped commands in `CommandCard`; and excluded untrusted workspace `.mcp.json` servers from 1-click "Import all".
- **Dependency CVE Remediation**: Updated vulnerable `dompurify` dependency via `npm audit fix` and added deterministic security regression tests in `scripts/verify-core.ts`.

---

## v0.4.1 — Zenitsu Ronin Kasa Compact Splash (#1) & 37° Katana Blade-Split Finale

- **Zenitsu *Hekireki Issen* Ronin Kasa Compact Splash (`src-tauri/dist-splash/index.html`, `src-tauri/tauri.conf.json`, `src-tauri/src/main.rs`, `components/app/bitter-loading-screen.tsx`, `components/app/workspace-shell.tsx`)**: Replaced the obsidian flame emblem with Bitter AI's bespoke Ufotable-inspired Dark Seinen Pure Obsidian Silver **Ronin Kasa** in the compact **`364×168px`** horizontal splash (`396×200` transparent frameless Tauri window with full blade-split room), composited seamlessly onto `#0F0F11` with layered **Whispering Silver Ki Aura**, living eye & *koiguchi* star-glints, and **`#3 Razor Comet Filament + %`**.
- **Synchronized 37° Katana Slash & Blade-Split Workspace Handoff**: Holds the coiled *Hekireki Issen* stance while the real workspace mounts silently inside hidden `main` (`>= 2180ms`), then triggers the **820ms Sakuga Finale** (`~3.0s` total) — coil anticipation → 50ms Ufotable 1-Frame Impact Flash → explosive lunge into the matched *Zanshin* 37° keyframe with afterimages → luminous **37° Goresan Pedang** + sparks → precision **37° Blade-Split** parting the splash card straight into the live workspace.

---

## v0.4.0 — True Single-Splash 2-Window Architecture & Razor Comet Progress Bar

- **True Native 2-Window Single-Splash (`src-tauri/tauri.conf.json`, `src-tauri/src/main.rs`, `src-tauri/capabilities/default.json`, `components/app/workspace-shell.tsx`)**: Eliminated double loading screens permanently by keeping `splash` (`376×184` transparent floating window) visible as the sole loading screen while loading `/app` completely inside a hidden `main` (`visible: false`) window in the background. Once `WorkspaceShell` finishes mounting real data & live models AND the 3-second splash completes, `splash` fades out and closes once while `main` reveals straight into the live workspace — zero second loading screen, zero opaque dark corner box, zero skeleton flash.
- **#3 Razor Comet Filament + % Progress Bar (`src-tauri/dist-splash/index.html`, `components/app/bitter-loading-screen.tsx`, `app/globals.css`)**: Upgraded both desktop splash and web loading cards to the ultra-minimalist `3px` brushed-platinum progress filament with a softly pulsing glowing comet tip and quiet monospaced `tabular-nums` percentage readout (`6% → 100%`).

---

## v0.3.9 — Compact Horizontal Floating Splash (356×164, Zero Fullscreen Black Loading Wall)

- **Compact Minimalist Horizontal Loading Card (`src-tauri/dist-splash/index.html`, `src-tauri/tauri.conf.json`, `components/app/bitter-loading-screen.tsx`)**: Redesigned both the native Tauri startup window (`376×184` frameless floating capsule housing a `356×164` obsidian card) and web loading card into a sleek horizontal layout: 4×-detail **Katana Obsidian Claw (`72px`)** on the left, clean **`Bitter AI`** + live status + **`SteveBloX/wise-moose-53`** pill progress bar on the right.
- **No Premature Fullscreen Maximize (`src-tauri/src/main.rs`, `app/app/loading.tsx`, `components/app/workspace-shell.tsx`)**: Desktop now stays in the small floating horizontal splash for the full 3-second boot while pre-warming `/api/models`, and only expands via `windowSetMode("workspace")` once the real workspace is painted and ready (`?desktopReady=1`) — completely eliminating the giant fullscreen black loading screen and double splash.

---

## v0.3.8 — Unified Obsidian Claw Loading Screen Fix (SSR Emblem, Windows Reduced-Motion & Tauri Splash)

- **Zero Blank Flame on SSR Load (`components/app/bitter-loading-screen.tsx`)**: Pre-rendered the complete Frame-0 **Katana Obsidian Claw** SVG directly in SSR JSX so the emblem is immediately visible from millisecond 0 during `app/app/loading.tsx` streaming and smoothly continues animating at 60fps once React hydrates.
- **Immune to Windows `prefers-reduced-motion` Progress Freeze (`app/globals.css`, `components/app/bitter-loading-screen.tsx`)**: Exempted `.bitter-wise-moose-bar` and `.bitter-loading-motion` from the global `prefers-reduced-motion: reduce` `0.01ms` kill rule so the `SteveBloX/wise-moose-53` progress pill always animates smoothly even when Windows "Animation effects" is turned off.
- **Unified Desktop Tauri Splash (`src-tauri/dist-splash/index.html`, `src-tauri/tauri.conf.json`, `src-tauri/src/main.rs`, `app/app/loading.tsx`, `components/app/workspace-shell.tsx`)**: Replaced the legacy `Runtime / Gateway / Ready` Tauri splash capsule with the exact **02. Login-Matched Obsidian Card + 4× Katana Obsidian Claw + `wise-moose-53`** design (`316×320` compact frameless window) and passed `?bootElapsed=<ms>` into `/app` so cold desktop startup + workspace load share one unified 3-second boot flow with zero double-splash.

---

## v0.3.7 — Obsidian Claw Loading Screen, Zero-Thrash Compaction, Web & Read Caps & Abort Kill

- **New 3-Second Login-Matched Obsidian Card Loading Screen (`components/app/bitter-loading-screen.tsx`, `app/app/loading.tsx`, `components/app/workspace-shell.tsx`, `app/globals.css`, `src-tauri/src/main.rs`)**: Completely replaced the legacy `SidebarSkeleton` + `InboxSkeleton` loading screen with a bespoke Login-Matched Obsidian Card featuring the 4×-detail animated **Katana Obsidian Claw** emblem (28 coordinated micro-layers + Bitter 37° twin claws & brushed-titanium fangs) and a **SteveBloX/wise-moose-53** rounded pill progress loader. Mounts and loads the real workspace & live model catalog behind the overlay, holds cleanly for 3.0s (or until workspace readiness completes), and dissolves smoothly straight into the live workspace with zero skeleton flash.
- **Per-File Read Cap & Read-Only Shell Accounting (`lib/bitter-guards.ts`, `lib/swe-diagnostics.ts`)**: Hard-caps repeated `read_file` paging on the same file (`4` slices for temp/log dumps, `6` for source files) with immediate redirect to `search_code`, ensures read-only `run_command` inspections (`javap`, `Get-ChildItem`, `Get-CimInstance`, `reg query`) never reset the exploration budget, and uses head+tail action fingerprints in `SemanticStuckDetector` so distinct long PowerShell scripts sharing boilerplate headers never false-trigger `oscillation_ab_loop`.
- **Web Research Budget & Exact Deduplication (`lib/bitter-guards.ts`, `app/api/chat/route.ts`)**: Deduplicates identical `web_search`/`scrape_url` calls (`ALREADY_IN_CONTEXT`), adds a soft synthesis nudge at 8 web calls on standard Q&A turns, and enforces a hard per-turn web research cap (`12` standard / `28` deep research) — eliminating 40-call / 100s web-lookup spirals.
- **Anti-Thrashing Context Compaction (`lib/context-compactor.ts`, `app/api/chat/route.ts`)**: Tier-1 micro-compaction now compacts stale `exitCode === 0` bulky `run_command` dumps while preserving head+tail snippets and keeping failing `exitCode !== 0` errors untouched; Tier-2 semantic auto-compaction trims oversized tail payloads below budget, enforces a 5-step cooldown (unless >1.35x hard ceiling), preserves command findings in deterministic summaries, and only resets the stateful ACP session when >=2 groups and >=15% chars were saved.
- **True User-Abort Process Tree Kill (`lib/local-fs.ts`, `lib/sandbox-exec.ts`, `app/api/chat/route.ts`)**: Wired `AbortSignal` into `executeLocalShellCommand`, `executeSandboxedCommand`, and the multi-tool dispatch loop so stopping a turn immediately terminates child build trees (`taskkill /T /F` on Windows) and never leaves background Gradle/Node builds mutating disk after abort.
- **Zero Phantom Empty `run_command` (`lib/stream-guard.ts`, `lib/cli-provider-compat.ts`, `app/api/chat/route.ts`)**: Normalized `CommandLine` / `cmd` / `script` parameter aliases on `run_command` itself and turned genuinely empty command payloads into clean schema-validation feedback instead of scary `status: "denied" / exitCode: 126` cards.
- **Briefing, Accuracy & Clean Skill Distillation (`lib/harness-iq.ts`, `lib/skills-store.ts`, `lib/self-learning.ts`)**: Clarified empty-folder incompatible version/loader confirmation, app-metadata & runtime-lifecycle verification, concise Q&A caps in `bitter-concise`, strict procedural filtering on auto-distilled skills (blocking pure web Q&A & empty-arg noise + Indonesian/English filler stopwords), and raised matching confidence (`>=2` distinct domain tokens, `score >= 32`) for `learned-*` skills.

---

## v0.3.6 — Custom/Local/Paid Model Visibility & Explicit Stream Guard Fix

- **Show All User-Configured Models in Picker (`lib/models.ts`, `components/app/chat-pane.tsx`)**: Added `shouldHideModelInPicker` so models from user-configured Custom Gateways (e.g. Sakelar AI's `deepseek-v4.1-flash-uncensored`, `glm-5.3-flash-uncensored`, `qwen4-35b-a3b-uncensored`), Local Engines (`local-ollama::`, `local-lmstudio::`, `local-llamacpp::`, `local-atomic::`), and Paid Providers are NEVER hidden for labels like `uncensored`/`heretic` — only true non-chat utility models (`embed`, `whisper`, `tts`, `moderation`) are filtered.
- **Explicit Model Stream Protection (`app/api/chat/route.ts`)**: The auto-router `nonAgentModelReason` classifier abort now only runs on auto-routed presets (`auto`/`balanced`/`smartest`), never aborting or switching away from an explicitly user-pinned model mid-stream.
- **Proper Smartest-First Sorting Inside Custom/Paid/Local Submenus (`lib/models.ts`, `components/app/chat-pane.tsx`)**: Added `scoreModelForDisplay` so models inside `excludeFromAutoPool` / `paid` / `custom` / `local` submenus rank cleanly by model tier instead of tying at `-10,000`, and added `local-*::` prefix support to `stripProviderNamespace`.

---

## v0.3.5 — Antigravity-Style "Undo to this point" (Chat Rewind + ACP Reset + File Rollback)

- **"Undo to this point" Action (`components/app/chat-pane.tsx`, `components/app/workspace-shell.tsx`, `app/api/conversations/[id]/actions/route.ts`)**: Hover over any user message bubble and click **Undo to this point** to cleanly rewind the conversation to that prompt:
  - Deletes that prompt and all subsequent replies/turns from both the database and local session mirror (`lib/local-sessions.ts`).
  - Automatically closes and invalidates the stateful Antigravity ACP (`agy.exe`) session (`invalidateAcpSessionForConversation` in `lib/cli-provider-compat.ts`) so the AI **100% forgets** all rewound replies (also wired into Clear and Compact!).
  - Restores the exact original prompt text directly into the chat composer and focuses it so you can edit and resend immediately.
  - Optional **Workspace File Rollback** toggle (pre-checked when file edits exist after that message) unwinds local workspace checkpoints in reverse chronological order.

---

## v0.3.4 — Zero-Confusion Polish (Self-Knowledge, /Slash CLI+Skill Discovery & Clean Interrupts)

- **Conditional `<bitter_app_guide>` Self-Knowledge (`lib/complexity-router.ts`, `app/api/chat/route.ts`)**: When asked how to add MCP servers, skills, gateways, or local LLMs in Bitter AI, Bitter now answers immediately from its built-in guide (Settings -> Customizations -> MCP Servers / `~/.bitter-ai/mcp-servers.json`) instead of wasting ~2 minutes inspecting `AppData\Local\Bitter AI\resources` via shell commands. Zero token overhead on normal coding turns.
- **Smart `/slash` Acronym & Local CLI Discovery (`lib/complexity-router.ts`, `app/api/chat/route.ts`)**: Slash invocations like `/rea game.exe` now resolve installed skills by acronym (`rea` -> `reverse-engineer-anything`) and prompt a fast `Get-Command <cli>` check so locally installed CLIs run directly without falsely assuming an MCP server is required.
- **Clean Turn Interruption Order (`app/api/chat/route.ts`)**: When the user stops or interrupts a read-only turn (no visible text and no file edits) or sends a newer message, stale raw `- run_command (executed)` logs are no longer persisted out of order beneath the newer message.
- **No Unrequested `capture_screenshot` on File Queries (`lib/token-optimizer.ts`)**: Excluded `capture_screenshot` from the pure `coding` profile (still 100% available in `full` / `desktop` profiles whenever screen/layar/screenshot/window is mentioned).

---

## v0.3.3 — 3x Heavy-Session Speed & 65–75% Token Reduction (ACP + MCP Overhaul)

- **True Server-Side ACP Compaction Reset (`app/api/chat/route.ts`)**: Previously, Tier-2 Semantic Compaction compacted `chatMessages` locally in Node.js without resetting `agy.exe`'s stateful server-side session (`_bitter_force_fresh_session`), leaving 200k–400k tokens of stale dumps trapped inside ACP across 30+ steps. Now every manual `/compact` and Tier-2 auto-compaction cleanly resets the ACP session onto the compact `<context_summary>` + Dead-End Ledger (~10k tokens).
- **Tier-1 Micro-Compaction for Read-Only `mcp__*` Tools (`lib/context-compactor.ts`)**: Extended zero-LLM Tier-1 pruning (`step >= 2`, `keepRecentMessages: 6`) to prune stale bulky read-only MCP outputs (`get_script_content`, `get_data_by_code`, `get_descendants_tree`, `search_scripts`, `gc_scan`, etc.) into 1-line provenance stubs while keeping mutating MCP calls (`write_file`, `eval`, `live_reload`) and error payloads 100% intact.
- **Smart Head+Tail MCP & ACP Delta Shaping (`lib/mcp-client.ts`, `lib/cli-provider-compat.ts`)**: Lowered raw MCP output cap (`24KB -> 10KB`) and ACP delta tool cap (`24KB -> 12KB`) with blank-line collapse and **Head (76%) + Tail (20%)** preservation so top imports and bottom hooks stay visible at less than half the token cost.
- **Zero-Waste Read Deduplication & Hard Exploration Budget (`lib/bitter-guards.ts`)**: Hard-blocks identical repeat read-only calls (`ALREADY_IN_CONTEXT` on 2nd identical call until a mutating tool/eval runs), caps consecutive `list_files` at 3, and enforces a 14-call pure-exploration budget before requiring an edit/eval/action — eliminating 15-minute `read_file x34` / `get_script_content x40` loops.
- **Full-File `write_file` Rewrite Guard (`lib/bitter-guards.ts`, `app/api/chat/route.ts`)**: Blocks wasteful full-file rewrites on existing large files (`>= 180` lines, or 2nd rewrite on `>= 80` lines) and enforces fast surgical `edit_file` diffs (~90% fewer slow output tokens).
- **Dense Large-MCP Schema Compression (`lib/token-optimizer.ts`, `lib/cli-provider-compat.ts`)**: Automatically compacts tool/parameter descriptions and strips `$schema`/`title`/`additionalProperties: false` boilerplate when 35+ tools are active (cutting 35–45% of schema input tokens per step).

---

## v0.3.2 — Strict Explicit Model Lock & Zero False-Positive Instant Downgrade

- **Strict Explicit Model Fidelity (`app/api/chat/route.ts`)**: Removed automatic `-high -> -low` model rewriting on explicit user model selections. When you explicitly choose a model in the dropdown (such as `antigravity::gemini-4-neon-high` or `antigravity::gemini-4-hydrogen-high`), Bitter AI now honors that exact model and effort verbatim on every turn.
- **Laser-Strict `instant` Complexity Classifier (`lib/complexity-router.ts`)**: `instant` fast-routing (for auto presets like `balanced` / `smartest`) now triggers strictly for pure greetings or short conceptual Q&A with zero coding/action/MCP verbs and no prior tool calls — never misclassifying script/feature/improve/MCP follow-up prompts as casual.
- **Protected MCP Tool Loading (`app/api/chat/route.ts`)**: Existing conversations and action/coding prompts always retain full MCP wait budget (`1800ms`) so connected MCP servers are never starved on short follow-ups.

---

## v0.3.1 — Instant Easy-Turn Speed, Smart Failover Circuit Breaker & 100+ Step Smoothness

- **3-Tier Adaptive Complexity & Instant-Speed Router (`lib/complexity-router.ts`)**: Automatically classifies turns into `instant` (easy Q&A, casual chat, workspace-free conceptual queries, typo/color/1-line tweaks -> routes to low-latency Flash/Lightning models or downshifts explicit `-high`/`-xhigh`/`-medium` variants strictly within the same model family to `-low`, with `effort: low`, 0ms MCP wait, and zero heavy repo-map sync -> **3–6x faster TTFT**), `standard` (small/medium repo coding), and `deep` (giant repos, tracebacks, multi-file refactors -> full flagship reasoning).
- **Dead-Gateway & Rate-Limit Sibling Circuit Breaker (`app/api/chat/route.ts`, `lib/models.ts`)**: Fixed failover loops from retrying 50+ models on an offline `custom-*` proxy or 12+ rate-limited `openrouter::` models one by one; dynamically skips cooled-down candidates on every loop iteration, immediately cools down sibling models on dead custom gateways / rate-limited OpenRouter pools, excludes unverified `custom-*` proxies from auto instant-routing, and adds `gemini-4-*` & `claude-*-5` to flagship intelligence scoring (`420`).
- **Small & Medium Repo Instant `<repo_file_tree>` (`lib/code-quality.ts`)**: Repos with `<= 120` files receive a 45s-cached core-source-first `<repo_file_tree>` directly on Step 0 (eliminating wasted `list_files` round-trips), while giant repos (`> 120` files) receive top-level module overview + dirty files with zero synchronous SQLite indexing stall before Step 0.
- **100+ Step Session Smoothness (`app/api/chat/route.ts`)**: Earlier Tier-1 Micro-Compaction (`step >= 3`, `keepRecentMessages: 8`) and tighter Tier-2 Semantic Auto-Compaction ceiling (`180k` chars / ~45k tokens on ACP) keep step #80–#120 as fast and focused as step #5.

---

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
