export interface CommandCheckResult {
  allowed: boolean;
  reason?: string;
}

const ALLOWLIST = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "find",
  "echo",
  "pwd",
  "node",
  "help",
]);

const DENYLIST_BINARIES = new Set([
  "rm",
  "rmdir",
  "del",
  "erase",
  "mv",
  "cp",
  "chmod",
  "chown",
  "sudo",
  "su",
  "curl",
  "wget",
  "ssh",
  "scp",
  "nc",
  "bash",
  "sh",
  "zsh",
  "powershell",
  "pwsh",
  "cmd",
  "python",
  "python3",
  "env",
  "export",
  "printenv",
  "kill",
  "pkill",
]);

const FORBIDDEN_METACHARS = /[;&|`$<>\\]/;

export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current) tokens.push(current);
  return tokens;
}

export function evaluateCommandPolicy(rawCommand: string): CommandCheckResult {
  const command = rawCommand.trim();
  if (!command) {
    return { allowed: false, reason: "Command is empty." };
  }

  if (FORBIDDEN_METACHARS.test(command)) {
    return {
      allowed: false,
      reason: "Shell operators (;, &&, |, `, $, >, <) are blocked in cloud sandbox.",
    };
  }

  const tokens = tokenizeCommand(command);
  if (tokens.length === 0) {
    return { allowed: false, reason: "Invalid command." };
  }

  const bin = tokens[0].toLowerCase();
  if (DENYLIST_BINARIES.has(bin)) {
    return { allowed: false, reason: `Command '${bin}' is on the denylist.` };
  }

  if (!ALLOWLIST.has(bin)) {
    return {
      allowed: false,
      reason: `Command '${bin}' is not on the allowlist (${Array.from(ALLOWLIST).join(", ")}).`,
    };
  }

  return { allowed: true };
}

// Command position anchor: start of input or right after a shell separator (;, &&, ||, |, newline).
// Prevents false positives on PowerShell cmdlets like Format-Table, Format-List, -Format, or string literals.
const CMD_START = String.raw`(?:^|[;&|\r\n]\s*)`;

const LOCAL_DENY_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: new RegExp(
      `${CMD_START}(?:format(?:\\.com)?\\s+[a-z]:|format-volume\\b|diskpart\\b|bcdedit\\b|cipher\\s+/w\\b)`,
      "i"
    ),
    reason: "Disk format/partition command is blocked.",
  },
  {
    re: new RegExp(
      `${CMD_START}(?:shutdown(?:\\.exe)?\\s+[^;&|\\r\\n]*[/-][sr]\\b|restart-computer\\b|stop-computer\\b)`,
      "i"
    ),
    reason: "OS shutdown/restart command is blocked.",
  },
  {
    re: new RegExp(
      `${CMD_START}rm\\s+(?:[^;&|\\r\\n]*-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r|recurse)\\b[^;&|\\r\\n]*\\s['"]?(?:/|\\\\|[a-z]:[/\\\\]?\\*?)['"]?|['"]?(?:/|\\\\|[a-z]:[/\\\\]?\\*?)['"]?\\s+[^;&|\\r\\n]*-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r|recurse)\\b)`,
      "i"
    ),
    reason: "Root/drive deletion command is blocked.",
  },
  {
    re: new RegExp(
      `${CMD_START}(?:del|erase|rd|rmdir)\\s+(?:[^;&|\\r\\n]*/[sq][^;&|\\r\\n]*\\s['"]?[a-z]:[/\\\\]\\*?['"]?|['"]?[a-z]:[/\\\\]\\*?['"]?\\s+[^;&|\\r\\n]*/[sq])`,
      "i"
    ),
    reason: "Forced drive root deletion is blocked.",
  },
  {
    re: new RegExp(
      `${CMD_START}(?:remove-item|ri)\\s+(?:[^;&|\\r\\n]*-(?:recurse|r)\\b[^;&|\\r\\n]*\\s['"]?[a-z]:[/\\\\]\\*?['"]?|['"]?[a-z]:[/\\\\]\\*?['"]?\\s+[^;&|\\r\\n]*-(?:recurse|r)\\b)`,
      "i"
    ),
    reason: "Recursive drive root deletion is blocked.",
  },
];

const MAX_LOCAL_COMMAND_LENGTH = 24_000;

export function evaluateLocalCommandPolicy(rawCommand: string): CommandCheckResult {
  const command = rawCommand.trim();
  if (!command) {
    return { allowed: false, reason: "Command is empty." };
  }
  if (command.length > MAX_LOCAL_COMMAND_LENGTH) {
    return {
      allowed: false,
      reason: `Command is too long (max ${MAX_LOCAL_COMMAND_LENGTH} characters). Use edit_file(path, edits=[...]) or write_file(path, content) directly instead of inline shell/python file-patching scripts.`,
    };
  }
  for (const rule of LOCAL_DENY_PATTERNS) {
    if (rule.re.test(command)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}
