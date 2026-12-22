import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { diffLines } from "diff";
import type { AgentToolItem, FileProposal } from "@/lib/types";
import type { PatchEvidenceManifest } from "./types";
import type { DiffEntryForIntegrity } from "./verifier";

const MAX_DIFF_EDITS_PER_FILE = 1000;

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256Text(text: string): string {
  return sha256Buffer(Buffer.from(text, "utf8"));
}

function resolveTarget(filePath: string, cwd: string): string {
  return path.isAbsolute(filePath) ? path.normalize(filePath) : path.resolve(cwd, filePath);
}

/**
 * Deterministic SHA-256 fingerprint over a set of file paths and their current bytes on disk.
 * Used to tie verification evidence to an exact content version and invalidate stale checks on edits.
 */
export function computeWorkspaceContentFingerprint(
  cwd: string,
  paths: string[],
  fallbackContents?: Map<string, string>
): string | null {
  const unique = Array.from(new Set(paths.filter((p) => typeof p === "string" && p.trim().length > 0))).sort();
  if (unique.length === 0) return null;

  const h = crypto.createHash("sha256");
  for (const relOrAbs of unique) {
    const resolved = cwd ? resolveTarget(relOrAbs, cwd) : relOrAbs;
    h.update(relOrAbs);
    h.update("\0");
    if (cwd && fs.existsSync(resolved)) {
      try {
        const stat = fs.statSync(resolved);
        if (stat.isFile()) {
          h.update("file:");
          h.update(sha256Buffer(fs.readFileSync(resolved)));
          h.update("\0");
          continue;
        }
      } catch {
        // Fall through to missing/fallback
      }
    }
    const fallback = fallbackContents?.get(relOrAbs);
    if (fallback !== undefined) {
      h.update("mem:");
      h.update(sha256Text(fallback));
    } else {
      h.update("missing");
    }
    h.update("\0");
  }
  return h.digest("hex");
}

export interface InspectedPatchResult {
  manifest: PatchEvidenceManifest;
  effectiveDiffs: DiffEntryForIntegrity[];
}

function countDiffLinesBounded(originalContent: string, proposedContent: string): number {
  const diff = diffLines(originalContent, proposedContent, {
    stripTrailingCr: true,
    maxEditLength: MAX_DIFF_EDITS_PER_FILE,
  });
  return diff
    ? diff.reduce((count, part) => count + (part.added || part.removed ? (part.count ?? 0) : 0), 0)
    : MAX_DIFF_EDITS_PER_FILE + 1;
}

/**
 * Separates proposed, pending, rejected, written, and still-effective on-disk changes.
 * Only edits whose actual bytes remain distinct from their pre-edit content count as effective.
 */
export function inspectTurnPatchEvidence(
  items: AgentToolItem[],
  cwd: string,
  canUseLocalFs: boolean
): InspectedPatchResult {
  const proposedSet = new Set<string>();
  const rejectedSet = new Set<string>();
  const pendingSet = new Set<string>();
  const appliedByPath = new Map<string, FileProposal>();
  const rejectedWithBaseByPath = new Map<string, FileProposal>();
  const hasSuccessfulShellCommand = items.some(
    (item) => item.kind === "run_command" && item.status === "executed" && item.exitCode === 0
  );

  for (const item of items) {
    if (item.kind !== "write_file") continue;
    proposedSet.add(item.path);
    if (item.status === "rejected") {
      rejectedSet.add(item.path);
      if (item.path && !rejectedWithBaseByPath.has(item.path)) {
        rejectedWithBaseByPath.set(item.path, item);
      }
      continue;
    }
    if (item.status === "pending") {
      pendingSet.add(item.path);
      continue;
    }
    if (item.status !== "applied") continue;
    const earlier = appliedByPath.get(item.path);
    appliedByPath.set(item.path, {
      ...item,
      originalContent: earlier?.originalContent ?? item.originalContent,
    });
  }

  // If a write_file proposal was rejected (e.g., full-rewrite guard) and the agent then edited
  // that exact file via a successful run_command, verify actual disk bytes against originalContent.
  if (appliedByPath.size === 0 && hasSuccessfulShellCommand && canUseLocalFs && cwd) {
    for (const [p, prop] of rejectedWithBaseByPath) {
      const resolved = resolveTarget(p, cwd);
      if (!fs.existsSync(resolved)) continue;
      try {
        const diskContent = fs.readFileSync(resolved, "utf8");
        if (countDiffLinesBounded(prop.originalContent, diskContent) > 0) {
          appliedByPath.set(p, {
            ...prop,
            status: "applied",
            proposedContent: diskContent,
          });
          rejectedSet.delete(p);
        }
      } catch {
        // Ignore unreadable path
      }
    }
  }

  const writtenPaths: string[] = [];
  const effectiveAppliedPaths: string[] = [];
  const effectiveDiffs: DiffEntryForIntegrity[] = [];
  const fallbackContents = new Map<string, string>();
  let changedLines = 0;

  for (const prop of appliedByPath.values()) {
    writtenPaths.push(prop.path);
    let actualContent = prop.proposedContent;
    if (canUseLocalFs && cwd) {
      const resolved = resolveTarget(prop.path, cwd);
      if (fs.existsSync(resolved)) {
        try {
          actualContent = fs.readFileSync(resolved, "utf8");
        } catch {
          actualContent = prop.proposedContent;
        }
      } else {
        // File written during turn no longer exists on disk -> reverted/removed
        actualContent = "";
      }
    }

    const linesDelta = countDiffLinesBounded(prop.originalContent, actualContent);
    if (linesDelta === 0) continue;

    effectiveAppliedPaths.push(prop.path);
    changedLines += linesDelta;
    fallbackContents.set(prop.path, actualContent);
    effectiveDiffs.push({
      path: prop.path,
      originalContent: prop.originalContent,
      proposedContent: actualContent,
    });
  }

  const contentFingerprint = computeWorkspaceContentFingerprint(
    canUseLocalFs ? cwd : "",
    effectiveAppliedPaths,
    fallbackContents
  );

  return {
    manifest: {
      proposedPaths: Array.from(proposedSet),
      rejectedPaths: Array.from(rejectedSet),
      pendingPaths: Array.from(pendingSet),
      writtenPaths,
      effectiveAppliedPaths,
      changedLines,
      contentFingerprint,
    },
    effectiveDiffs,
  };
}

export function snapshotEvaluatorHashes(
  cwd: string,
  evaluatorPaths: string[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of evaluatorPaths) {
    const resolved = resolveTarget(rel, cwd);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      out[rel] = sha256Buffer(fs.readFileSync(resolved));
    } else {
      out[rel] = "missing";
    }
  }
  return out;
}
