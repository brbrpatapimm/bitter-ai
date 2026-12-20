# Bitter AI — Architecture Overview

Bitter AI is a Windows desktop AI coding agent built on **Next.js 15 (App Router)**, **React 19**, **TypeScript (strict)**, **Tauri v2 (Rust)**, **SQLite WAL (`node:sqlite`)**, and a multi-provider gateway supporting **FreeLLMAPI**, **Antigravity ACP / CLI**, cloud APIs, and custom OpenAI-compatible endpoints.

## Architectural Style
Modular monolith organized by feature/domain boundaries:
- **HTTP Layer (`app/api/**`):** Auth (`resolveAuth`), local desktop gating (`isLocalDesktopRuntime`), input validation, and JSON/SSE response wiring.
- **Domain & Orchestration (`lib/**`):** Pure parsers, state machines, SQLite stores, model routing, and staged multi-agent workflow orchestration.
- **Desktop Runtime (`src-tauri/src/**`):** Native window lifecycle, embedded Next.js standalone server bootstrap, embedded FreeLLMAPI sidecar, and breakaway self-updater.
- **Presentation (`components/app/**`, `components/ui/**`):** Calm monochrome dark/light UI, WorkspaceShell, ChatPane, RightPanel, Settings, and Agent Hub Command Deck.

## Modularized Domains

### 1. Workflow Engine (`lib/workflow/` + facade `lib/workflow-orchestrator.ts`) — *Completed in Phase 1*
Public imports remain backward-compatible via `@/lib/workflow-orchestrator` (`24` logical LOC facade).

```text
lib/workflow/
├── types.ts                  # Shared internal/public workflow types (56 log LOC)
├── registry.ts               # Single process-wide globalThis.__bitterWorkflowOrch singleton (17 log LOC)
├── presets.ts                # Concurrency/autofix constants & 4 preset stage templates (42 log LOC)
├── audit-tasks.ts            # Audit findings -> Board task conversion & dedupe (48 log LOC)
├── orchestrator.ts           # FIFO queue pump, enqueue/stop/requestChanges & run dispatch (270 log LOC)
├── parsers/
│   ├── json-recovery.ts      # Normalization, balanced-brace truncated JSON salvage & summary cleanup (122 log LOC)
│   ├── findings-parser.ts    # Multi-fence JSON + grouped/numbered markdown findings parser (169 log LOC)
│   └── slice-parser.ts       # Parallel worktree slice spec parser (37 log LOC)
├── git/
│   ├── git-exec.ts           # Subprocess git execution, git root resolution & .git/info/exclude (66 log LOC)
│   ├── merge-lock.ts         # Per-gitRoot async mutex backed by registry.mergeLocks (26 log LOC)
│   ├── worktree.ts           # Isolated .bitter-worktrees/* creation, removal & cross-workspace pruning (78 log LOC)
│   ├── diff.ts               # Porcelain -z status, 3-dot merge-base diff & untracked text diff chunks (101 log LOC)
│   └── merge.ts              # Serialized approveAndMergeWorkflowRun & MERGE_HEAD-safe discardWorkflowRun (211 log LOC)
├── stages/
│   ├── planning.ts           # Optional Architect / Slice Planner stage (72 log LOC)
│   ├── implementation.ts     # Single coder / parallel worktree slices & Request Changes handler (210 log LOC)
│   ├── review.ts             # Independent Reviewer stage (109 log LOC)
│   ├── auto-fix.ts           # Shared Auto-Fix stage for blocking review findings & failed verifications (78 log LOC)
│   ├── verification.ts       # Project verification gate stage (102 log LOC)
│   └── approval.ts           # Stage 5 Approve & Merge gate + optional full_auto merge (65 log LOC)
└── runners/
    ├── model-routing.ts      # Explicit custom LLM vs auto cross-family critic chain resolution (49 log LOC)
    ├── deep-audit.ts         # Read-only 4-domain parallel audit, 1-shot 8192-token synthesis & Stage 1 fallback (242 log LOC)
    └── mutating-pipeline.ts  # Worktree lifecycle + Stage 0–5 Review/AutoFix/Verify loop (217 log LOC)
```

#### Key Invariants Preserved
- **Single Runtime Registry:** `lib/workflow/registry.ts` is the sole owner of `globalThis.__bitterWorkflowOrch` (`controllers`, `runningIds`, `runningPromises`, `pendingQueue`, `mergeLocks`), preventing split-brain locks across modules.
- **Unidirectional DAG:** `types` → `registry`/`presets`/`parsers`/`git` → `stages` → `runners` → `orchestrator` → `workflow-orchestrator.ts` facade. Zero circular imports.
- **Server-Only Isolation:** All stateful/Node workflow modules retain `import "server-only";`, while pure modules (`types.ts`, `presets.ts`, `parsers/*`) remain cleanly unit-testable.

