# Security Policy

## Supported Versions

Only the latest release on the `main` branch receives security fixes.

## Reporting a Vulnerability

> **Pending owner setup:** Please configure GitHub Private Vulnerability Reporting (or add a verified private contact channel) before public release. Do not post exploit details, real credentials, or private workspace contents in public issues.

When submitting a private report, include:
- Bitter AI version or commit SHA
- OS and Node.js version
- Minimal reproduction steps using synthetic data
- Expected vs actual behavior
- Sanitized logs only (remove API keys, bearer tokens, emails, and private paths)

## Built-in Defensive Practices

- Secret redaction masks API keys, JWTs, bearer tokens, and database credentials in logs, traces, memory writes, and exports.
- CI runs with read-only repository permissions and never exposes signing or production provider secrets to pull requests.
