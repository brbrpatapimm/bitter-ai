import { stripMetaSelfTalk } from "@/lib/stream-guard";

export const HEDGE_DELAY_MS = 4_000;
export const HEDGE_DELAY_DESKTOP_MS = 3_000;

export function isReasoningOrDeepThinkingModel(
  modelId: string,
  supportsReasoning?: boolean
): boolean {
  if (supportsReasoning) return true;
  const id = (modelId || "").toLowerCase();
  if (!id) return false;
  if (id.startsWith("antigravity::")) return true;
  return /(?:thinking|reasoner|hydrogen|opus|deepseek-r1|qwq|\bo[134](?:-|$)|-high\b)/i.test(id);
}

export function getFirstTokenTimeoutMs(
  attemptIndex: number,
  isDeepOrPlan: boolean,
  isDesktopFast = false,
  isReasoningModel = false
): number {
  if (isReasoningModel && !isDesktopFast) {
    if (isDeepOrPlan) {
      return attemptIndex <= 0 ? 75_000 : 45_000;
    }
    return attemptIndex <= 0 ? 45_000 : 30_000;
  }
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

/**
 * Per-chunk idle timeout AFTER the first token arrives.
 * Prevents stalled OpenRouter / ACP sockets from hanging a turn for 300s+ without failing over.
 */
export function getStreamChunkIdleTimeoutMs(
  isReasoningModel: boolean,
  isDesktopFast = false
): number {
  if (isDesktopFast) return 20_000;
  return isReasoningModel ? 55_000 : 35_000;
}

/**
 * Total single-step stream duration ceiling so slow-dribbling reasoning loops cannot hang forever.
 */
export function getStreamMaxStepDurationMs(
  isReasoningModel: boolean,
  isDesktopFast = false
): number {
  if (isDesktopFast) return 45_000;
  return isReasoningModel ? 165_000 : 120_000;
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

function getProviderPrefix(modelId: string): string {
  const idx = modelId.indexOf("::");
  return idx > 0 ? modelId.slice(0, idx).toLowerCase() : "default";
}

/**
 * Builds a provider-diverse failover backup list for an explicitly chosen primary model.
 * Prevents all backup slots from being consumed by one rate-limited provider (e.g. 6 sibling
 * `antigravity::` models) by capping same-provider siblings and interleaving external providers.
 */
export function buildDiverseFailoverBackups(
  primaryModel: string,
  candidateBackups: string[],
  maxBackups = 6
): string[] {
  const unique = Array.from(new Set(candidateBackups.map((s) => s.trim()).filter(Boolean))).filter(
    (id) => id !== primaryModel
  );
  const primaryProvider = getProviderPrefix(primaryModel);
  const isPrimaryClaude = /claude/i.test(primaryModel);

  const sameProvider = unique
    .filter((id) => getProviderPrefix(id) === primaryProvider)
    .sort((a, b) => {
      // When primary is Antigravity Claude, prefer non-Claude Antigravity siblings (e.g. Gemini) first
      const sa = isPrimaryClaude && /claude/i.test(a) ? 1 : 0;
      const sb = isPrimaryClaude && /claude/i.test(b) ? 1 : 0;
      return sa - sb;
    });

  const otherProviders = unique.filter((id) => getProviderPrefix(id) !== primaryProvider);

  // Cap same-provider siblings to at most 2 so cross-provider backups ALWAYS get >=4 slots
  const maxSame = otherProviders.length > 0 ? Math.min(2, Math.max(1, Math.floor(maxBackups / 3))) : maxBackups;
  const chosen: string[] = [...sameProvider.slice(0, maxSame)];

  // Round-robin across distinct external providers first so no single backup provider hogs all slots
  const buckets = new Map<string, string[]>();
  for (const id of otherProviders) {
    const prov = getProviderPrefix(id);
    const list = buckets.get(prov) ?? [];
    list.push(id);
    buckets.set(prov, list);
  }
  const bucketLists = Array.from(buckets.values());
  let round = 0;
  while (chosen.length < maxBackups) {
    let addedInRound = false;
    for (const list of bucketLists) {
      if (round < list.length && chosen.length < maxBackups) {
        chosen.push(list[round]);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }

  // Fill any leftover slots from remaining same-provider siblings if external catalog is tiny
  for (const id of sameProvider.slice(maxSame)) {
    if (chosen.length >= maxBackups) break;
    chosen.push(id);
  }
  return chosen.slice(0, maxBackups);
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
  "live_update",
  "plan",
  "plan_approval",
  "ask_user",
  "research_sources",
  "follow_up_chips",
  "turn_outcome",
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

interface GenericToolItem {
  id?: string;
  kind?: string;
  path?: string;
  dataUrl?: string;
  originalContent?: string;
  proposedContent?: string;
  output?: string;
  [key: string]: unknown;
}

/**
 * Compacts `collectedToolItems` before persisting to Supabase/PostgREST `messages.tool_calls`
 * so multi-megabyte base64 `image_preview` screenshots or repeated full-file `write_file`
 * payloads never exceed PostgREST body limits and silently drop the assistant's reply.
 * - Keeps `plan`, `skills_used`, `ask_user`, `follow_up_chips`, `run_command`, and net `write_file` diffs.
 * - Deduplicates repeated `write_file` entries for the same `path` (first original -> latest proposed).
 * - Keeps at most the latest 2 compact `image_preview` items (<= 140 KB each); drops oversized base64 blobs
 *   (users still see every full-resolution preview live via SSE during the turn).
 */
export function compactToolItemsForDb<T extends object>(
  items: T[],
  options?: { maxTotalChars?: number; ultraSlim?: boolean }
): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const maxTotalChars = options?.maxTotalChars ?? 420_000;
  const ultraSlim = Boolean(options?.ultraSlim);

  // 1) Deduplicate repeated `write_file` proposals for the same file path (preserving net diff)
  const writeIndexByPath = new Map<string, number>();
  const merged: GenericToolItem[] = [];
  for (const rawItem of items) {
    const raw = rawItem as GenericToolItem;
    if (!raw || typeof raw !== "object") continue;
    if (raw.kind === "write_file" && typeof raw.path === "string" && raw.path.trim()) {
      const key = raw.path.trim().toLowerCase();
      const existingIdx = writeIndexByPath.get(key);
      if (existingIdx !== undefined) {
        const prev = merged[existingIdx];
        merged[existingIdx] = {
          ...raw,
          originalContent: prev.originalContent ?? raw.originalContent ?? "",
        };
      } else {
        writeIndexByPath.set(key, merged.length);
        merged.push({ ...raw });
      }
      continue;
    }
    merged.push({ ...raw });
  }

  // 2) Filter & trim bulky payloads (`image_preview` base64, long command outputs, huge file diffs)
  const MAX_SINGLE_PREVIEW_CHARS = 140_000;
  const keptPreviewIndices = new Set<number>();
  if (!ultraSlim) {
    for (let i = merged.length - 1; i >= 0 && keptPreviewIndices.size < 2; i--) {
      const it = merged[i];
      if (
        it.kind === "image_preview" &&
        typeof it.dataUrl === "string" &&
        it.dataUrl.length > 0 &&
        it.dataUrl.length <= MAX_SINGLE_PREVIEW_CHARS
      ) {
        keptPreviewIndices.add(i);
      }
    }
  }

  const pass1: GenericToolItem[] = [];
  for (let i = 0; i < merged.length; i++) {
    const it = merged[i];
    if (it.kind === "image_preview") {
      if (!keptPreviewIndices.has(i)) continue;
      pass1.push(it);
      continue;
    }
    if (it.kind === "run_command" && typeof it.output === "string" && it.output.length > 8_000) {
      pass1.push({
        ...it,
        output: `${it.output.slice(0, 8_000)}\n... [truncated ${it.output.length - 8_000} chars]`,
      });
      continue;
    }
    if (it.kind === "write_file" && ultraSlim) {
      pass1.push({
        ...it,
        originalContent: "",
        proposedContent: "",
      });
      continue;
    }
    pass1.push(it);
  }

  if (JSON.stringify(pass1).length <= maxTotalChars) {
    return pass1 as T[];
  }

  // 3) Still above budget: drop remaining image_previews first, then cap large write_file bodies
  const pass2 = pass1
    .filter((it) => it.kind !== "image_preview")
    .map((it) => {
      if (it.kind === "write_file") {
        const orig = typeof it.originalContent === "string" ? it.originalContent : "";
        const prop = typeof it.proposedContent === "string" ? it.proposedContent : "";
        return {
          ...it,
          originalContent: orig.length > 12_000 ? `${orig.slice(0, 12_000)}\n... [truncated]` : orig,
          proposedContent: prop.length > 24_000 ? `${prop.slice(0, 24_000)}\n... [truncated]` : prop,
        };
      }
      if (it.kind === "run_command" && typeof it.output === "string" && it.output.length > 2_000) {
        return { ...it, output: `${it.output.slice(0, 2_000)}... [truncated]` };
      }
      return it;
    });

  if (JSON.stringify(pass2).length <= maxTotalChars) {
    return pass2 as T[];
  }

  // 4) Final ultra-slim pass: keep every file path (`Modified files`), plan, command summary, turn_outcome & chips
  return pass2.map((it) => {
    if (it.kind === "turn_outcome") {
      return {
        id: it.id,
        kind: it.kind,
        status: it.status,
        taskKind: it.taskKind,
        summary: it.summary,
        normal: it.normal,
        queueAction: it.queueAction,
        pauseReason: it.pauseReason,
        ...(it.checkpointId ? { checkpointId: it.checkpointId } : {}),
        ...(it.noChangesReason ? { noChangesReason: it.noChangesReason } : {}),
      };
    }
    if (it.kind === "write_file") {
      return { ...it, originalContent: "", proposedContent: "" };
    }
    if (it.kind === "run_command" && typeof it.output === "string" && it.output.length > 500) {
      return { ...it, output: it.output.slice(0, 500) };
    }
    return it;
  }) as T[];
}