### 2. Shared Model Selector (`components/app/model-selector/`) — *Completed in Phase 2*
Extracted from `components/app/chat-pane.tsx` (`-290` logical LOC) so both `ChatPane` and `AgentsPane` share a dedicated UI module (`AgentsPane` no longer imports from `chat-pane.tsx`; `chat-pane.tsx` keeps a backward-compatible `export { ModelSelector }` re-export).

```text
components/app/model-selector/
├── use-model-selection.ts    # Pure sortPickerModels, groupModelsByGateway & selection hook (104 log LOC)
├── model-list-item.tsx       # Status dot, stripped model ID, provider badge & active check (52 log LOC)
├── model-group.tsx           # Scrollable submenu wrapper for gateway groups & All models (55 log LOC)
└── model-selector.tsx        # Public ModelSelector dropdown presets + gateways + footer actions (148 log LOC)
```

### 3. Settings UI & Persistence (`components/app/settings/` + shell `components/app/settings-dialog.tsx`) — *Completed in Phase 2*
Decomposed `components/app/settings-dialog.tsx` from `2,647` logical LOC into a `183` logical LOC shell (`SettingsDialog`, re-exporting `SettingsTab` and `MonitorSettingsState`), 6 focused domain hooks, and 16 cohesive UI/type modules (avg `146` logical LOC/file, 0 lint warnings, 0 circular imports):

```text
components/app/settings/
├── settings-types.ts             # Shared SettingsTab, MonitorSettingsState, SETTINGS_NAV & tab helpers (159 log LOC)
├── settings-switch.tsx           # Accessible switch toggle primitive (43 log LOC)
├── settings-navigation.tsx       # Left sidebar rail, search input & filtered category list (93 log LOC)
├── settings-tab-content.tsx      # AnimatePresence tab router wiring state hooks to tab views (219 log LOC)
├── use-settings-scroll.ts        # 60fps inertia smooth wheel scrolling & scroll reset hook (87 log LOC)
├── use-appearance-settings.ts    # Theme/grid/font state + APPEARANCE_EVENT sync (ref-safe) (100 log LOC)
├── use-keybinds-settings.ts      # Live keydown recorder, conflict detection & persistence (127 log LOC)
├── use-monitor-settings.ts       # /api/monitor polling, toggles, snapshots & Browser CDP controls (154 log LOC)
├── use-agent-memory-settings.ts  # /api/memory & /api/search-keys preferences, personalization & habits (234 log LOC)
├── use-gateway-settings.ts       # /api/gateway status, custom override & connection test (115 log LOC)
├── use-tokens-settings.ts        # /api/cli-tokens list, create & revoke (53 log LOC)
├── appearance-tab.tsx            # Theme swatch grid, filter, Interface Grid & App Font (218 log LOC)
├── custom-theme-form.tsx         # Inline custom palette builder (83 log LOC)
├── personalization-tab.tsx       # Communication presets, 9-trait grid & Output/Delivery controls (296 log LOC)
├── agent-tab.tsx                 # Behavior switches, global memory notes & sub-cards (154 log LOC)
├── habits-section.tsx            # Global HABITS.md list (confirm/delete) & markdown editor (96 log LOC)
├── search-api-keys-card.tsx      # Official Tavily/Brave/SerpAPI/TinEye key inputs (121 log LOC)
├── model-tab.tsx                 # Default model, thinking effort, Local Engine & GatewaysSection (269 log LOC)
├── monitor-tab.tsx               # Screen & Control switches, CDP actions, intervals & snapshots (261 log LOC)
├── keybinds-tab.tsx              # Shortcut filter, conflict swap banner & grouped rows (193 log LOC)
├── tokens-tab.tsx                # CLI token creation, one-time plaintext copy & revoke list (127 log LOC)
└── account-tab.tsx               # Active profile & sign-out action (37 log LOC)
```

## Testing & Architecture Guardrails
- **Core Vitest Suite:** `npm test` delegates through `scripts/verify-core.ts` to `vitest.core.config.mts` and discovers 71 domain suites in `tests/core/`. The core config runs files serially with isolated workers. The unit command independently discovers the remaining Vitest suites.
- **Fast Unit & UI Suite:** `npm run test:unit` (`vitest.config.mts`, Node default + per-file `// @vitest-environment jsdom` with Vite 8 Oxc automatic JSX & `@testing-library/react`, `tests/**/*.test.{ts,tsx}`).
- **Incremental ESLint Guardrails (`eslint.config.mjs`):** `max-lines` (300 logical LOC), `max-depth` (4), `max-params` (5), and `complexity` (20) enforced on all modularized domains (`lib/workflow/**/*.ts`, `components/app/model-selector/**/*.{ts,tsx}`, `components/app/settings/**/*.{ts,tsx}`, `components/app/settings-dialog.tsx`, `lib/lsp-types.ts`, `lib/providers/**/*.ts`, `lib/browser/**/*.ts`, `lib/automation/**/*.ts`, `lib/code-graph/**/*.ts`, plus all compatibility facades), expanded phase-by-phase with 0 errors and 0 warnings.

