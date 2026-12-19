# Bitter AI — Modularization Refactoring Progress

## Phase Status

| Phase | Target Domain | Status | Notes |
|---|---|---|---|
| **Phase 0** | Codebase audit, baseline & Vitest setup | **Done** | 247 files audited; Vitest (`vitest.config.mts`) added; all baseline gates green |
| **Phase 1** | Workflow engine (`lib/workflow-orchestrator.ts` → `lib/workflow/`) | **Done** | 2,148 phys / 1,959 log LOC decomposed into 22 cohesive modules + 24 log LOC facade (avg 105 log LOC/file, 0 lint warnings, 0 cycles, 21 Vitest tests) |
| **Phase 2** | Settings & shared model selector (`components/app/settings-dialog.tsx`, `ModelSelector`) | **Done** | `settings-dialog.tsx` 2,811 → 199 phys / 2,647 → 183 log LOC into 22 modules under `components/app/settings/`; `ModelSelector` extracted from `chat-pane.tsx` (-290 log LOC) into 4 modules under `components/app/model-selector/`; avg 140 log LOC/file, 0 lint warnings, 0 new cycles, +9 React Testing Library tests (30/30 Vitest PASS) |
| **Phase 3** | Providers & infrastructure (`providers-hub`, `browser-cdp`, `app-automation`, `code-graph`, LSP cycle) | **Done** | Broke `lsp-diagnostics <-> lsp-engine` cycle via `lib/lsp-types.ts` (**0 cycles repo-wide**); split `providers-hub` (3,158 → 60 log LOC, 19 modules), `browser-cdp` (2,951 → 44 log LOC, 17 modules), `app-automation` (2,910 → 27 log LOC, 18 modules), `code-graph` (1,589 → 13 log LOC, 8 modules); avg 184 log LOC/file, 0 lint warnings, +17 Vitest tests (47/47 PASS) |
| **Phase 4** | Chat UI (`components/app/chat-pane.tsx`) | **Done** | 103 logical lines in the shell and 29 modules under `components/app/chat/`. |
| **Phase 5** | Workspace shell (`components/app/workspace-shell.tsx`) | **Done** | 229 logical lines in the shell and 40 modules under `components/app/shell/`. |
| **Phase 6** | Chat execution engine (`app/api/chat/route.ts`) | **Done** | 30 logical lines in the route. Chat setup, model streaming, tool dispatch, guards, and persistence live under `lib/chat/`. |
| **Phase 7** | Verification & benchmark scripts (`verify-core.ts`, `eval-arena.ts`, `eval-swebench.ts`) | **Done** | 71 core suites in Vitest and separate benchmark datasets, runners, and reporters. |

## Phase 0 Inventory Snapshot (Top Oversized Files)

| File | Physical LOC | Logical LOC | Planned Phase | Risk |
|---|---:|---:|---|---|
| `app/api/chat/route.ts` | 8,392 | 7,941 | Phase 6 | High |
| `scripts/verify-core.ts` | 7,713 | 6,824 | Phase 7 | Medium |
| `components/app/chat-pane.tsx` | ~~4,383~~ → 4,083 | ~~4,140~~ → 3,850 | Phase 4 (-290 in P2) | High |
| `components/app/workspace-shell.tsx` | 3,904 | 3,665 | Phase 5 | High |
| `lib/providers-hub.ts` | ~~3,420~~ → **62** | ~~3,158~~ → **60** | **Phase 3 (Done)** | Verified |
| `scripts/eval-arena.ts` | 3,379 | 3,262 | Phase 7 | Low |
| `lib/browser-cdp.ts` | ~~3,341~~ → **46** | ~~2,951~~ → **44** | **Phase 3 (Done)** | Verified |
| `lib/app-automation.ts` | ~~3,179~~ → **37** | ~~2,910~~ → **27** | **Phase 3 (Done)** | Verified |
| `components/app/explore-pane.tsx` | 2,889 | 2,749 | Phase 4 | Low |
| `components/app/settings-dialog.tsx` | ~~2,811~~ → **199** | ~~2,647~~ → **183** | **Phase 2 (Done)** | Verified |
| `lib/web-tools.ts` | 2,697 | 2,396 | Phase 3b / 6 | Medium |
| `lib/workflow-orchestrator.ts` | ~~2,148~~ → **30** | ~~1,959~~ → **24** | **Phase 1 (Done)** | Verified |
| `lib/code-graph.ts` | ~~1,763~~ → **22** | ~~1,589~~ → **13** | **Phase 3 (Done)** | Verified |

