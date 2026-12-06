import { stripMetaSelfTalk } from "@/lib/stream-guard";

export const HEDGE_DELAY_MS = 4_000;
export const HEDGE_DELAY_DESKTOP_MS = 3_000;

export function getFirstTokenTimeoutMs(
  attemptIndex: number,
  isDeepOrPlan: boolean,
  isDesktopFast = false
): number {
  if (isDeepOrPlan) {
    if (attemptIndex <= 0) return 11_000;
    if (attemptIndex === 1) return 7_500;
    return 6_000;
  }
  if (isDesktopFast) {
    return attemptIndex <= 0 ? 6_500 : 5_000;
  }
  return attemptIndex <= 0 ? 8_000 : 6_000;
}

export function prioritizeFailoverCandidates(
  candidates: string[],
  options: {
    stickyModel?: string | null;
    isOnCooldown: (modelId: string) => boolean;
  }
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }

  const healthy: string[] = [];
  const cooling: string[] = [];
  for (const id of unique) {
    if (options.isOnCooldown(id)) {
      cooling.push(id);
    } else {
      healthy.push(id);
    }
  }

  const sticky = options.stickyModel?.trim();
  if (sticky && seen.has(sticky) && !options.isOnCooldown(sticky)) {
    const idx = healthy.indexOf(sticky);
    if (idx > 0) {
      healthy.splice(idx, 1);
      healthy.unshift(sticky);
    } else if (idx === -1) {
      healthy.unshift(sticky);
    }
  }

  return [...healthy, ...cooling];
}

export function shouldLaunchHedgedBackup(opts: {
  attemptIndex: number;
  hasNextCandidate: boolean;
  nextOnCooldown: boolean;
  hasReceivedFirstChunk: boolean;
}): boolean {
  return (
    opts.attemptIndex === 0 &&
    opts.hasNextCandidate &&
    !opts.nextOnCooldown &&
    !opts.hasReceivedFirstChunk
  );
}

const METADATA_TOOL_KINDS = new Set([
  "skills_used",
  "plan",
  "plan_approval",
  "ask_user",
  "research_sources",
  "follow_up_chips",
]);

function isSubstantiveToolItem(item: { kind?: string; name?: string }): boolean {
  const kind = (item.kind || "").trim().toLowerCase();
  const name = (item.name || "").trim().toLowerCase();
  if (kind && METADATA_TOOL_KINDS.has(kind)) return false;
  if (name && METADATA_TOOL_KINDS.has(name)) return false;
  return Boolean(kind || name);
}

export function hasSubstantiveProgress(
  assistantText: string,
  toolItems: Array<{ kind?: string; name?: string }>
): boolean {
  if (assistantText.trim().length > 0) return true;
  return toolItems.some(isSubstantiveToolItem);
}

export function buildPartialAssistantContent(
  assistantText: string,
  toolItems: Array<{ kind?: string; name?: string; path?: string; command?: string; status?: string }>,
  reason: string,
  planSteps?: Array<{ title: string; status: string }>
): string {
  const cleanText = stripMetaSelfTalk(assistantText);
  const cleanReason = reason.trim() || "upstream interruption";
  const substantiveTools = toolItems.filter(isSubstantiveToolItem);

  const validPlan = Array.isArray(planSteps)
    ? planSteps.filter(
        (s) =>
          s.title &&
          s.title !== "Analyze request & inspect context" &&
          s.title !== "Drafting response" &&
          s.title !== "Summarize & respond"
      )
    : [];
  const doneSteps = validPlan.filter((s) => s.status === "done");
  const remainingSteps = validPlan.filter((s) => s.status !== "done");
  const checkpointLines: string[] = [];
  if (doneSteps.length > 0 || remainingSteps.length > 0) {
    if (doneSteps.length > 0) {
      checkpointLines.push(
        `- Completed: ${doneSteps.slice(0, 6).map((s) => s.title).join("; ")}`
      );
    }
    if (remainingSteps.length > 0) {
      checkpointLines.push(
        `- Remaining: ${remainingSteps.slice(0, 6).map((s) => s.title).join("; ")}`
      );
    }
  }
  const checkpointBlock =
    checkpointLines.length > 0
      ? `\n\n**Resume checkpoint:**\n${checkpointLines.join("\n")}`
      : "";

  if (cleanText.length > 0) {
    const stepSuffix =
      substantiveTools.length > 0
        ? ` (${substantiveTools.length} step(s) completed)`
        : "";
    return `${cleanText}${checkpointBlock}\n\n---\n_Partial progress saved${stepSuffix}. ${cleanReason}_`;
  }

  if (substantiveTools.length === 0 && checkpointLines.length === 0) {
    return "";
  }

  const rawLines = substantiveTools.slice(0, 12).map((item) => {
    const label = item.name || item.kind || "step";
    const rawTarget = item.path || (item.command ? item.command.replace(/\s+/g, " ").trim().slice(0, 64) : "");
    const target = rawTarget ? ` \`${rawTarget}\`` : "";
    const status = item.status ? ` (${item.status})` : "";
    return `- \`${label}\`${target}${status}`;
  });
  // Collapse consecutive identical summary lines so interrupted logs stay crisp
  const lines: string[] = [];
  for (const line of rawLines) {
    const prev = lines[lines.length - 1];
    if (prev === line) continue;
    lines.push(line);
    if (lines.length >= 8) break;
  }

  if (substantiveTools.length > 12) {
    lines.push(`- ...and ${substantiveTools.length - 12} more step(s)`);
  }

  const body = lines.length > 0 ? `${lines.join("\n")}${checkpointBlock}` : checkpointBlock.trim();
  return `${body}\n\n---\n_Partial progress saved. ${cleanReason}_`;
}
