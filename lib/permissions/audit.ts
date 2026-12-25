import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "@/lib/secret-mask";
import type { PermissionCapability, PermissionRiskTier } from "./policy";

export interface PermissionAuditEntry {
  timestamp: string;
  runId: string;
  workspaceId: string;
  action: PermissionCapability;
  scope: string;
  decision: "allow" | "deny" | "prompt" | "revoked";
  outcome: "executed" | "blocked" | "pending" | "error";
  reason: string;
  riskTier?: PermissionRiskTier;
  tainted?: boolean;
}

export interface AuditWriteResult {
  logged: boolean;
  entry: PermissionAuditEntry;
  error?: string;
}

/**
 * Records minimal, secret-redacted metadata for permission decisions without ever
 * dumping full file contents or raw credentials. Never fakes success when writing fails.
 */
export function buildSafeAuditEntry(
  params: Omit<PermissionAuditEntry, "timestamp">,
  extraSecrets?: Iterable<string>
): PermissionAuditEntry {
  return {
    timestamp: new Date().toISOString(),
    runId: params.runId,
    workspaceId: params.workspaceId,
    action: params.action,
    scope: redactSecrets(params.scope, extraSecrets).slice(0, 240),
    decision: params.decision,
    outcome: params.outcome,
    reason: redactSecrets(params.reason, extraSecrets).slice(0, 240),
    ...(params.riskTier ? { riskTier: params.riskTier } : {}),
    ...(typeof params.tainted === "boolean" ? { tainted: params.tainted } : {}),
  };
}

export function appendPermissionAuditLog(
  logFilePath: string,
  params: Omit<PermissionAuditEntry, "timestamp">,
  extraSecrets?: Iterable<string>
): AuditWriteResult {
  const entry = buildSafeAuditEntry(params, extraSecrets);
  try {
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
    fs.appendFileSync(logFilePath, `${JSON.stringify(entry)}\n`, "utf8");
    return { logged: true, entry };
  } catch (err) {
    return {
      logged: false,
      entry,
      error: redactSecrets(err instanceof Error ? err.message : String(err), extraSecrets),
    };
  }
}
