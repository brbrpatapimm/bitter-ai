# Contributing to the Bitter AI Harness

This guide captures the engineering invariants enforced across the core agent harness (`lib/chat/`, `lib/guards/`, `lib/permissions/`, `lib/metrics/`, `lib/subagents/`).

## 1. Layer Boundaries

Keep dependencies flowing inward:
- **Core harness** (`lib/chat/`, `lib/guards/`, `lib/permissions/`, `lib/metrics/`) must **not** import UI or visual studio modules (`lib/visual-flow`, `components/`).
- Enforced automatically by `scripts/verify-core.ts`.

## 2. Static Hygiene Guards

Every PR must pass:
- **Zero bare empty `catch {}` blocks** in TypeScript runtime code (`lib/` and `app/`). Handle explicitly, return an expected-error check (`isExpectedFsError`), or record via `reportSwallowedError(subsystem, op, err)`.
- **Zero `@ts-ignore` directives** in `lib/` and `app/`.
- **Zero explicit `any`** in new modules.
- Modules exceeding 600 LOC emit a non-blocking warning from `scripts/verify-core.ts` and should be split when modified.

## 3. Prompt & Tool Discipline

- Maintain the **3-zone prompt layout** in `lib/chat/system-prompt-builder.ts` (Static Prefix → Session-Stable → Turn-Volatile Tail) to preserve KV prefix caching.
- Keep core system prompt under **2,900 chars** (`eval:initiative` `IQ-01`).
- Route API providers to **native JSON tool calling**; restrict XML bridge to CLI daemons (`lib/providers/capabilities.ts`).
- External web/scrape content marks a turn **tainted**; guard `T3`/`T4` tool calls with sandbox isolation or explicit user approval (`lib/permissions/policy.ts`).

## 4. Required Verification

Before opening or merging a PR:

```powershell
npx eslint <changed-files>
npx next typegen; npx tsc --noEmit
npm test
npm run eval:arena
npm run test:optimizer
npm run eval:initiative
```
