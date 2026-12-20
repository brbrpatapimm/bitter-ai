/**
 * Prevents write_file from accidentally wiping or truncating an existing large file.
 */
export function validateDestructiveOverwrite(options: {
  targetPath: string;
  existingContent: string;
  proposedContent: string;
}): { allowed: boolean; reason?: string } {
  const { targetPath, existingContent, proposedContent } = options;
  if (!existingContent) {
    return { allowed: true };
  }
  const existingLines = existingContent.split(/\r?\n/).length;
  const existingChars = existingContent.length;
  if (existingContent.trim().length > 0 && proposedContent.trim().length === 0) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: Cannot wipe existing file "${targetPath}" (${existingLines} lines) to empty. Use edit_file for surgical edits.`,
    };
  }
  if (existingLines < 40 && existingChars < 1200) {
    return { allowed: true };
  }
  if (proposedContent.length < existingChars * 0.35) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: write_file would truncate "${targetPath}" from ${existingChars} chars to ${proposedContent.length} chars (>65% loss). Use edit_file for targeted changes.`,
    };
  }
  return { allowed: true };
}

/**
 * Prevents burning thousands of slow output tokens by rewriting large existing files
 * in full via `write_file` when surgical `edit_file` diffs should be used instead.
 */
export function validateFullFileRewriteGuard(options: {
  targetPath: string;
  existingContent: string;
  proposedContent: string;
  priorWritesToPath?: number;
  wasReadInTurn?: boolean;
}): { allowed: boolean; reason?: string } {
  const { targetPath, existingContent, priorWritesToPath = 0, wasReadInTurn } = options;
  if (!existingContent) return { allowed: true };
  const existingLines = existingContent.split(/\r?\n/).length;
  const existingChars = existingContent.length;
  if (wasReadInTurn === false && (existingLines >= 40 || existingChars >= 1_200)) {
    return {
      allowed: false,
      reason: `READ BEFORE OVERWRITE: "${targetPath}" already exists (${existingLines} lines) and was not read in this turn. Call read_file("${targetPath}") first, then use edit_file for targeted updates instead of rewriting from memory.`,
    };
  }
  if (existingLines < 80 && existingChars < 3_500) {
    return { allowed: true };
  }
  if (existingLines >= 120 || (priorWritesToPath >= 1 && existingLines >= 80)) {
    return {
      allowed: false,
      reason: `SURGICAL EDIT REQUIRED (TOKEN & SPEED GUARD): "${targetPath}" already exists (${existingLines} lines). Do NOT rewrite the full file with write_file — use edit_file(path, edits=[{target, replacement}]) for targeted diffs (5x faster & 90% fewer output tokens).`,
    };
  }
  return { allowed: true };
}

/**
 * Returns true when an agent step emitted a substantive visible answer alongside ONLY `update_plan`
 * tool call(s) (e.g. a complete audit report + marking plan steps done). Preserving this text prevents
 * infinite wipe -> rewrite loops.
 */
export function isSubstantiveReplyWithPlanOnly(
  calls: Array<{ name: string }>,
  visibleText: string
): boolean {
  if (calls.length === 0) return false;
  if (!calls.every((c) => c.name === "update_plan")) return false;
  return visibleText.trim().length >= 80;
}

/**
 * Computes a normalized prefix signature for long assistant drafts (>= 180 chars) so repeated
 * identical drafts emitted alongside tool calls across steps are detected and terminated immediately.
 */
export function computeDraftSignature(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (normalized.length < 180) return "";
  return normalized.slice(0, 180);
}

/**
 * Builds a structured Semantic Continuation Checkpoint injected a few steps before the
 * step limit so the model finishes pending builds/verifications cleanly instead of stopping mid-task.
 */
export function buildSemanticContinuationNudge(opts: {
  remainingSteps: number;
  touchedFiles: string[];
  hadPreviewOrVerify: boolean;
  runningServerUrls: string[];
}): string {
  const parts: string[] = [
    `[Semantic Checkpoint — ${opts.remainingSteps} tool step(s) remaining in this turn]`,
  ];
  if (opts.touchedFiles.length > 0) {
    parts.push(`Files already written/edited: ${opts.touchedFiles.slice(-8).join(", ")}.`);
  }
  if (opts.runningServerUrls.length > 0) {
    parts.push(
      `Active background dev server(s): ${opts.runningServerUrls.join(", ")} (remember to stop them via manage_dev_server(action='stop') when done).`
    );
  }
  if (opts.touchedFiles.length > 0 && !opts.hadPreviewOrVerify) {
    parts.push(
      "PRIORITY: Stop all further exploration or image hunting now. Immediately run `preview_web` (for HTML/web pages) or `run_verification` now, fix any critical issue in ONE batch `edit_file(path, edits=[...])`, and deliver your final verified summary."
    );
  } else {
    parts.push(
      "PRIORITY: Stop broad exploration and finalize any remaining polish in ONE batch `edit_file` call, then deliver your complete, well-structured final response in the user's language."
    );
  }
  return parts.join(" ");
}
