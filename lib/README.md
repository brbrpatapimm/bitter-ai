# `lib/` — Autonomous SWE Engine, Memory & Routing Core

- **Execution & Guardrails:** `bitter-guards.ts`, `swe-diagnostics.ts`, `context-compactor.ts`, `tool-loop-breaker.ts` — loop/stuck detection, read & web research caps, and two-tier context compaction.
- **Code Intelligence:** `code-graph.ts`, `semantic-code-search.ts`, `lsp-engine.ts` — incremental SQLite AST symbol graph, hybrid semantic + AST RRF search, and persistent LSP diagnostics.
- **Memory & Checkpoints:** `memory-index.ts`, `bitter-memory.ts`, `checkpoints.ts` — SQLite WAL/FTS5 episodic memory, skill distillation, and file rollback.
- **Providers & Bridge:** `models.ts`, `acp-bridge.ts`, `local-llm.ts`, `secret-crypto.ts` — multi-provider failover, local LLM hub, DPAPI encryption, and Antigravity ACP integration.