## Completed Extractions (Phase 1)
- **Facade:** `lib/workflow-orchestrator.ts` (30 phys / 24 log LOC) re-exports 100% of original public API (`app/api/engineering/route.ts` and `app/api/chat/route.ts` required zero caller changes).
- **Extracted Modules (`lib/workflow/`):**
  - Core: `types.ts`, `registry.ts`, `presets.ts`, `audit-tasks.ts`, `orchestrator.ts`
  - Parsers: `parsers/json-recovery.ts`, `parsers/findings-parser.ts`, `parsers/slice-parser.ts`
  - Git: `git/git-exec.ts`, `git/merge-lock.ts`, `git/worktree.ts`, `git/diff.ts`, `git/merge.ts`
  - Stages: `stages/planning.ts`, `stages/implementation.ts`, `stages/review.ts`, `stages/auto-fix.ts`, `stages/verification.ts`, `stages/approval.ts`
  - Runners: `runners/model-routing.ts`, `runners/deep-audit.ts`, `runners/mutating-pipeline.ts`
- **Tests Added (`tests/workflow/`):**
  - `presets.test.ts`, `findings-parser.test.ts`, `slice-parser.test.ts`, `merge-lock.test.ts`, `model-routing.test.ts`, `git-diff.test.ts`, `orchestrator-lifecycle.test.ts` (7 files, 21 tests, ~1.8s total).
- **Guardrails Added:** Incremental ESLint override in `eslint.config.mjs` for `lib/workflow/**/*.ts` (`max-lines: 300`, `max-depth: 4`, `max-params: 5`, `complexity: 20`).

## Completed Extractions (Phase 2)
- **Shared Model Selector (`components/app/model-selector/`):** Extracted 4 modules (`use-model-selection.ts`, `model-list-item.tsx`, `model-group.tsx`, `model-selector.tsx`, avg 90 log LOC/file). Updated `components/app/agents-pane.tsx` to import directly from `@/components/app/model-selector/model-selector` (eliminating `AgentsPane -> chat-pane.tsx` coupling) while keeping `export { ModelSelector }` in `chat-pane.tsx` for backward compatibility (`chat-pane.tsx` shrank by 300 physical / 290 logical LOC).
- **Settings Shell & Modular Tabs (`components/app/settings/` + `components/app/settings-dialog.tsx`):** Reduced `settings-dialog.tsx` from 2,811 phys / 2,647 log LOC → 199 phys / 183 log LOC shell (re-exporting `SettingsTab` & `MonitorSettingsState`). Extracted 22 focused modules:
  - Shared/Layout: `settings-types.ts`, `settings-switch.tsx`, `settings-navigation.tsx`, `settings-tab-content.tsx`
  - Domain Hooks: `use-settings-scroll.ts`, `use-appearance-settings.ts`, `use-keybinds-settings.ts`, `use-monitor-settings.ts`, `use-agent-memory-settings.ts`, `use-gateway-settings.ts`, `use-tokens-settings.ts`
  - Tabs & Sub-cards: `appearance-tab.tsx`, `custom-theme-form.tsx`, `personalization-tab.tsx`, `agent-tab.tsx`, `habits-section.tsx`, `search-api-keys-card.tsx`, `model-tab.tsx`, `monitor-tab.tsx`, `keybinds-tab.tsx`, `tokens-tab.tsx`, `account-tab.tsx`
- **UI Characterization Tests Added (`tests/ui/`):** Added `@testing-library/react` + `jsdom` + Vite 8 Oxc JSX runtime in `vitest.config.mts`, plus 3 test files (9 tests): `theme-toggle.test.tsx`, `model-selector.test.tsx`, `settings-dialog.test.tsx` (total Vitest suite: 10 files, 30 tests, ~3.6s).
- **Guardrails Expanded:** Added `components/app/model-selector/**/*.{ts,tsx}`, `components/app/settings/**/*.{ts,tsx}`, and `components/app/settings-dialog.tsx` to `eslint.config.mjs` (0 errors, 0 warnings).

## Completed Extractions (Phase 3)
- **LSP Circular Import Eliminated (`lib/lsp-types.ts`):** Extracted `DiagnosticItem` & `FileDiagnosticsResult` into `lib/lsp-types.ts` (16 log LOC), removing the `lib/lsp-diagnostics.ts <-> lib/lsp-engine.ts` cycle. Total circular imports across the entire codebase is now **0**.
- **Providers Hub (`lib/providers/` + facade `lib/providers-hub.ts`):** Reduced `lib/providers-hub.ts` from 3,420 phys / 3,158 log LOC → 62 phys / 60 log LOC facade across 19 modules (avg 184 log LOC/file; `runtime.ts` is the sole owner of OAuth pending map, Antigravity login runtime state, version cache, and models cache).
- **Browser CDP (`lib/browser/` + facade `lib/browser-cdp.ts`):** Reduced `lib/browser-cdp.ts` from 3,341 phys / 2,951 log LOC → 46 phys / 44 log LOC facade across 17 modules (avg 183 log LOC/file; `pool.ts` is the sole owner of `globalThis.__bitterCdpPool` and `globalThis.__bitterCdpTabsCache`).
- **Desktop Automation (`lib/automation/` + facade `lib/app-automation.ts`):** Reduced `lib/app-automation.ts` from 3,179 phys / 2,910 log LOC → 37 phys / 27 log LOC facade across 18 modules (avg 170 log LOC/file; `ps-worker.ts` is the sole owner of `globalThis.__bitterAppPsWorker`).
- **SQLite Code Graph (`lib/code-graph/` + facade `lib/code-graph.ts`):** Reduced `lib/code-graph.ts` from 1,763 phys / 1,589 log LOC → 22 phys / 13 log LOC facade across 8 modules (avg 214 log LOC/file; `db.ts` is the sole owner of the LRU-capped `globalThis.__bitterCodeGraphDbs` pool & WAL PRAGMAs).
- **Characterization Tests Added (`tests/`):** Added 4 new suites (17 tests): `tests/providers/providers-hub.test.ts` (4), `tests/browser/browser-cdp.test.ts` (4), `tests/automation/app-automation.test.ts` (4), `tests/code-graph/code-graph.test.ts` (5). Total Vitest suite: **14 files, 47 tests**.
- **Guardrails Expanded:** Added `lib/lsp-types.ts`, `lib/providers/**/*.ts`, `lib/browser/**/*.ts`, `lib/automation/**/*.ts`, `lib/code-graph/**/*.ts`, and all 4 facades to `eslint.config.mjs` (0 errors, 0 warnings).

