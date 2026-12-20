import { diffLines } from "diff";
import type { AgentToolItem, FileProposal } from "@/lib/types";
export { inspectTurnPatchEvidence } from "@/lib/chat/turn-outcome/evidence";

// The critic only needs to know if the change exceeds its threshold. Bound the
// diff work for a large rewrite and count exactly below this limit.
const MAX_DIFF_EDITS_PER_FILE = 1000;

export function summarizeAppliedTurnDiff(items: AgentToolItem[]): { editedPaths: string[]; changedLines: number } {
  const proposalsByPath = new Map<string, FileProposal>();
  for (const item of items) {
    if (item.kind !== "write_file" || item.status !== "applied") continue;
    const earlier = proposalsByPath.get(item.path);
    proposalsByPath.set(item.path, { ...item, originalContent: earlier?.originalContent ?? item.originalContent });
  }

  const editedPaths: string[] = [];
  let changedLines = 0;
  for (const { path, originalContent, proposedContent } of proposalsByPath.values()) {
    const diff = diffLines(originalContent, proposedContent, {
      stripTrailingCr: true,
      maxEditLength: MAX_DIFF_EDITS_PER_FILE,
    });
    const changes = diff
      ? diff.reduce((count, part) => count + (part.added || part.removed ? (part.count ?? 0) : 0), 0)
      : MAX_DIFF_EDITS_PER_FILE + 1;
    if (changes === 0) continue;
    editedPaths.push(path);
    changedLines += changes;
  }
  return { editedPaths, changedLines };
}
