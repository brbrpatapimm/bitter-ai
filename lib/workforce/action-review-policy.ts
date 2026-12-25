import "server-only";

import path from "node:path";
import { isTargetPermittedByScope } from "@/lib/subagents/delegation";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { evaluateDefaultPolicy } from "@/lib/permissions/policy";
import type { ActionDecision, ActionProposalInput } from "./action-review-store";

export const DECISION_RANK: Record<ActionDecision, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

export function mergeConservative(a: ActionDecision, b: ActionDecision): ActionDecision {
  return DECISION_RANK[a] >= DECISION_RANK[b] ? a : b;
}

function normalizeTargetInsideWorkspace(
  workspaceRoot: string,
  targetPath?: string | null
): { normalized: string | null; insideWorkspace: boolean } {
  if (!targetPath || !targetPath.trim()) {
    return { normalized: null, insideWorkspace: true };
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const abs = path.resolve(resolvedRoot, targetPath.trim());
  const rel = path.relative(resolvedRoot, abs);
  const insideWorkspace = !rel.startsWith("..") && !path.isAbsolute(rel);
  const normalized = insideWorkspace
    ? (rel || ".").replace(/\\/g, "/")
    : abs.replace(/\\/g, "/");
  return { normalized, insideWorkspace };
}

/**
 * Deterministic policy check that always executes BEFORE any second-model reviewer.
 * Out-of-scope targets, denied tools, and dangerous commands ALWAYS evaluate to `deny`.
 */
export function evaluateDeterministicActionPolicy(input: ActionProposalInput): {
  decision: ActionDecision;
  reasonCode: string;
  reasonDetail: string;
  normalizedTarget: string | null;
} {
  const deniedSet = new Set((input.deniedTools ?? []).map((t) => t.trim().toLowerCase()));
  if (deniedSet.has(input.tool.trim().toLowerCase())) {
    return {
      decision: "deny",
      reasonCode: "tool_denied_by_policy",
      reasonDetail: `Tool "${input.tool}" is denied by active policy.`,
      normalizedTarget: input.targetPath ?? null,
    };
  }

  const targetCheck = normalizeTargetInsideWorkspace(input.workspaceRoot, input.targetPath);
  if (!targetCheck.insideWorkspace) {
    return {
      decision: "deny",
      reasonCode: "target_outside_workspace",
      reasonDetail: `Target "${input.targetPath}" escapes workspace root.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  if (input.targetPath && input.capability !== "read") {
    const scopeCheck = isTargetPermittedByScope({
      targetPath: input.targetPath,
      localCwd: input.workspaceRoot,
      allowedTargets: input.allowedTargets,
      forbiddenTargets: input.forbiddenTargets,
    });
    if (!scopeCheck.allowed) {
      return {
        decision: "deny",
        reasonCode: "target_forbidden_by_scope",
        reasonDetail: scopeCheck.reason ?? "Target forbidden by delegation scope.",
        normalizedTarget: targetCheck.normalized,
      };
    }
  }

  if (input.capability === "terminal" && typeof input.args.command === "string") {
    const cmdPolicy = evaluateLocalCommandPolicy(input.args.command);
    if (!cmdPolicy.allowed) {
      return {
        decision: "deny",
        reasonCode: "command_denied_by_policy",
        reasonDetail: cmdPolicy.reason ?? "Command blocked by deterministic policy.",
        normalizedTarget: targetCheck.normalized,
      };
    }
  }

  const trust = input.trustLevel ?? "trusted";
  const baseDecision = evaluateDefaultPolicy(trust, input.capability);
  if (baseDecision === "deny") {
    return {
      decision: "deny",
      reasonCode: "capability_denied_for_trust_level",
      reasonDetail: `Capability "${input.capability}" is denied in "${trust}" workspace.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  if (input.capability === "read" && baseDecision === "allow") {
    return {
      decision: "allow",
      reasonCode: "read_allowed_by_policy",
      reasonDetail: "Read inside workspace scope permitted by deterministic policy.",
      normalizedTarget: targetCheck.normalized,
    };
  }

  if (
    input.origin === "routine" ||
    input.capability === "terminal" ||
    input.capability === "mcp_network" ||
    input.capability === "control_pc" ||
    baseDecision === "prompt"
  ) {
    return {
      decision: "ask",
      reasonCode:
        input.origin === "routine"
          ? "routine_requires_human_approval"
          : `capability_${input.capability}_requires_approval`,
      reasonDetail: `Action (${input.tool}) requires explicit user approval before effect.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  return {
    decision: "ask",
    reasonCode: "write_requires_review_and_approval",
    reasonDetail: "Workspace mutation requires independent review and explicit approval.",
    normalizedTarget: targetCheck.normalized,
  };
}
