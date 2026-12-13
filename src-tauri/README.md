# `src-tauri/` — Native Rust Tauri v2 Desktop Host

- `src/main.rs` — 2-window single-splash lifecycle (`splash` + hidden `main`), embedded Node & FreeLLMAPI gateway supervision, Windows Job Object cleanup, and native window controls.
- `dist-splash/` — Frameless transparent `396×200` Ronin Kasa compact splash (`364×168` card) with synchronized 37° blade-split workspace handoff.
- `tauri.conf.json` & `nsis/` — Windows x64 NSIS installer configuration and hooks.
