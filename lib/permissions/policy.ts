export type PermissionCapability =
  | "read"
  | "write"
  | "terminal"
  | "mcp_network"
  | "control_pc"
  | "provider_failover";

export type WorkspaceTrustLevel = "untrusted" | "trusted";

export type PermissionGrantDuration = "once" | "session";

export type PermissionDecisionSource = "user" | "policy" | "external_content";

export interface PermissionGrant {
  id: string;
  workspaceId: string;
  ownerId?: string;
  capability: PermissionCapability;
  scope: string;
  duration: PermissionGrantDuration;
  impact: string;
  grantedBy: "user";
  createdAt: number;
  expiresAt?: number;
  revokedAt?: number;
  consumed?: boolean;
}

export interface PermissionCheckRequest {
  workspaceId: string;
  ownerId?: string;
  trustLevel: WorkspaceTrustLevel;
  capability: PermissionCapability;
  scope: string;
  impact: string;
  targetLocation?: string;
  now?: number;
  isChildOrNewWorkspace?: boolean;
}

export interface PermissionCheckResult {
  allowed: boolean;
  requiresPrompt: boolean;
  decision: "allow" | "deny" | "prompt";
  grantId?: string;
  duration?: PermissionGrantDuration;
  reason: string;
}

/**
 * Pure permission matrix and grant store (safe for both client and server).
 * Guarantees:
 * - Grants are strictly scoped to one workspaceId.
 * - Revocation takes effect immediately on the next check.
 * - External repo/web/MCP text can never create or escalate grants.
 */
export function evaluateDefaultPolicy(
  trustLevel: WorkspaceTrustLevel,
  capability: PermissionCapability
): "allow" | "prompt" | "deny" {
  if (capability === "control_pc") {
    return trustLevel === "trusted" ? "prompt" : "deny";
  }
  if (trustLevel === "untrusted") {
    return capability === "read" ? "prompt" : "prompt";
  }
  // Trusted workspace: read/write allowed within workspace guardrails; high-impact ops still prompt unless granted
  if (capability === "read" || capability === "write") return "allow";
  return "prompt";
}

function scopeMatches(grantScope: string, requestScope: string): boolean {
  const g = (grantScope || "").trim().replace(/\\/g, "/");
  const r = (requestScope || "").trim().replace(/\\/g, "/");
  if (!g || !r) return false;
  if (g === "*") return true;
  return r === g || r.startsWith(`${g.replace(/\/+$/, "")}/`);
}

export class PermissionGrantStore {
  private readonly grants = new Map<string, PermissionGrant>();

  grant(params: {
    id: string;
    workspaceId: string;
    ownerId?: string;
    capability: PermissionCapability;
    scope: string;
    duration: PermissionGrantDuration;
    impact: string;
    source: PermissionDecisionSource;
    now?: number;
    expiresAt?: number;
  }): { ok: true; grant: PermissionGrant } | { ok: false; reason: string } {
    if (params.source !== "user") {
      return {
        ok: false,
        reason: "External or automated content cannot grant or escalate permissions.",
      };
    }
    if (!params.workspaceId.trim()) {
      return { ok: false, reason: "A valid workspaceId is required for permission grants." };
    }
    const createdAt = params.now ?? Date.now();
    const entry: PermissionGrant = {
      id: params.id,
      workspaceId: params.workspaceId,
      ...(params.ownerId?.trim() ? { ownerId: params.ownerId.trim() } : {}),
      capability: params.capability,
      scope: params.scope,
      duration: params.duration,
      impact: params.impact,
      grantedBy: "user",
      createdAt,
      ...(typeof params.expiresAt === "number" ? { expiresAt: params.expiresAt } : {}),
    };
    this.grants.set(entry.id, entry);
    return { ok: true, grant: entry };
  }

  revoke(grantId: string, now = Date.now()): boolean {
    const entry = this.grants.get(grantId);
    if (!entry || entry.revokedAt) return false;
    entry.revokedAt = now;
    return true;
  }