### 4. Providers & OAuth/CLI Hub (`lib/providers/` + facade `lib/providers-hub.ts`) — *Completed in Phase 3*
Decomposed `lib/providers-hub.ts` (`3,420` phys / `3,158` log LOC) into `19` focused modules (`avg 184` log LOC/file) behind a `60` log LOC compatibility facade (`@/lib/providers-hub`).
- **Single Runtime Owner:** `lib/providers/runtime.ts` owns `globalThis.__bitterProviderOAuthPending`, `globalThis.__bitterAgyLoginState`, `versionCache`, `agyModelsCache`, and `agyModelsInFlight` — keeping `runtime ← status ← agy-auth` strictly acyclic.
- **Modules:** `types.ts`, `catalog-featured.ts`, `catalog-more.ts`, `catalog.ts`, `runtime.ts`, `store.ts`, `cli-env.ts`, `agy-models.ts`, `agy-auth.ts`, `status-helpers.ts`, `status.ts`, `management.ts`, `management-env.ts`, `local-import.ts`, `cli-install.ts`, `oauth-copilot.ts`, `oauth-browser.ts`, `oauth-openrouter.ts`, `cli-models.ts`.

### 5. Browser Background Control CDP (`lib/browser/` + facade `lib/browser-cdp.ts`) — *Completed in Phase 3*
Decomposed `lib/browser-cdp.ts` (`3,341` phys / `2,951` log LOC) into `17` focused modules (`avg 183` log LOC/file) behind a `44` log LOC compatibility facade (`@/lib/browser-cdp`).
- **Single Pool Owner:** `lib/browser/pool.ts` owns `globalThis.__bitterCdpPool` and `globalThis.__bitterCdpTabsCache` via the `CdpPoolSession` contract in `types.ts` — keeping `types ← pool ← session` strictly acyclic.
- **Modules:** `types.ts`, `pool.ts`, `session.ts`, `navigation.ts`, `youtube.ts`, `dom-actions.ts`, `dom-input.ts`, `dom-inspect.ts`, `batch.ts`, `whatsapp-matching.ts`, `whatsapp-scripts.ts`, `whatsapp-send.ts`, `google-forms.ts`, `page-extract-script.ts`, `page-extract.ts`, `page-health.ts`, `launcher.ts`.

### 6. Desktop Automation & Fast-Path (`lib/automation/` + facade `lib/app-automation.ts`) — *Completed in Phase 3*
Decomposed `lib/app-automation.ts` (`3,179` phys / `2,910` log LOC) into `18` focused modules (`avg 170` log LOC/file) behind a `27` log LOC compatibility facade (`@/lib/app-automation`).
- **Single Worker Owner:** `lib/automation/ps-worker.ts` owns `globalThis.__bitterAppPsWorker` (warm STA PowerShell worker, idle timer, serialized command queue).
- **Modules:** `types.ts`, `safety.ts`, `intent.ts`, `ps-script-interop-core.ts`, `ps-script-interop-input.ts`, `ps-script-helpers.ts`, `ps-script-inspect.ts`, `ps-script-capture.ts`, `ps-script-control-mouse.ts`, `ps-script-control-sequence.ts`, `ps-script-control-apps.ts`, `ps-script-control-window.ts`, `ps-script-builder.ts`, `ps-worker.ts`, `uia-tabs.ts`, `cdp-dispatch.ts`, `control.ts`, `fast-path.ts`.

### 7. SQLite AST Code Graph (`lib/code-graph/` + facade `lib/code-graph.ts`) — *Completed in Phase 3*
Decomposed `lib/code-graph.ts` (`1,763` phys / `1,589` log LOC) into `8` focused modules (`avg 214` log LOC/file) behind a `13` log LOC compatibility facade (`@/lib/code-graph`).
- **Single SQLite Pool Owner:** `lib/code-graph/db.ts` owns `globalThis.__bitterCodeGraphDbs` (LRU cap `MAX_OPEN_CODE_GRAPH_DBS = 8`, `PRAGMA journal_size_limit = 8388608`, `PRAGMA wal_checkpoint(TRUNCATE)` on eviction/close) and `globalThis.__bitterCodeGraphLastSync`.
- **Modules:** `types.ts`, `db.ts`, `scanner.ts`, `parser-ts.ts`, `parser-structural.ts`, `indexer.ts`, `queries.ts`, `repo-map.ts`.

