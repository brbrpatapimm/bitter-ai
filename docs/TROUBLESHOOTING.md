# Troubleshooting

Common issues and quick checks when running Bitter AI locally.

## Environment & Login

- **Missing `.env.local`:** Copy `.env.example` to `.env.local`. Never commit `.env.local`.
- **Auth errors (401):** Verify `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` match your test Supabase project. Keep `SUPABASE_SERVICE_ROLE_KEY` optional unless issuing server-side CLI tokens.
- **Official Supabase schema:** Export and verify the authoritative migration SQL from the project owner before provisioning a brand-new database.

## Ports & Gateway

- **Port `3000` or `3001` already in use:** Stop the old process using the port or configure an alternate `FREELLMAPI_BASE_URL` in `.env.local`.
- **Embedded gateway unavailable:** Check that FreeLLMAPI responds on `http://127.0.0.1:3001/health` (or configure an OpenAI-compatible custom endpoint in Settings → Models & Gateways).

## SQLite (`node:sqlite`)

- **Memory / code graph unavailable:** Confirm your Node.js runtime includes built-in `node:sqlite` (CI tests on Node `26`).
- **Database locked (`SQLITE_BUSY`):** Close duplicate local server instances pointing to the same `BITTER_DATA_DIR`, then retry.

## Testing & Builds

- **Playwright Chromium missing:** Run `npm exec -- playwright install chromium --only-shell`.
- **Core suite fails on missing CLI build:** Run `npm --prefix packages/cli ci` followed by `npm run build:cli` before `npm test`.
- **Avoid running `npm run build` and `npm run test:e2e` concurrently in the same checkout:** Both touch `.next/`. Run them sequentially or in separate worktrees.
- **Desktop Rust check fails:** Confirm Rust toolchain (`cargo`) is installed and run `cargo check --locked --manifest-path src-tauri/Cargo.toml`.

## Resetting Local State Safely

- Workspace memory and indexes live under `~/.bitter-ai` (or `$BITTER_DATA_DIR` if overridden). Back up any notes you want to keep before deleting local cache directories.
