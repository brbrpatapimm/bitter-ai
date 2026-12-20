# Contributing to Bitter AI

Thank you for contributing. Follow the workflow and checks below before opening a Pull Request.

## Prerequisites

- **CI runtime:** Node.js `26` (Windows x64 runner)
- **Local tools:** npm, Git
- **Desktop crate (optional):** Rust toolchain (`cargo`) for `src-tauri/`
- **Browser E2E (optional):** Playwright Chromium (`npm exec -- playwright install chromium --only-shell`)
- **Note on SQLite:** Episodic memory, AST code graph, and semantic search use built-in `node:sqlite`. Without it, those features degrade gracefully.

## Setup from a Clean Clone

```powershell
git clone https://github.com/brbrpatapimm/bitter-ai.git
cd bitter-ai
Copy-Item .env.example .env.local
npm ci
npm --prefix packages/cli ci
npm run build:cli
```

Fill in `.env.local` only with test/local values. Never commit secrets or `.env.local`.

## Common Commands

| Purpose | Command |
|---|---|
| Dev server | `npm run dev` |
| Lint | `npm run lint` |
| Route types + TypeScript | `npm exec -- next typegen; npm exec -- tsc --noEmit` |
| Unit & UI tests | `npm run test:unit` |
| Core regression suite | `npm test` |
| Browser E2E (simulated server) | `npm run test:e2e` |
| Token optimizer checks | `npm run test:optimizer` |
| Eval dry-run (offline) | `npm run eval:swebench -- --dry-run` |
| SDK build | `npm run build:sdk` |
| Production web build | `npm run build` |
| Rust desktop check | `cargo check --locked --manifest-path src-tauri/Cargo.toml` |

## Testing Rules

- Use temporary directories (`os.tmpdir()`), synthetic tokens, and disposable Git repos for file/Git/DB tests.
- Never modify real user data or weaken assertions to make CI pass.
- Do not run paid live provider benchmarks inside PR checks.

## Pull Request Workflow

1. Create a focused branch from `main` (e.g., `fix/...`, `feat/...`, `test/...`, `chore/...`).
2. Keep changes scoped to the task and run relevant local checks.
3. Use short Conventional Commit messages in English.
4. Open a PR targeting `main` and wait for all GitHub CI jobs (`verify`, `build`, `rust-check`) to pass before merging.