### 8. LSP Shared Types (`lib/lsp-types.ts`) — *Completed in Phase 3*
Extracted `DiagnosticItem` and `FileDiagnosticsResult` into `lib/lsp-types.ts` (`16` log LOC), breaking the last circular import in the repository (`lib/lsp-diagnostics.ts <-> lib/lsp-engine.ts`). **Total circular imports across codebase: `0`.**

### 9. Chat UI (`components/app/chat/`) — *Completed in Phase 4*

`ChatPane` is a 103-logical-line layout shell and retains its `ModelSelector` re-export. The inbox, header, composer, and message feed own their presentation. Memoized `MessageList` and `MessageItem` isolate message rendering from draft changes and stream deltas, while `LiveAssistantMessage` renders the current turn.

`useChatScroll` owns the scroll handle, minimap state, and reveal handoff. `useChatComposer` coordinates draft input, attachments, slash and mention autocomplete, and Prompt Queue controls. The Vitest characterization suite and the Playwright streaming-and-queue scenario exercise the composed chat UI.

### 10. Workspace Shell (`components/app/shell/`) — *Completed in Phase 5*

`WorkspaceShell` composes the titlebar, settings, resizable panels, command palette, and boot screen. Workspace and conversation hooks own their state and mutations. Desktop integration, file and terminal actions, model preferences, update checks, keyboard shortcuts, and background activity each have a dedicated owner.

- `use-chat-stream.ts` starts a run and delegates the request, SSE reader, event handling, and cleanup. Draft-to-conversation migration carries the stream and its queued prompts onto the server conversation ID.
- `use-prompt-queue-runner.ts` owns prompt queue edits, desktop persistence, and dispatch. A turn must complete normally to dispatch the next FIFO item automatically. Manual resume and send-now actions use the same queue state.
- `workspace-panels.tsx` retains deterministic panel IDs and keeps the workspace mounted while settings are open. The stream state and overview retain separate signatures for streaming conversation IDs and other conversations’ running subagents.

### 11. Chat Execution Engine (`lib/chat/`) — *Completed in Phase 6*

`app/api/chat/route.ts` authenticates the caller, validates the request, prepares the turn, and opens the SSE response. `prepare-chat-turn.ts` assembles the workspace, conversation, model selection, tools, static instructions, and dynamic user context. The workspace and conversation lookups retain their user scoping.

- `turn-orchestrator.ts` owns the stream lifecycle, with per-step execution in `agent-step-loop.ts`. First-token racing, model retries, stream consumption, and tool-call assembly have dedicated modules.
- `tools/registry.ts` dispatches built-in tools and active MCP bindings. `execute-step-tools.ts` checks tool authorization, privacy mode, and loop limits before invoking handlers. File editing and writing take their checkpoints before modifying files.
- Turn guards, verification, partial and final persistence, and prompt queue outcomes run through the same turn lifecycle. `sse-emitter.ts` owns server event framing and skips writes after request cancellation.

### 12. Verification and Benchmarks (`tests/core/` and `scripts/eval/`)

Core regression suites live next to fixtures and source checks for their domains. Vitest resolves the test-only `server-only` stub through its config. The compatibility script forwards test filters and the process exit status.

`scripts/eval-arena.ts` and `scripts/eval-swebench.ts` remain the CLI entrypoints. Benchmark case definitions and repository fixtures live under `scripts/eval/`. Runners execute the cases and collect results, and reporters calculate aggregate scores and write benchmark history. The six SWE-bench tasks retain independent Git fixtures and protected test file lists.

### 13. Tool contracts and native runtime in v0.15.0

- `lib/chat/tool-definitions.ts` assembles the catalog and filters by mode. `lib/chat/definitions/` owns schemas grouped by domain. Git, file-read, MCP, and verification handlers declare the context fields they consume.
- `lib/chat/tool-access.ts` applies the turn allowlist and local-only policy for pre-execution and regular dispatch. A requested sandbox requires an available backend.
- `lib/chat/verification-gate.ts` checks applied turn diffs and gates agent review on completed verification. The internal status distinguishes pending, passed, failed, skipped, and unavailable.
- `src-tauri/src/window.rs` owns window and splash behavior. `process.rs` owns process and readiness helpers. `workspace.rs` owns local workspace commands. `main.rs` registers commands and coordinates startup and shutdown.
- The AI engine continues to run through the Next.js integration. An independent engine remains conditional on an additional runtime consumer.

## Known Pre-Existing Technical Debt

- The static import scan found zero cycles in `app/`, `components/`, and `lib/`.
- The optional backlog includes `explore-pane.tsx`, `providers-section.tsx`, `web-tools.ts`, `cli-provider-compat.ts`, and the tool definition catalog.
