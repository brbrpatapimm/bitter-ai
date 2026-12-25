/**
 * Static Windows PowerShell 5.1 syntax pre-validator.
 * Detects common POSIX/bash-style chaining operators (`&&`, `||`) outside quotes
 * and returns a non-blocking warning hint so the model pivots immediately without
 * wasting a retry attempt.
 */
export interface Ps51ValidationResult {
  valid: boolean;
  warnings: string[];
  hint?: string;
}

function stripQuotedSegments(command: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const prev = i > 0 ? command[i - 1] : "";
    if (ch === "'" && !inDouble && prev !== "`") {
      inSingle = !inSingle;
      out += " ";
      continue;
    }
    if (ch === '"' && !inSingle && prev !== "`" && prev !== "\\") {
      inDouble = !inDouble;
      out += " ";
      continue;
    }
    out += inSingle || inDouble ? " " : ch;
  }
  return out;
}

export function validatePowerShell51Command(command: string): Ps51ValidationResult {
  const trimmed = (command ?? "").trim();
  if (!trimmed) return { valid: true, warnings: [] };

  const unquoted = stripQuotedSegments(trimmed);
  const warnings: string[] = [];

  if (/&&/.test(unquoted)) {
    warnings.push("Unquoted '&&' is not supported in Windows PowerShell 5.1.");
  }
  if (/\|\|/.test(unquoted)) {
    warnings.push("Unquoted '||' is not supported in Windows PowerShell 5.1.");
  }

  if (warnings.length === 0) {
    return { valid: true, warnings: [] };
  }

  return {
    valid: false,
    warnings,
    hint: "In PowerShell 5.1, chain commands with ';' and check '$LASTEXITCODE' (e.g., 'cmd1; if ($LASTEXITCODE -eq 0) { cmd2 }').",
  };
}
