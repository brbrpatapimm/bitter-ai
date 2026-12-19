<div align="center">

<img src="./Bitter%20Logo.png" alt="Bitter AI" width="76" />

# Bitter AI

**Local-first autonomous AI coding desktop agent for Windows — built with Next.js 15, TypeScript, and Tauri v2.**

[![Release](https://img.shields.io/github/v/release/brbrpatapimm/bitter-ai?style=flat-square&color=111114&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-111114?style=flat-square&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![Stack](https://img.shields.io/badge/stack-Next.js%2015%20%C2%B7%20Tauri%20v2%20%C2%B7%20Rust-111114?style=flat-square&labelColor=26262b)](#architecture)
[![Arena Eval](https://img.shields.io/badge/arena%20eval-90%2F90%20(100%25)-16a34a?style=flat-square&labelColor=26262b)](#evaluation--verification)
[![Initiative Eval](https://img.shields.io/badge/initiative%20eval-15%2F15%20(100%25)-16a34a?style=flat-square&labelColor=26262b)](#evaluation--verification)

[Download Latest Installer](https://github.com/brbrpatapimm/bitter-ai/releases/latest) · [Changelog](./CHANGELOG.md) · [Issues](https://github.com/brbrpatapimm/bitter-ai/issues)

</div>

---

## Overview

**Bitter AI** is a standalone desktop AI software engineering workspace designed for sustained multi-step coding sessions, large repositories, and full local privacy. It pairs a native Rust/Tauri v2 shell and an embedded standalone Node runtime with an AST-indexed code graph, SQLite FTS5 episodic memory, Model Context Protocol (MCP) tooling, and multi-provider routing (local offline LLMs, embedded FreeLLMAPI gateway, Antigravity ACP, and custom OpenAI-compatible endpoints).

---

## Key Capabilities

| Area | Highlights |
| :--- | :--- |
| **Autonomous SWE Engine** | Hash-anchored surgical `edit_file` patching, persistent LSP diagnostics, incremental SQLite AST symbol graph (built for 15k+ file monorepos), hybrid semantic + AST RRF search, Git-worktree multi-model tournament solver, and cross-family adversarial diff critic. |
| **Long-Session Stability** | Anti-thrash two-tier context compaction, per-file read & web research caps, `SemanticStuckDetector` & loop breaker, mid-stream idle watchdog, and failover circuit-breaker across providers. |
| **Persistent Memory & Rewind** | SQLite WAL + FTS5 episodic memory, closed-loop operational skill distillation, file checkpoints, and **Undo to this point** (chat rewind, ACP session reset, prompt restore, and checkpoint rollback). |
| **Local LLMs & Multi-Provider** | Embedded FreeLLMAPI router (`:3001`), Ollama / LM Studio / vLLM / custom OpenAI-compatible endpoints (including uncensored custom/paid models), explicit-model protection, and Antigravity ACP pool. |
| **MCP, Sub-Agents & Research** | Built-in MCP client/host, parallel specialist sub-agents (`fast-scout`, `stateful`, `worktree`), keyless web search & page extraction, dual-pass PDF OCR, and Windows terminal/desktop automation. |
| **Native Desktop Shell** | Tauri v2 frameless 2-window single-splash architecture with compact `364×168` Ronin Kasa *Hekireki Issen* 37° blade-split boot transition, zero-skeleton reveal, and zero external Node/runtime dependencies for end users. |

---

## Architecture

```text
bitter-ai/
├── app/                 # Next.js 15 App Router UI (/app, /login) & 40+ local/agent API routes
├── components/          # Workspace shell, chat pane, diff proposals, Monaco editor, xterm & splash UI
├── hooks/               # Client React hooks for streaming, shortcuts, and responsive state
├── lib/                 # Agent runtime, AST code graph, LSP engine, SQLite FTS5 memory, guards & ACP bridge
├── packages/
│   ├── cli/             # Bitter AI terminal CLI
│   └── sdk/             # TypeScript SDK for programmatic agent & conversation control
├── public/              # Brand assets & optimized desktop/web splash keyframes
├── scripts/             # Verification suite, Arena & Mini SWE-bench harnesses, desktop bundler & self-updater
├── src-tauri/           # Rust Tauri v2 host, 2-window splash lifecycle, NSIS installer & embedded runtimes
└── .agents/             # Workspace agent skill packs & workflow rules
```

---

## Quick Start

### Option 1 — Windows Desktop Installer (Recommended)

Download the latest **Windows x64 installer** from [GitHub Releases](https://github.com/brbrpatapimm/bitter-ai/releases/latest) and run the installer. The desktop bundle includes its own standalone Node runtime and embedded FreeLLMAPI gateway — no separate setup required.

### Option 2 — Local Development

**Prerequisites:** Node.js `>= 20`, npm, and (optional for desktop builds) the [Rust toolchain](https://rustup.rs/).

```bash
# 1. Clone and configure environment
git clone https://github.com/brbrpatapimm/bitter-ai.git
cd bitter-ai
cp .env.example .env.local

# 2. Install dependencies and start the web workspace
npm install
npm run dev
# Open http://localhost:3000
```

### Option 3 — Tauri Desktop Dev & Production Build

```bash
# Run desktop app in development mode
npm run tauri:dev

# Build standalone Windows NSIS installer (.exe)
npm run tauri:build
```

### CLI & SDK

```bash
# Build and run the CLI
npm --prefix packages/cli install
npm --prefix packages/cli run build
node packages/cli/dist/index.js --help

# Build the TypeScript SDK
npm run build:sdk
```

---

## Evaluation & Verification

The benchmark procedure and release comparison are recorded in [Benchmark baseline and comparison](./docs/benchmarks/v0.15.0-comparison.md). CI runs lint, TypeScript, Vitest, the core suite, and the Chromium streaming and prompt queue test on every push and pull request.

Bitter AI ships with deterministic local verification harnesses covering core unit invariants, routing/guardrail hardening, SWE-bench fixtures, and autonomous initiative:

| Gate | Command | Verified Result |
| :--- | :--- | :--- |
| TypeScript & Lint | `npx tsc --noEmit && npm run lint` | `0` errors / `0` issues |
| Rust Host Check | `cargo check --manifest-path src-tauri/Cargo.toml` | `0` errors |
| Core Unit Suite | `npm test` | **42/42 passing** |
| Arena Hardening Eval | `npm run eval:arena` | **90/90 (100%)** |
| Local Mini SWE-bench | `npm run eval:swebench -- --dry-run` | **6/6 fixtures verified** |
| Initiative & IQ Harness | `npm run eval:initiative` | **15/15 (100%)** |

---

## Release History

See [CHANGELOG.md](./CHANGELOG.md) for the complete version-by-version breakdown from `v0.1.0` through `v0.4.2`.
