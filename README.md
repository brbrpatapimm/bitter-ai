# Bitter AI

1. Salin `.env.example` ke `.env.local` dan isi env Supabase + FreeLLMAPI (`SUPABASE_SERVICE_ROLE_KEY` diperlukan untuk CLI token).
2. `npm install && npm run dev` — buka `http://localhost:3000`.
3. CLI: `npm --prefix packages/cli install && npm --prefix packages/cli run build && node packages/cli/dist/index.js --help`.
4. Desktop (opsional): `npx tauri dev` di root proyek dengan Rust toolchain terpasang.
