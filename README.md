<div align="center">

<img src="./docs/assets/bitter-logo.png" alt="Bitter AI" width="68" />

# Bitter AI

Autonomous AI coding desktop agent for Windows, built with Next.js 15, TypeScript, and Tauri v2.

[![Release](https://img.shields.io/github/v/release/brbrpatapimm/bitter-ai?style=flat-square&color=111114&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-111114?style=flat-square&labelColor=26262b)](https://github.com/brbrpatapimm/bitter-ai/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/brbrpatapimm/bitter-ai/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/brbrpatapimm/bitter-ai/actions)

[Download](https://github.com/brbrpatapimm/bitter-ai/releases/latest) · [Changelog](./CHANGELOG.md) · [Issues](https://github.com/brbrpatapimm/bitter-ai/issues)

</div>

---

## Core Architecture

- **Checkpointed Editing & Undo:** Atomic file writes with SHA verification, conflict detection, and rollback checkpoints.
- **Code Intelligence & Multi-Language LSP:** Incremental SQLite code graph (`lib/code-graph/`), TypeScript Language Service, and stdio LSP presets for Python (`basedpyright-langserver`, `pyright-langserver`, `ruff`), Rust (`rust-analyzer`), and Go (`gopls`).
- **Safety & Harness Guards:** Mode-aware loop guards, 3-zone prefix-cache prompt builder, swallowed-error telemetry (`/api/doctor`), T1–T4 tool risk tiers with taint tracking, and candidate-gated auto-distilled skills.
- **Multi-Agent & Routing:** Parallel sub-agents with provider concurrency caps, worktree-isolated patch tournaments, and flexible multi-provider routing (native JSON default, XML bridge for CLI daemons).

## Quick Development

```powershell
npm ci
npm run dev
```

## Verification & Eval Gates

```powershell
npm run lint
npx next typegen; npx tsc --noEmit
npm test                    # Core suite + static guards (bare catches, @ts-ignore, layer boundaries)
npm run test:unit           # Full Vitest unit & integration suite
npm run eval:arena          # 90 deterministic harness scenarios
npm run test:optimizer      # 28 token-optimizer profile scenarios
npm run eval:initiative     # 15 initiative & prompt-hygiene checks
npm run build:sdk
npm run build:cli
```

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [Harness Contributing Guide](./docs/CONTRIBUTING_HARNESS.md)
- [Privacy & Data Flow](./docs/PRIVACY-DATA-FLOW.md)
- [Troubleshooting](./docs/TROUBLESHOOTING.md)
- [Contributing](./CONTRIBUTING.md)
- [Security](./SECURITY.md)
- [Benchmarks](./docs/benchmarks/v0.15.0-comparison.md)
- [License](./LICENSE)
