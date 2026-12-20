/**
 * Shared secret masking & redaction utilities (safe for both server and client bundles).
 * Ensures raw API keys or tokens never appear in UI labels, step rows, logs, or error messages.
 */

export function maskApiKey(apiKey: string): string {
  const clean = (apiKey || "").trim();
  if (!clean) return "";
  if (clean.length <= 4) return "••••";
  return `••••${clean.slice(-4)}`;
}

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const DB_URL_PASSWORD_RE =
  /((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss):\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;

const KNOWN_KEY_TOKEN_RE =
  /\b(?:sk-[a-zA-Z0-9._-]{8,}|gsk_[a-zA-Z0-9._-]{8,}|csk_[a-zA-Z0-9._-]{8,}|nvapi-[a-zA-Z0-9._-]{8,}|AIza[a-zA-Z0-9._-]{16,}|hf_[a-zA-Z0-9._-]{8,}|ghp_[a-zA-Z0-9._-]{8,}|github_pat_[a-zA-Z0-9._-]{8,}|xai-[a-zA-Z0-9._-]{8,}|sk-or-v1-[a-zA-Z0-9._-]{8,}|mcmcp_[a-zA-Z0-9._-]{8,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

// Matches any `Bearer <token>` regardless of header syntax (HTTP colon, PowerShell `=`, JSON, curl)
const BEARER_TOKEN_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{10,})/gi;

const INLINE_ASSIGNMENT_RE =
  /((?:\$?['"]?(?:api_?key|auth_?token|access_?token|refresh_?token|client_?secret|private_?key|password|passwd|secret|token|key)['"]?)\s*[:=]\s*['"]?)([a-zA-Z0-9._~+/=-]{8,})(['"]?)/gi;

export function redactSecrets(
  text: string,
  extraSecrets?: Iterable<string>
): string {
  if (!text) return "";
  let out = text;

  if (extraSecrets) {
    for (const raw of extraSecrets) {
      const secret = (raw || "").trim();
      if (secret.length < 6) continue;
      if (out.includes(secret)) {
        out = out.split(secret).join(maskApiKey(secret));
      }
    }
  }

  out = out.replace(PEM_PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]");
  out = out.replace(
    DB_URL_PASSWORD_RE,
    (_m, prefix: string, pass: string, suffix: string) => `${prefix}${maskApiKey(pass)}${suffix}`
  );

  out = out.replace(BEARER_TOKEN_RE, (_m, prefix: string, token: string) => {
    return `${prefix}${maskApiKey(token)}`;
  });

  out = out.replace(
    INLINE_ASSIGNMENT_RE,
    (_m, prefix: string, value: string, suffix: string) => {
      return `${prefix}${maskApiKey(value)}${suffix}`;
    }
  );

  out = out.replace(KNOWN_KEY_TOKEN_RE, (match) => maskApiKey(match));

  return out;
}
