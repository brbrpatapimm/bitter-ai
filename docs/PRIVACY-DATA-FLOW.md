# Privacy & Data Flow Overview

## Data Stored Locally
- Workspace checkpoints, diffs, and conflict backups (scoped per workspace, retained up to 30 days / 15 normal checkpoints / 100 MiB target quota).
- Conversation cache, prompt queue state, MCP server configuration, and permission audit metadata (no full file contents or raw tokens).
- Provider API keys stored using encrypted local storage when configured.

## Data Stored in Supabase (Optional Account Sync)
- User authentication identity, conversation metadata/messages, and CLI token hashes (never raw CLI tokens).

## Data Sent to External LLM Providers
- Only the active prompt, selected attachments, and relevant tool results required to complete the turn.
- Secret redaction masks API keys, bearer tokens, JWTs, private keys, and database credentials before logs, traces, error messages, and exported reports.

## Opt-Out & Controls
- **Screen Monitor**: disabled by default; screen activity tool access is blocked unless Screen Monitor is explicitly enabled or `/control-device` is authorized.
- **Control PC**: locked outside `/control-device` and revocable at any time.
- **Local-only Privacy Mode**: blocks web search/external fetch tools during the turn.
- **Live Benchmarks**: blocked unless explicitly authorized with `--allow-live` and bounded budgets.