  revokeWorkspace(workspaceId: string, now = Date.now()): number {
    let count = 0;
    for (const entry of this.grants.values()) {
      if (entry.workspaceId === workspaceId && !entry.revokedAt) {
        entry.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  checkAndConsume(req: PermissionCheckRequest): PermissionCheckResult {
    const now = req.now ?? Date.now();
    if (!req.isChildOrNewWorkspace) {
      for (const entry of this.grants.values()) {
        if (entry.revokedAt || entry.consumed) continue;
        if (typeof entry.expiresAt === "number" && now > entry.expiresAt) continue;
        if (entry.ownerId && entry.ownerId !== req.ownerId?.trim()) continue;
        if (entry.workspaceId !== req.workspaceId) continue;
        if (entry.capability !== req.capability) continue;
        if (!scopeMatches(entry.scope, req.scope)) continue;
        if (entry.duration === "once") entry.consumed = true;
        return {
          allowed: true,
          requiresPrompt: false,
          decision: "allow",
          grantId: entry.id,
          duration: entry.duration,
          reason: `Allowed by ${entry.duration} user grant (${entry.id}).`,
        };
      }
    }

    const base = evaluateDefaultPolicy(req.trustLevel, req.capability);
    if (base === "allow") {
      return {
        allowed: true,
        requiresPrompt: false,
        decision: "allow",
        reason: `Allowed by ${req.trustLevel} workspace policy for ${req.capability}.`,
      };
    }
    if (base === "deny") {
      return {
        allowed: false,
        requiresPrompt: true,
        decision: "deny",
        reason: `${req.capability} is disabled by default in ${req.trustLevel} workspaces.`,
      };
    }
    const loc = req.targetLocation ? ` at ${req.targetLocation}` : "";
    return {
      allowed: false,
      requiresPrompt: true,
      decision: "prompt",
      reason: `User approval required for ${req.capability}${loc} (${req.impact}).`,
    };
  }
}

export type PermissionRiskTier = "T1" | "T2" | "T3" | "T4";

const T1_READ_TOOLS = new Set([
  "read_file",
  "list_files",
  "search_code",
  "find_symbol",
  "repo_map",
  "find_callers",
  "read_symbol",
  "semantic_code_search",
  "lsp_query",
  "lsp_diagnostics",
  "git_inspect",
  "get_dependency_graph",
  "list_checkpoints",
]);

const T2_WRITE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "rollback_checkpoint",
  "update_plan",
]);

const T4_SENSITIVE_CMD_RE =
  /\b(rm\s+-rf|remove-item\b.*-recurse|del\s+\/[fsq]|format\s+[a-z]:|git\s+push\s+--force|git\s+reset\s+--hard|\.env\b|id_rsa|credentials|api[_-]?key|token|secret)\b/i;

export function classifyToolRiskTier(
  toolName: string,
  args?: Record<string, unknown>
): PermissionRiskTier {
  const name = (toolName ?? "").trim().toLowerCase();
  if (name === "run_command" || name === "shell_exec") {
    const cmd = String(args?.command ?? args?.CommandLine ?? args?.cmd ?? "");
    if (T4_SENSITIVE_CMD_RE.test(cmd)) return "T4";
    return "T3";
  }
  if (name === "write_file" || name === "edit_file") {
    const targetPath = String(args?.path ?? args?.filePath ?? "");
    if (/(?:^|[/\\])\.env(?:\.[a-z0-9._-]+)?$|credentials|id_rsa|\.(?:pem|key)$/i.test(targetPath.trim())) {
      return "T4";
    }
    return "T2";
  }
  if (T1_READ_TOOLS.has(name)) return "T1";
  if (T2_WRITE_TOOLS.has(name)) return "T2";
  if (
    name === "control_app" ||
    name === "control_browser" ||
    name === "control_window" ||
    name === "control_input" ||
    name === "control_media" ||
    name === "scrape_url" ||
    name === "web_search" ||
    name === "deep_research" ||
    name.startsWith("mcp_")
  ) {
    return "T3";
  }
  return "T3";
}

export interface TaintAccessDecision {
  allowed: boolean;
  requiresSandboxOrApproval: boolean;
  riskTier: PermissionRiskTier;
  tainted: boolean;
  sources: string[];
  reason: string;
}

/**
 * Tracks untrusted external data sources entering a turn/session (web scrapes,
 * search snippets, external skill payloads). When tainted, high-risk T3/T4 tool
 * calls require sandbox isolation or explicit user approval to prevent prompt-injection
 * escalation into host shell/desktop actions.
 */
export class TurnTaintTracker {
  private readonly sources = new Set<string>();

  markTainted(source: string): void {
    const clean = (source ?? "").trim().slice(0, 120);
    if (clean) this.sources.add(clean);
  }

  isTainted(): boolean {
    return this.sources.size > 0;
  }

  getSources(): string[] {
    return Array.from(this.sources);
  }

  evaluateToolAccess(
    toolName: string,
    args?: Record<string, unknown>,
    opts?: { sandboxed?: boolean; userApproved?: boolean }
  ): TaintAccessDecision {
    const riskTier = classifyToolRiskTier(toolName, args);
    const tainted = this.isTainted();
    const sources = this.getSources();
    if (!tainted || riskTier === "T1" || riskTier === "T2") {
      return {
        allowed: true,
        requiresSandboxOrApproval: false,
        riskTier,
        tainted,
        sources,
        reason: tainted
          ? `${riskTier} tool allowed within workspace bounds.`
          : "Turn is untainted.",
      };
    }
    if (opts?.userApproved || (riskTier === "T3" && opts?.sandboxed)) {
      return {
        allowed: true,
        requiresSandboxOrApproval: false,
        riskTier,
        tainted,
        sources,
        reason: opts?.userApproved
          ? `Allowed by explicit user approval (${riskTier}).`
          : `Allowed inside sandbox isolation (${riskTier}).`,
      };
    }
    return {
      allowed: false,
      requiresSandboxOrApproval: true,
      riskTier,
      tainted,
      sources,
      reason: `Turn is tainted by untrusted external content (${sources.join(", ")}); ${riskTier} tool "${toolName}" requires sandbox execution or explicit user approval.`,
    };
  }
}