## Completed Extractions (Phase 4)

- `ChatPane` composes the inbox, header, message feed, composer, and Ask AI and Undo overlays. `MessageList` memoizes the message rows and `MessageItem` delegates assistant content and actions to separate views.
- Composer, attachment, autocomplete, selection, and scroll hooks own the state that drives each view. Core checks follow the extracted modules and verify the existing memoization and streaming/scroll invariants.
- Vitest characterization covers quote rendering, slash commands, draft restoration on Undo, and queue controls. Playwright verifies that a queued prompt waits for the first stream's `done` event.
- ESLint covers both the shell and its modules. The phase review compared the props, native JSX element counts, and literal `className` values with the baseline. The static import scan found no cycles across `app/`, `components/`, and `lib/`.

## Completed Extractions (Phase 5)

- Split workspace and conversation state, model and appearance preferences, shortcuts, updater, background activity, layout, and dialogs into domain modules. The shell is below its 280-logical-line target.
- Split the chat request and SSE reader from event handling and run cleanup. The queue runner owns FIFO dispatch, pause and resume, and explicit send-now behavior.
- Added hook tests for live keyboard remapping, input focus, listener cleanup, and queue transitions. The Playwright regression exercises the workspace route through streaming and automatic queue dispatch.
- The review matched the workspace JSX elements and props and all 25 client SSE events with the baseline. The static import scan covered 414 modules across `app/`, `components/`, and `lib/` and found no cycles.
- ESLint, TypeScript, 84 Vitest tests, 71 core suites, one Playwright scenario, 28 optimizer cases, and 15 initiative cases passed. The production build completed with compilation warnings and reported 602 kB of first-load JavaScript for `/app`.

## Completed Extractions (Phase 6)

- Extracted request validation, SSE framing, prompt assembly, and initial model routing. Split the step loop, candidate retries, first-token racing, stream consumption, tool handlers, verification, and conversation persistence.
- The review matched 51 built-in tool dispatch names and all 160 SSE call sites across 26 event types with the baseline. The static import scan checked 497 modules across `app/`, `components/`, and `lib/` and found zero cycles.
- Added route, schema, emitter, prompt, registry, and stream consumer tests. The stream tests cover abort handling, text rollback before tool calls, and assembly of split tool call arguments.
- The route and extracted chat modules are covered by the incremental ESLint guardrails. The existing `tool-definitions.ts` catalog remains on the optional backlog.
- ESLint, TypeScript, 97 Vitest tests, 71 core suites, one Playwright scenario, 28 optimizer cases, and 15 initiative cases passed. The production build completed with Next.js dynamic dependency warnings.

## Completed Extractions (Phase 7)

- Migrated all 71 core suites and their 1,331 assertions to `tests/core/`. `npm test` runs them through a dedicated Vitest config and accepts file or name filters. CI runs this command and the unit command independently.
- Preserved the 90 deterministic Arena cases, one opt-in live Arena case, and six SWE-bench task definitions. Dataset modules, runners, and reporters have separate owners under `scripts/eval/`.
- The CLI entrypoints are 18 physical lines for `verify-core.ts`, 44 for `eval-arena.ts`, and 103 for `eval-swebench.ts`. The review matched suite names, assertion expressions, and all 97 benchmark definitions with the baseline. The static scan found zero cycles across 651 TypeScript modules.
- ESLint, 101 unit tests, 71 core suites, Playwright, 28 optimizer cases, and 15 initiative cases passed. The deterministic Arena passed 90/90 and the SWE-bench dry-run confirmed the expected pre-fix failures for all six fixtures.
- TypeScript and the production build passed. The build generated 23 static pages and retained the existing Next.js dynamic dependency warnings.
