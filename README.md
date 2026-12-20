<div align="center">

<img src="./Bitter%20Logo.png" alt="Bitter AI" width="76" />

# Bitter AI

**Autonomous AI coding desktop agent for Windows — built with Next.js 15, TypeScript, and Tauri v2.**

[![Release](https://img.shields.io/github/v/release/brbrpatapimm/bitter-ai?style=flat-square&color=111114&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-111114?style=flat-square&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![Stack](https://img.shields.io/badge/stack-Next.js%2015%20%C2%B7%20Tauri%20v2%20%C2%B7%20Rust-111114?style=flat-square&labelColor=26262b)](#architecture)
[![CI](https://img.shields.io/github/actions/workflow/status/brbrpatapimm/bitter-ai/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/brbrpatapimm/bitter-ai/actions)

[Download Latest Installer](https://github.com/brbrpatapimm/bitter-ai/releases/latest) · [Changelog](./CHANGELOG.md) · [Issues](https://github.com/brbrpatapimm/bitter-ai/issues)

</div>

---

## Overview

**Bitter AI** is a standalone desktop AI software engineering workspace built for sustained multi-step coding sessions and large repositories. It combines a native Rust/Tauri v2 shell and embedded standalone Node runtime with an AST-indexed code graph, SQLite FTS5 memory, Model Context Protocol (MCP) tooling, multi-agent workflows, and flexible multi-provider routing (embedded FreeLLMAPI gateway, Antigravity ACP, cloud APIs, and custom OpenAI-compatible endpoints).

---

## Key Capabilities

| Area | Highlights |
| :--- | :--- |
| **Autonomous SWE Engine** | Hash-anchored surgical `edit_file` patching, persistent LSP diagnostics, incremental SQLite AST symbol graph, hybrid semantic + AST RRF search, Git-worktree multi-model tournament solver, and adversarial diff review. |
| **Multi-Agent Hub** | Staged pipelines (`Implement → Independent Review → Auto-Fix → Verify Gate → Approve & Merge`) in isolated Git worktrees with board tasks, health metrics, and per-run model selection. |
| **Long-Session Stability** | Two-tier context compaction, per-file read and web research caps, `SemanticStuckDetector` and loop breaker, mid-stream idle watchdog, and failover circuit-breaker across providers. |
| **Persistent Memory & Rewind** | SQLite WAL + FTS5 episodic memory, operational skill distillation, Prompt Queue, file checkpoints, and **Undo to this point** (chat rewind, ACP session reset, prompt restore, and file rollback). |
| **Multi-Provider Routing** | Embedded FreeLLMAPI router (`:3001`), Antigravity ACP pool, cloud providers, and custom OpenAI/Anthropic-compatible endpoints (plus optional self-hosted connectors like Ollama/LM Studio/vLLM if you run them separately). |
| **MCP, Research & Desktop** | Built-in MCP client/host, parallel specialist sub-agents, web search & page extraction, dual-pass PDF OCR, and Windows terminal/desktop automation. |
| **Native Desktop Shell** | Tauri v2 frameless 2-window single-splash architecture with compact boot transition and zero external Node/runtime dependencies for end users. |

---

## Architecture

Modular codebase with **0 files over 500 logical LOC** and **0 circular dependencies** across `805` source files:

```text
bitter-ai/
├── app/                 # Next.js 15 App Router UI (/app, /login) & local/agent API routes
├── components/          # Workspace shell, Agent Hub, chat pane, diff proposals, Monaco & xterm UI
├── hooks/               # Client React hooks for streaming, shortcuts, and responsive state
├── lib/                 # Agent runtime, AST code graph, LSP engine, SQLite memory, guards & ACP bridge
├── packages/
│   ├── cli/             # Bitter AI terminal CLI
│   └── sdk/             # TypeScript SDK for programmatic agent & conversation control
├── public/              # Brand assets & splash keyframes
├── scripts/             # Verification suite, Arena & Mini SWE-bench harnesses, desktop bundler & updater
├── src-tauri/           # Rust Tauri v2 host, splash lifecycle, NSIS installer & embedded runtimes
└── tests/               # Vitest unit/UI suites, core regression suite & Playwright E2E tests
```

---

## Quick Start

### Option 1 — Windows Desktop Installer (Recommended)

Download the latest **Windows x64 installer** from [GitHub Releases](https://github.com/brbrpatapimm/bitter-ai/releases/latest) and run the installer. The desktop bundle includes its own standalone Node runtime and embedded FreeLLMAPI gateway — no separate setup required.

### Option 2 — Local Development

**Prerequisites:** Node.js `26` (tested in CI; `>= 20` minimum unverified for `node:sqlite`), npm, Git, and (optional for desktop builds) the [Rust toolchain](https://rustup.rs/).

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

The benchmark procedure and release comparison are recorded in [Benchmark baseline and comparison](./docs/benchmarks/v0.15.0-comparison.md). CI runs lint, TypeScript, Vitest, the core suite, Chromium E2E tests, isolated production web/SDK builds, and a Rust desktop crate check on every push and pull request.

| Gate | Command | Scope |
| :--- | :--- | :--- |
| TypeScript & Lint | `npx tsc --noEmit && npm run lint` | Strict types & ESLint (0 errors required) |
| Unit & UI Tests | `npm run test:unit` | Vitest suites including Stage 01–12 regressions & split eval fixtures |
| Core Suite | `npm test` | Core invariants, security, memory, and runtime checks |
| E2E (Chromium) | `npm run test:e2e` | Streaming, Prompt Queue, Undo, Turn Outcome & Tournament flows |
| Production & SDK Build | `npm run build && npm run build:sdk` | Isolated CI job (separate from E2E `.next` writes) |
| Desktop Rust Check | `cargo check --locked --manifest-path src-tauri/Cargo.toml` | Compiles Tauri host without signing or publishing |
| Local Mini SWE-bench | `npm run eval:swebench -- --dry-run` | 100 synthetic fixtures (offline readiness only) |

## Documentation & Pending Owner Decisions

- [Architecture](./docs/ARCHITECTURE.md) · [Privacy & Data Flow](./docs/PRIVACY-DATA-FLOW.md) · [Troubleshooting](./docs/TROUBLESHOOTING.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)
- **Pending owner decisions before public v1.0 release:** choose a `LICENSE` file, confirm the private vulnerability reporting channel in `SECURITY.md`, export the official Supabase schema migration SQL, and configure Windows code-signing / clean-VM installer smoke testing for releases.

---

## Release History

See [CHANGELOG.md](./CHANGELOG.md) for release notes and the available historical entries.
