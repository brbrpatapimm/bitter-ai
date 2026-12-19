# Bitter AI — Master Refactoring Roadmap & Agent Handoff Guide (Phase 0–7)

> **Dokumen ini dirancang sebagai *single source of truth* untuk handoff ke AI agent baru.**
> Baca file ini, [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), dan [`docs/REFACTORING_PROGRESS.md`](./REFACTORING_PROGRESS.md) sebelum mulai mengedit kode apa pun.

---

## 1. Status Terkini & Konteks Proyek

- **Workspace:** `c:\Users\Administrator\Downloads\FreeLLM - Software - Bitter`
- **GitHub Repo:** `https://github.com/brbrpatapimm/bitter-ai` (`origin/main`)
- **Rilis publik terakhir:** [`v0.14.6`](https://github.com/brbrpatapimm/bitter-ai/releases/tag/v0.14.6) pada commit `a1c5cb3`. Kandidat v0.15.0 dicatat di [hasil benchmark dan validasi](./benchmarks/v0.15.0-comparison.md).
- **Stack:** Next.js 15 (App Router) · React 19 · TypeScript (`strict`) · Tauri v2 (Rust) · SQLite WAL (`node:sqlite`) · Vitest 5 (`@testing-library/react` + `jsdom`) · ESLint 9.
- **Metrik historis Phase 0–3 (`v0.14.5`):**
  - Total tracked source files: **360**
  - Files > 300 logical LOC: **97** | > 500: **52** | > 800: **31**
  - **Circular imports repo-wide: `0`**
  - **ESLint:** `0 errors, 0 warnings` (dengan guardrail aktif di seluruh domain Phase 1–3)
  - **TypeScript (`npx tsc --noEmit`):** `0 errors`
  - **Vitest (`npm run test:unit`):** `15/15` files, **`50/50` tests PASS**
  - **Core Verification (`npm test` / `scripts/verify-core.ts`):** **`71/71` suites PASS**
  - **Token Optimizer (`npm run test:optimizer`):** **`28/28` PASS**
  - **Initiative & High-IQ Eval (`npm run eval:initiative`):** **`15/15` (100%) PASS**
  - **Production Build (`npm run build`):** **PASS** (23/23 static pages)

---

## 2. Aturan Wajib (Non-Negotiable) Untuk Agent Pengganti

1. **Behavior-Preserving Refactoring ONLY:**
   - Jangan mengubah perilaku runtime, API kontrak, nama export publik, state persistence SQLite/JSON, atau performa 60fps.
   - Selalu pertahankan *thin compatibility facade* di path lama jika modul memiliki banyak caller (kecuali memang diminta migrasi caller secara eksplisit).
2. **Satu Pemilik Tunggal Untuk Setiap Singleton / Pool / Cache / Mutex:**
   - Jangan pernah menduplikasi `globalThis.__bitter*` di lebih dari 1 file (cegah *split-brain* lock/cache).
   - Jaga grafik import selalu **asiklik (0 circular imports)**.
3. **Target Ukuran & Guardrail ESLint (`eslint.config.mjs`):**
   - Target rata-rata modul baru: **~100–200 logical LOC/file** (keras maksimal **300 logical LOC**, `max-depth: 4`, `max-params: 5`, `complexity: 20`).
   - Setiap selesai 1 phase, **wajib memperluas array `files` di `eslint.config.mjs`** agar mencakup semua folder & facade baru dari phase tersebut, lalu perbaiki semua warning sampai **`0 errors, 0 warnings`**.
4. **Jangan Pernah Melemahkan Test (`scripts/verify-core.ts`):**
   - Banyak suite di `scripts/verify-core.ts` membaca source-text file tertentu (`fs.readFileSync(...)`). Jika logika dipindah ke sub-modul, perbarui path baca menjadi array gabungan file baru (`[...].map(readFileSync).join("\n")`) — **JANGAN pernah menghapus atau melemahkan `assert.ok(...)`**.
5. **Lingkungan Windows PowerShell 5.1:**
   - Jangan pakai `&&` atau `||` (pakai `;` dan cek `$LASTEXITCODE`).
   - Jangan asumsikan utilitas POSIX (`grep`, `head`, `tail`, `rm -rf`).
   - Setelah menjalankan Vitest, hapus folder sementara `.vitest/` jika muncul (`if (Test-Path ".vitest") { Remove-Item -Recurse -Force ".vitest" }`).
6. **Kebersihan Git & Rilis:**
   - **JANGAN pernah menyentuh, men-stage, atau meng-commit `.agents/skills/*`**.
   - **JANGAN commit, push, tag, atau release** sebelum user memberi instruksi eksplisit.
   - Selesaikan **1 phase per iterasi**, verifikasi 100% hijau, update `docs/ARCHITECTURE.md` & `docs/REFACTORING_PROGRESS.md`, lalu laporkan sebelum masuk phase berikutnya.

---

## 3. Peta Lengkap Semua Phase (Phase 0 – Phase 7)

| Phase | Domain Target | Status | Ringkasan Hasil / Target |
|---|---|---|---|
| **Phase 0** | Audit, Baseline & Setup Vitest | **DONE** | Baseline 247 file, setup `vitest.config.mts`, semua gate baseline hijau |
| **Phase 1** | Workflow Engine (`lib/workflow-orchestrator.ts`) | **DONE** | `1,959 → 24` log LOC facade + **22 modul** `lib/workflow/`, 21 test Vitest |
| **Phase 2** | Settings & Model Selector (`settings-dialog.tsx`, `ModelSelector`) | **DONE** | `2,647 → 183` log LOC shell + **22 modul** `components/app/settings/` + **4 modul** `components/app/model-selector/` (-290 log LOC dari `chat-pane.tsx`), +9 RTL tests |
| **Phase 3** | Providers & Infra (`providers-hub`, `browser-cdp`, `app-automation`, `code-graph`, LSP cycle) | **DONE** | **0 cycles repo-wide** (`lib/lsp-types.ts`); 4 modul raksasa (`10,608` log LOC) → **64 modul** + 4 facade (`13–60` log LOC); +20 test Vitest (termasuk Codex Desktop ChatGPT) |
| **Phase 4** | **Chat UI** (`components/app/chat-pane.tsx`) | **DONE** | Shell 103 baris logis dengan 29 modul. Tes karakterisasi dan Playwright untuk streaming serta Prompt Queue lulus. |
| **Phase 5** | **Workspace Shell** (`components/app/workspace-shell.tsx`) | **DONE** | Shell 229 baris logis dengan 40 modul. Tes shortcut, antrean, dan Playwright lulus. |
| **Phase 6** | **Chat Execution Engine** (`app/api/chat/route.ts`) | **DONE** | Route 30 baris logis. Persiapan konteks, SSE, dispatch tool, agent loop, dan persistence dipisah di `lib/chat/`. |
| **Phase 7** | **Verification & Benchmark Scripts** (`verify-core.ts`, `eval-arena.ts`, `eval-swebench.ts`) | **DONE** | 71 suite core pindah ke Vitest. Dataset, runner, dan reporter benchmark dipisah. |

---

## 4. Ringkasan Phase 0–3 (Yang Sudah Selesai — Jangan Dikerjakan Ulang)

### Phase 1 — `lib/workflow/` + Facade `lib/workflow-orchestrator.ts`
- **Owner Singleton:** `lib/workflow/registry.ts` (`globalThis.__bitterWorkflowOrch`: `controllers`, `runningIds`, `runningPromises`, `pendingQueue`, `mergeLocks`).
- **Struktur:** `types.ts`, `registry.ts`, `presets.ts`, `audit-tasks.ts`, `orchestrator.ts`, `parsers/*` (3), `git/*` (5), `stages/*` (6), `runners/*` (3).
- **Tests:** `tests/workflow/*.test.ts` (7 file, 21 tests).

### Phase 2 — `components/app/settings/` + `components/app/model-selector/`
- **Shared Model Selector:** `components/app/model-selector/` (`use-model-selection.ts`, `model-list-item.tsx`, `model-group.tsx`, `model-selector.tsx`). `agents-pane.tsx` sudah import langsung dari sini; `chat-pane.tsx` masih re-export `ModelSelector` untuk kompatibilitas.
- **Settings Shell:** `components/app/settings-dialog.tsx` (`183` log LOC) + 22 file di `components/app/settings/` (7 hooks, 11 tabs/subcards, 4 shared/layout).
- **Tests:** `tests/ui/{theme-toggle,model-selector,settings-dialog}.test.tsx` (3 file, 9 RTL tests).

### Phase 3 — `lib/providers/`, `lib/browser/`, `lib/automation/`, `lib/code-graph/`, `lib/lsp-types.ts`
- **LSP Cycle Broken:** `lib/lsp-types.ts` (`DiagnosticItem`, `FileDiagnosticsResult`) memutus siklus `lsp-diagnostics <-> lsp-engine`.
- **Providers (`lib/providers/`, 21 file):** `runtime.ts` pemilik tunggal OAuth pending map, Antigravity login state & caches; `codex-desktop.ts` + `codex-auth.ts` untuk sign-in ChatGPT via Codex Desktop; `oauth-copilot.ts` dengan auto-refresh token 30 menit.
- **Browser CDP (`lib/browser/`, 17 file):** `pool.ts` pemilik tunggal `globalThis.__bitterCdpPool` & `globalThis.__bitterCdpTabsCache`.
- **Desktop Automation (`lib/automation/`, 18 file):** `ps-worker.ts` pemilik tunggal `globalThis.__bitterAppPsWorker`.
- **Code Graph (`lib/code-graph/`, 8 file):** `db.ts` pemilik tunggal `globalThis.__bitterCodeGraphDbs` (LRU cap 8, WAL PRAGMAs).
- **Tests:** `tests/{providers,browser,automation,code-graph}/*.test.ts` (5 file, 20 tests).

---

## 5. Blueprint Lengkap Phase 4 — Chat UI (`components/app/chat-pane.tsx`)

### 5.1 Ukuran & Risiko
- **File Target:** `components/app/chat-pane.tsx` (`4,083` phys / `3,850` log LOC).
- **Tingkat Risiko:** **Tinggi** — jalur hot-path 60fps scrolling (Lenis/SmoothScrollArea), streaming markdown tanpa flicker, minimap rail, prompt queue bar, dan quote-capsule Ask AI.

### 5.2 Invarian Kritis yang WAJIB Dijaga (Jangan Sampai Rusak!)
Cek terlebih dahulu seluruh source-text assertion di `scripts/verify-core.ts` yang membaca `components/app/chat-pane.tsx` pada baris-baris berikut:
- **Baris `5110–5111`:** `function UserAskQuoteCapsule` (Ask AI Whisper Capsule Pill).
- **Baris `5376`:** Cek UI/streaming tertentu di `chat-pane.tsx`.
- **Baris `5787`, `5979`, `6027`, `6041`, `6217`, `6461`:** Cek regression audit (memoization, minimap throttle, prompt queue UI, plan streaming, dll.).
- **Baris `6240` & `6245` (Suite 65 FPS Perf):** Wajib mempertahankan:
  - `export const ChatPane = React.memo(`
  - `renderedMessages = React.useMemo(`
  - `staticMinimapState = React.useMemo(`
  - Class `bitter-msg-item` (`content-visibility: auto`) dan arsitektur zero-reflow saat streaming.

> **Wajib:** Baca semua blok di `scripts/verify-core.ts` sekitar baris di atas sebelum memindahkan fungsi/komponen keluar dari `chat-pane.tsx`, lalu update daftar path file yang dibaca di `verify-core.ts` jika simbol dipindah ke `components/app/chat/*` (JANGAN pernah mengurangi assertion!).

### 5.3 Rencana Pemecahan Modul (`components/app/chat/`)
Target akhir: `components/app/chat-pane.tsx` menjadi shell terkomposisi **≤ 280 log LOC** (`export const ChatPane = React.memo(...)`, tetap re-export `ModelSelector` & semua public types), dibantu modul kohesif di `components/app/chat/`:

```text
components/app/chat/
├── chat-types.ts                 # Shared props, attachment/queue/minimap/slash types
├── chat-helpers.ts               # Pure helpers: formatters, quote parsing, path/link extractors
├── user-ask-quote-capsule.tsx    # UserAskQuoteCapsule (Ask AI Whisper pill) + user bubble helpers
├── message-item.tsx              # Memoized single user/assistant message row (bitter-msg-item)
├── message-list.tsx              # Virtual/memoized renderedMessages list + empty welcome state
├── assistant-message-body.tsx    # Streaming/static markdown, LiveUpdate, AgentPlanCard, Subagents, ToolTimeline
├── assistant-actions-bar.tsx     # Copy, regenerate, undo-to-this-point, follow-up chips, model badge
├── chat-minimap.tsx              # staticMinimapState + right-edge scroll minimap & hover preview
├── prompt-queue-bar.tsx          # Minimalist English Prompt Queue UI (+ add, inline edit, drag reorder, Clear, Pause banner)
├── composer-attachments.tsx      # Attachment strip, drag-drop preview, image/file chips & paste handler
├── composer-slash-menu.tsx       # Slash command popover (/plan, /research, /control-device, skills)
├── composer-controls.tsx         # Auto/Plan mode toggle, Effort selector, ModelSelector, Send/Stop/Queue button
├── chat-composer.tsx             # Composed bottom input dock wiring textarea + attachments + queue + controls
├── use-chat-scroll.ts            # Auto-follow bottom, manual scroll lock, scroll-to-message & minimap sync
├── use-chat-attachments.ts       # File picker, clipboard paste, drag-drop & upload state
├── use-chat-composer.ts          # Draft input, Enter/Shift+Enter, slash menu navigation, queue-vs-send submit
└── use-chat-voice.ts             # Voice recording / transcription / TTS state (jika ada di chat-pane)
```

### 5.4 Test Karakterisasi yang WAJIB Ditulis (Sebelum & Sesudah Ekstraksi)
Tambahkan di `tests/ui/`:
- `tests/ui/chat-helpers.test.ts` — pure quote parsing, message formatting, slash command filtering.
- `tests/ui/prompt-queue-bar.test.tsx` — render queue items, inline edit item kosong saat klik `+`, Clear queue, Pause banner (`Resume` / `Clear`).
- `tests/ui/chat-pane.test.tsx` — render empty state & message list, `Enter` saat idle mengirim pesan, `Enter` saat busy/streaming memasukkan ke Prompt Queue, `UserAskQuoteCapsule` render quote bersih.

### 5.5 Guardrail & Verifikasi Phase 4
- Tambahkan `"components/app/chat/**/*.{ts,tsx}"` dan `"components/app/chat-pane.tsx"` ke `eslint.config.mjs`.
- Lulus: `npm run lint` (0 warnings), `npx tsc --noEmit`, `npm run test:unit`, `npm test` (71/71), `npm run build`, dan 0 circular imports.

---

## 6. Blueprint Lengkap Phase 5 — Workspace Shell (`components/app/workspace-shell.tsx`)

### 6.1 Ukuran & Risiko
- **Baseline** `components/app/workspace-shell.tsx` memiliki 3.904 baris fisik dan 3.665 baris logis sebelum Phase 5.
- **Tingkat Risiko:** **Tinggi** — pusat state aplikasi (conversations, workspaces, SSE stream reader, prompt queue execution loop, checkpoints, right panel tabs, theme hydration, keyboard shortcuts, updater, Agent Hub switch).
- **Anti-Pattern yang Harus Dihindari:** **Jangan membuat 1 god-hook (`useWorkspaceShell`) berukuruan 2.000 baris!** Pecah menjadi domain hooks kecil yang independen dan mudah dites.

### 6.2 Invarian Phase 5

- `use-chat-stream-state.ts` mempertahankan `streamingConvKey` dan `otherConvRunningSubagentsSig` agar delta teks tidak memicu komputasi ulang lintas percakapan.
- `use-models-and-preferences.ts` memulihkan appearance sekali saat boot. `titlebar.tsx` mempertahankan kontrol klik di area drag Tauri.
- `use-prompt-queue-runner.ts` mengirim item FIFO setelah turn selesai normal. Tes hook memeriksa jeda saat error, abort, stuck, loop breaker, approval, dan verifikasi gagal.
- `scripts/verify-core.ts` memeriksa invarian pada modul pemiliknya. Playwright mencakup streaming dan pengiriman antrean lewat halaman workspace.

### 6.3 Rencana Pemecahan Modul (`components/app/shell/`)
Target akhir: `components/app/workspace-shell.tsx` menjadi layout orchestrator **≤ 280 log LOC**:

```text
components/app/shell/
├── shell-types.ts                  # Shared shell/conversation/stream/panel types
├── titlebar.tsx                    # Top window bar, Search Cmd+K, Open Editor, ThemeToggle, Settings, window controls
├── use-workspaces-state.ts         # Workspaces CRUD, folder picker, active workspace & file tree sync
├── use-conversations-state.ts      # Conversations list, active thread load, create/rename/delete/pin
├── use-chat-stream.ts              # Fetch /api/chat SSE parser, incremental delta batching, abort controller, error recovery
├── use-prompt-queue-runner.ts      # SQLite prompt queue CRUD + state machine (FIFO auto-send vs pause on error/abort/stuck)
├── use-models-and-preferences.ts   # /api/models polling, selected model, effort, agent preferences & boot hydration
├── use-shell-keybinds.ts           # Global keydown handler (Cmd+K, New Chat, Sidebar/RightPanel toggles)
├── use-app-updater.ts              # Update check banner & /api/updates/apply trigger
├── use-background-activity.ts      # Background jobs, subagents running badge, inbox notifications
├── command-palette-modal.tsx       # Cmd+K quick search & navigation modal
└── shell-dialogs.tsx               # SettingsDialog, CustomProviderModal, FolderPicker, Confirm modals wiring
```

### 6.4 Test & Guardrail Phase 5
- Tambahkan unit test hook/pure logic: `tests/ui/use-prompt-queue-runner.test.ts` (FIFO, pause on error/abort/stuck, resume) & `tests/ui/titlebar.test.tsx`.
- Tambahkan `"components/app/shell/**/*.{ts,tsx}"` dan `"components/app/workspace-shell.tsx"` ke `eslint.config.mjs`.
- Lulus semua gate + 0 circular imports.

---

## 7. Blueprint Lengkap Phase 6 — Chat Execution Engine (`app/api/chat/route.ts`)

### 7.1 Ukuran & Risiko
- **File Target:** `app/api/chat/route.ts` (`8,392` phys / `7,941` log LOC) — file terbesar dan paling krusial di seluruh Bitter AI.
- **Tingkat Risiko:** **Sangat Tinggi** — menampung seluruh agentic loop, 50+ tool executor, SSE event streaming, ACP/OpenAI failover, checkpointing, verification gate, stuck detector, loop breaker, auto-subagent, token optimizer, dan prompt assembly.
- **Strategi Wajib:** Ekstrak secara **inkremental dalam sub-gelombang (6A → 6B → 6C → 6D)**, jalankan `npm test` + `npm run test:optimizer` + `npm run eval:initiative` di **SETIAP** sub-gelombang!

### 7.2 Invarian Kritis di `scripts/verify-core.ts`
Baca terlebih dahulu semua baris yang memeriksa source-text `app/api/chat/route.ts`:
- **Baris `5262`, `5374`, `5497`, `5653`, `5901`, `5977`, `6267`, `6459`, `6664`, `6724`, `7648`** — mencakup:
  - KV-cache-friendly dynamic placement (static prefix tidak boleh tercemar timestamp/dynamic prompt).
  - Plan normalization (`update_plan` / `present_plan`) & no-wipe-loop guard.
  - Subagent dynamic cap (1–8), timeout vs abort distinction.
  - Prompt hygiene (< 2,900 chars core prompt — diverifikasi `npm run eval:initiative`!).
  - Security gates (`resolveAuth`, `isLocalDesktopRuntime()`, workspace confinement, SSRF, destructive guard).

### 7.3 Rencana Pemecahan Modul (`lib/chat/` — memperluas direktori `lib/chat/` yang sudah ada)
Target akhir: `app/api/chat/route.ts` menjadi thin Next.js route handler **≤ 220 log LOC** (auth, validasi Zod, bootstrap `ReadableStream` SSE, panggil `runChatTurn(...)`):

- **Sub-gelombang 6A — SSE Emitter, Request Validation & Context Assembly:**
  - `lib/chat/request-schema.ts` — Zod schema & payload normalizer.
  - `lib/chat/sse-emitter.ts` — typed SSE helper (`emitText`, `emitThought`, `emitToolStart`, `emitToolResult`, `emitPlan`, `emitLiveUpdate`, `emitSubagent`, `emitDone`, `emitError`).
  - `lib/chat/system-prompt-builder.ts` — assembly static system prefix + KV-cache-friendly dynamic suffix (HABITS.md, SESSION.md, tiered docs, workspace overview, MCP instructions).
  - `lib/chat/model-candidate-router.ts` — resolusi model pilihan user, desktop fast-path check, hedged failover chain, cooldown handling.

- **Sub-gelombang 6B — Typed Tool Registry & Domain Tool Executors (pecah switch raksasa):**
  - `lib/chat/tools/registry.ts` — `ToolExecutionContext` + `Map<string, ToolHandler>` + wrapper `withToolRecovery` + checkpoint/file-time hooks.
  - `lib/chat/tools/fs-tools.ts` — `read_file`, `write_file`, `edit_file`, `list_files`, `search_code`, `delete_file`.
  - `lib/chat/tools/shell-tools.ts` — `run_command`, background server lifecycle, warm shell routing.
  - `lib/chat/tools/code-intel-tools.ts` — `repo_map`, `find_callers`, `read_symbol`, `semantic_search`, `lsp_diagnostics`.
  - `lib/chat/tools/web-tools.ts` — `web_search`, `scrape_url`, `deep_research`, `preview_web`, `generate_image`.
  - `lib/chat/tools/desktop-tools.ts` — `control_app`, `inspect_app_ui`, `capture_screenshot`, `mouse_sequence`.
  - `lib/chat/tools/agent-tools.ts` — `update_plan`, `present_plan`, `ask_user`, `spawn_subagents`, `read_skill`, `present_ui_references`, `mcp__*` dispatch.

- **Sub-gelombang 6C — Agent Loop, Guards & Verification Gate:**
  - `lib/chat/turn-guards.ts` — wiring `ToolLoopBreaker`, `SemanticStuckDetector`, `VerifyRetryBudgetTracker`, `FileReadDedupCache`, history compaction.
  - `lib/chat/stream-consumer.ts` — konsumsi OpenAI/ACP/CLI stream chunks, XML fallback tool-call parser, live-update extractor.
  - `lib/chat/verification-gate.ts` — post-edit auto-verification (`tsc`/`lint`/targeted tests), phantom file path check, passive deferral auto-follow-through.
  - `lib/chat/turn-orchestrator.ts` — orchestrator utama `runChatTurn(...)` + persistence ke SQLite & rolling `SESSION.md`.

### 7.4 Test & Guardrail Phase 6
- Tambahkan unit test Vitest di `tests/chat/`: `sse-emitter.test.ts`, `tool-registry.test.ts`, `system-prompt-builder.test.ts`, `turn-guards.test.ts`, `stream-consumer.test.ts`.
- Tambahkan `"lib/chat/**/*.ts"` (kecuali jika `tool-definitions.ts` dipecah sekalian ke `lib/chat/definitions/*`) dan `"app/api/chat/route.ts"` ke `eslint.config.mjs`.
- Wajib lulus: `npm run lint`, `npx tsc --noEmit`, `npm run test:unit`, `npm test` (71/71), `npm run test:optimizer` (28/28), `npm run eval:initiative` (15/15), `npm run build`, dan 0 circular imports.

---

## 8. Blueprint Lengkap Phase 7 — Test & Eval Scripts + Backlog Opsional

### 8.1 Phase 7 Utama (`scripts/`)
- **`scripts/verify-core.ts` (`6,849` log LOC, 71 suite):**
  - Migrasi bertahap suite-suite domain yang berdiri sendiri ke `tests/` (Vitest) per kategori: `tests/security/`, `tests/memory/`, `tests/stream-guard/`, `tests/prompt-queue/`, `tests/token-optimizer/`, `tests/mcp/`.
  - Pertahankan `npm test` tetap 100% hijau di setiap langkah (atau delegasikan suite yang sudah dimigrasi agar tidak ada duplikasi dan tidak ada penurunan coverage).
- **`scripts/eval-arena.ts` (`3,262` log LOC) & `scripts/eval-swebench.ts` (`1,589` log LOC):**
  - Pisahkan dataset/task cases (`scripts/eval/arena-cases.ts`, `scripts/eval/swebench-cases.ts`), runner, dan scoring/reporter.

### 8.2 Backlog Opsional File Besar Lainnya (Jika User Meminta Setelah Phase 4–7)
File-file >1.500 logical LOC yang tersisa di luar Phase 4–7:
1. `components/app/explore-pane.tsx` (`2,749` log LOC) → `components/app/explore/*`
2. `components/app/providers-section.tsx` (`2,434` log LOC) → `components/app/providers/*`
3. `lib/web-tools.ts` (`2,396` log LOC) → `lib/web/*`
4. `lib/cli-provider-compat.ts` (`2,146` log LOC) → `lib/cli-providers/*` (ACP daemon, Codex Desktop exec, Claude/Gemini CLI adapters)
5. `components/ui/tool-call-timeline.tsx` (`1,894` log LOC)
6. `lib/chat/tool-definitions.ts` telah dipisah ke `lib/chat/definitions/*` pada kandidat v0.15.0.
7. `lib/subagents.ts` (`1,639` log LOC) → `lib/subagents/*`
8. `components/app/gateways-section.tsx` (`1,610` log LOC)
9. `components/ui/markdown.tsx` (`1,600` log LOC)
10. `lib/cloud-providers.ts` (`1,488` log LOC)

---

## 9. Perintah Verifikasi Standar (Windows PowerShell 5.1)

Jalankan blok ini di akhir setiap phase (semua kode keluar wajib `0` dan ESLint wajib `0 errors, 0 warnings`):

```powershell
npm run lint ; $e1=$LASTEXITCODE
npx tsc --noEmit ; $e2=$LASTEXITCODE
npm run test:unit ; $e3=$LASTEXITCODE
npm test ; $e4=$LASTEXITCODE
npm run test:optimizer ; $e5=$LASTEXITCODE
npm run eval:initiative ; $e6=$LASTEXITCODE
npm run build ; $e7=$LASTEXITCODE
if (Test-Path ".vitest") { Remove-Item -Recurse -Force ".vitest" }
Write-Output "GATES: LINT=$e1 TSC=$e2 UNIT=$e3 CORE=$e4 OPT=$e5 INIT=$e6 BUILD=$e7"
```

### Cek Circular Imports (Tanpa Dependensi Tambahan)
Gunakan script ringan Node untuk memastikan `CIRCULAR_CYCLES: 0` di semua `app/`, `components/`, dan `lib/` (DFS 3-warna pada `import ... from "@/..."` dan relative imports).

### Perintah Release Desktop (Hanya Jika User Meminta Secara Eksplisit)
1. Sinkronkan versi di `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, dan entri `bitter-ai` di `src-tauri/Cargo.lock`.
2. Build installer: `npm run tauri:build` → menghasilkan `src-tauri/target/release/bundle/nsis/Bitter AI_<ver>_x64-setup.exe`.
3. Commit + tag `v<ver>` + push `origin main` + `origin v<ver>` (PASTIKAN `.agents/skills/*` tidak ikut ter-stage!).
4. Publish: `gh release create v<ver> "src-tauri\target\release\bundle\nsis\Bitter AI_<ver>_x64-setup.exe" --title "..." --notes-file ...`
5. Install lokal: stop `bitter-ai`, jalankan installer dengan `/S`, verifikasi versi di `%LOCALAPPDATA%\Bitter AI\bitter-ai.exe`.

---

## 10. Template Prompt Untuk Agent Baru (Langsung Copy-Paste)

User cukup paste prompt berikut ke agent baru:

```text
Baca docs/REFACTORING_HANDOFF.md, docs/ARCHITECTURE.md, dan docs/REFACTORING_PROGRESS.md terlebih dahulu.
Roadmap utama Phase 0–7 sudah selesai. Bagian 8.2 mencatat backlog opsional untuk pekerjaan lanjutan yang diminta user.
- Behavior-preserving 100%, jaga React.memo / useMemo / 60fps scroll & streaming, 0 circular imports.
- Tulis characterization tests (Vitest + RTL) sebelum & sesudah ekstraksi.
- Perluas guardrail eslint.config.mjs dan pastikan 0 errors, 0 warnings.
- Update docs/ARCHITECTURE.md & docs/REFACTORING_PROGRESS.md setelah semua gate (lint, tsc, test:unit, npm test 71/71, test:optimizer, eval:initiative, npm run build) lulus hijau.
- Jangan sentuh .agents/skills/* dan jangan commit/push/release sebelum saya minta.
```
