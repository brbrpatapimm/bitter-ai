import {
  totalConversationChars,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import { extractCodeSymbolManifest } from "@/lib/efficiency-engine";
import {
  type DeadEndEntry,
  type SemanticCompactResult,
  buildToolCallMetaMap,
  extractContentText,
  getMsgName,
} from "@/lib/compactor/types";
import {
  extractDeadEndLedger,
  microCompactConversationHistory,
} from "@/lib/compactor/micro-compact";
import {
  compactTerminalLog,
  extractMustKeepFacts,
  formatMustKeepBlock,
} from "@/lib/compactor/must-keep";
export { buildFastSemanticSummarizer } from "@/lib/compactor/summarizer";

interface AtomicGroup<T extends ChatCompressionMessage> {
  items: T[];
  chars: number;
}

function buildAtomicGroups<T extends ChatCompressionMessage>(items: T[]): AtomicGroup<T>[] {
  const groups: AtomicGroup<T>[] = [];
  let idx = 0;
  while (idx < items.length) {
    const cur = items[idx];
    if (cur.role === "assistant" && Array.isArray(cur.tool_calls) && cur.tool_calls.length > 0) {
      const callIds = new Set(cur.tool_calls.map((c) => c.id));
      const run: T[] = [cur];
      let j = idx + 1;
      while (j < items.length && items[j].role === "tool") {
        const tcId = items[j].tool_call_id;
        if (tcId && !callIds.has(tcId)) break;
        run.push(items[j]);
        j++;
      }
      groups.push({ items: run, chars: totalConversationChars(run) });
      idx = j;
    } else {
      groups.push({ items: [cur], chars: totalConversationChars([cur]) });
      idx++;
    }
  }
  return groups;
}

function recordAssistantToolMetadata(
  toolCalls: NonNullable<ChatCompressionMessage["tool_calls"]>,
  editedFiles: Map<string, string>,
  confirmedRefs: Set<string>
): void {
  for (const tc of toolCalls) {
    const name = tc.function?.name || "tool";
    try {
      const args = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
      const p = typeof args.path === "string" ? args.path.trim() : "";
      if (!p) continue;
      if (name === "edit_file" || name === "write_file") {
        let sym = editedFiles.get(p) || "";
        const body =
          typeof args.content === "string"
            ? args.content
            : typeof args.replacement === "string"
              ? args.replacement
              : "";
        if (body) {
          const prunedSymMatch = /\|\s*symbols:\s*([^\]]+)\]/i.exec(body);
          sym = prunedSymMatch ? prunedSymMatch[1].trim() : extractCodeSymbolManifest(body, p) || sym;
        }
        editedFiles.set(p, sym);
      } else {
        const s = args.start_line ?? args.startLine;
        confirmedRefs.add(s ? `${p}:${String(s)}` : p);
      }
    } catch {
      // Ignore malformed args
    }
  }
}

function extractCommandPreview(txt: string): string {
  if (txt.startsWith("{")) {
    try {
      const parsed = JSON.parse(txt) as { output?: unknown };
      if (typeof parsed.output === "string" && parsed.output.trim()) {
        return parsed.output.replace(/\s+/g, " ").trim().slice(-150);
      }
    } catch {
      return "";
    }
  }
  if (txt.startsWith("[Micro-Compacted run_command")) {
    return txt.slice(-150);
  }
  return "";
}

function recordToolOutcomeFact<T extends ChatCompressionMessage>(
  msg: T,
  txt: string,
  metaMap: Map<string, { name: string; target: string }>,
  commandFindings: string[],
  activeErrors: string[]
): void {
  if (/"ok"\s*:\s*false|"exitCode"\s*:\s*[1-9]/.test(txt)) {
    activeErrors.push(txt.replace(/\s+/g, " ").slice(-240));
    return;
  }
  const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
  if (meta?.name !== "run_command" || !meta.target) return;
  const preview = extractCommandPreview(txt);
  if (preview) commandFindings.push(`[cmd] ${meta.target.slice(0, 70)} => ${preview}`);
}

function buildDeterministicSemanticSummary<T extends ChatCompressionMessage>(
  droppedMessages: T[],
  deadEnds: DeadEndEntry[]
): string {
  const userGoals: string[] = [];
  const editedFiles = new Map<string, string>();
  const confirmedRefs = new Set<string>();
  const commandFindings: string[] = [];
  const activeErrors: string[] = [];
  const metaMap = buildToolCallMetaMap(droppedMessages);

  for (const msg of droppedMessages) {
    const txt = extractContentText(msg.content).trim();
    if (msg.role === "user" && txt) {
      userGoals.push(txt.replace(/\s+/g, " ").slice(0, 260));
    } else if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      recordAssistantToolMetadata(msg.tool_calls, editedFiles, confirmedRefs);
    } else if (msg.role === "tool" && txt) {
      recordToolOutcomeFact(msg, txt, metaMap, commandFindings, activeErrors);
    }
  }

  const goalBlock = userGoals.length > 0 ? userGoals.slice(-2).join(" | ") : "(continue active task)";
  const findingLines = [
    ...Array.from(confirmedRefs).slice(-12).map((r) => `- ${r}`),
    ...commandFindings.slice(-6).map((c) => `- ${c}`),
  ];
  const findingsBlock = findingLines.length > 0 ? findingLines.join("\n") : "- (none recorded in compacted span)";
  const editsBlock =
    editedFiles.size > 0
      ? Array.from(editedFiles.entries()).map(([f, sym]) => (sym ? `- ${f} (${sym})` : `- ${f}`)).join("\n")
      : "- (no file edits applied yet)";
  const deadEndsBlock =
    deadEnds.length > 0
      ? deadEnds.map((d) => `- [${d.tool}] ${d.target} -> FAILED: ${d.reason}`).join("\n")
      : "- (none)";
  const errorsBlock =
    activeErrors.length > 0 ? activeErrors.slice(-3).map((e) => `- ${e}`).join("\n") : "- (none)";
  const nextHint =
    editedFiles.size === 0
      ? "Synthesize root cause from confirmed files, apply minimal surgical edit_file, and verify with tests."
      : "Continue iterating on the latest verification/test feedback without re-reading unchanged files.";

  return [
    '<context_summary tier="semantic">',
    `<goal>\n${goalBlock}\n</goal>`,
    `<confirmed_findings>\n${findingsBlock}\n</confirmed_findings>`,
    `<files_edited>\n${editsBlock}\n</files_edited>`,
    `<failed_hypotheses note="DO NOT RETRY THESE DEAD ENDS">\n${deadEndsBlock}\n</failed_hypotheses>`,
    `<active_errors>\n${errorsBlock}\n</active_errors>`,
    `<next_action>\n${nextHint}\n</next_action>`,
    "</context_summary>",
  ].join("\n");
}

function buildCompactTranscript<T extends ChatCompressionMessage>(droppedMessages: T[]): string {
  const lines: string[] = [];
  for (const m of droppedMessages) {
    const txt = extractContentText(m.content).replace(/\s+/g, " ").trim();
    if (m.role === "user" && txt) {
      lines.push(`USER: ${txt.slice(0, 450)}`);
    } else if (m.role === "assistant") {
      const tcNames = Array.isArray(m.tool_calls)
        ? m.tool_calls.map((c) => `${c.function?.name || "tool"}(${(c.function?.arguments || "").slice(0, 120)})`).join("; ")
        : "";
      lines.push(`ASSISTANT: ${txt.slice(0, 320)}${tcNames ? ` [CALLS: ${tcNames}]` : ""}`);
    } else if (m.role === "tool" && txt) {
      lines.push(`TOOL(${getMsgName(m) || m.tool_call_id || "res"}): ${txt.slice(0, 320)}`);
    }
  }
  return lines.join("\n").slice(-16_000);
}

function trimOversizedTailOutputs<T extends ChatCompressionMessage>(
  compressed: T[],
  tailStartIdx: number,
  maxChars: number
): void {
  if (totalConversationChars(compressed) <= Math.round(maxChars * 0.9)) return;
  for (let i = tailStartIdx; i < compressed.length; i++) {
    const m = compressed[i];
    if (m.role !== "tool" || typeof m.content !== "string" || m.content.length <= 4_500) continue;
    const isErr = /"ok"\s*:\s*false\b|"exitCode"\s*:\s*[1-9]|^Error\s*\(/i.test(m.content.slice(0, 220));
    const cap = isErr ? 6_000 : 4_000;
    if (m.content.length <= cap) continue;
    if (m.content.startsWith("{")) {
      try {
        const parsed = JSON.parse(m.content) as {
          command?: unknown;
          exitCode?: unknown;
          output?: unknown;
          failureKind?: unknown;
          testName?: unknown;
          firstRepoFrame?: unknown;
          originalLines?: unknown;
          spillId?: unknown;
        };
        if (typeof parsed.output === "string" && (typeof parsed.command === "string" || typeof parsed.exitCode === "number")) {
          const compacted = compactTerminalLog({
            command: typeof parsed.command === "string" ? parsed.command : "run_command",
            exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : isErr ? 1 : 0,
            output: parsed.output,
            maxChars: Math.min(cap, 1200),
            failureKind: typeof parsed.failureKind === "string" ? parsed.failureKind : undefined,
            testName: typeof parsed.testName === "string" ? parsed.testName : undefined,
            firstRepoFrame: typeof parsed.firstRepoFrame === "string" ? parsed.firstRepoFrame : undefined,
            originalLines: typeof parsed.originalLines === "number" ? parsed.originalLines : undefined,
            spillId: typeof parsed.spillId === "string" ? parsed.spillId : undefined,
          });
          compressed[i] = { ...m, content: compacted.summary };
          continue;
        }
      } catch {
        // Fall through to generic head+tail trim
      }
    }
    const headLen = Math.round(cap * 0.6);
    const tailLen = Math.round(cap * 0.32);
    const omitted = m.content.length - headLen - tailLen;
    compressed[i] = {
      ...m,
      content: `${m.content.slice(0, headLen)}\n... [Compaction tail-trim: ${omitted} middle chars omitted] ...\n${m.content.slice(-tailLen)}`,
    };
  }
}

async function resolveSummaryBlock<T extends ChatCompressionMessage>(
  droppedMessages: T[],
  deterministicDraft: string,
  llmSummarize?: (transcriptText: string, deterministicDraft: string) => Promise<string | null>
): Promise<{ summaryBlock: string; usedLlm: boolean }> {
  if (!llmSummarize) return { summaryBlock: deterministicDraft, usedLlm: false };
  try {
    const llmOut = await llmSummarize(buildCompactTranscript(droppedMessages), deterministicDraft);
    const trimmed = llmOut?.trim() || "";
    if (trimmed.length >= 80) {
      const wrapped = trimmed.includes("<context_summary")
        ? trimmed
        : `<context_summary tier="semantic-llm">\n${trimmed}\n</context_summary>`;
      return { summaryBlock: wrapped, usedLlm: true };
    }
  } catch {
    // Fall back cleanly to deterministic summary
  }
  return { summaryBlock: deterministicDraft, usedLlm: false };
}

function assembleCompressedMessages<T extends ChatCompressionMessage>(
  systemHead: T[],
  droppedMessages: T[],
  keptTail: AtomicGroup<T>[],
  summaryBlock: string,
  maxChars: number
): T[] {
  const tailHasUser = keptTail.some((g) => g.items.some((i) => i.role === "user"));
  const lastDroppedUser = [...droppedMessages].reverse().find((m) => m.role === "user") ?? null;
  const summaryMsg = {
    role: "system",
    content: `${summaryBlock}\n\n(Internal memory snapshot only — NEVER echo or output <context_summary> tags to the user; answer the user's request directly in natural prose.)`,
  } as T;

  const compressed: T[] = [...systemHead, summaryMsg];
  if (!tailHasUser && lastDroppedUser) compressed.push(lastDroppedUser);
  for (const grp of keptTail) compressed.push(...grp.items);

  const tailItemCount = keptTail.reduce((acc, g) => acc + g.items.length, 0);
  trimOversizedTailOutputs(compressed, Math.max(systemHead.length + 1, compressed.length - tailItemCount), maxChars);
  return compressed;
}

export async function semanticCompactConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  options?: {
    maxChars?: number;
    force?: boolean;
    keepRecentGroups?: number;
    llmSummarize?: (transcriptText: string, deterministicDraft: string) => Promise<string | null>;
  }
): Promise<SemanticCompactResult<T>> {
  const maxChars = options?.maxChars ?? 72_000;
  const keepRecentGroups = Math.max(2, options?.keepRecentGroups ?? 3);

  const micro = microCompactConversationHistory(messages, {
    keepRecentMessages: Math.max(6, keepRecentGroups * 2),
  });
  const working = micro.messages;
  const beforeChars = totalConversationChars(messages);

  const noSemanticChange = (): SemanticCompactResult<T> => ({
    messages: working, compacted: micro.compactedCount > 0, usedLlm: false, droppedGroups: 0,
    beforeChars, afterChars: totalConversationChars(working), savedPct: micro.savedPct,
    deadEndsCount: 0, summaryBlock: "",
  });

  if (!options?.force && totalConversationChars(working) <= maxChars) return noSemanticChange();

  const systemHead = working[0]?.role === "system" ? [working[0]] : [];
  const groups = buildAtomicGroups(working.slice(systemHead.length));
  if (groups.length <= keepRecentGroups) return noSemanticChange();

  const keptTail = groups.slice(-keepRecentGroups);
  while (keptTail.length > 1 && keptTail[0].items[0]?.role === "tool") keptTail.shift();
  const droppedCount = groups.length - keptTail.length;
  if (droppedCount <= 0) return noSemanticChange();

  const droppedMessages = groups.slice(0, droppedCount).flatMap((g) => g.items);
  const deadEnds = extractDeadEndLedger(droppedMessages, 10);
  const mustKeepFacts = extractMustKeepFacts([...systemHead, ...droppedMessages]);
  const mustKeepBlock = formatMustKeepBlock(mustKeepFacts);
  const deterministicDraft = buildDeterministicSemanticSummary(droppedMessages, deadEnds);
  const { summaryBlock: rawSummaryBlock, usedLlm } = await resolveSummaryBlock(
    droppedMessages,
    deterministicDraft,
    options?.llmSummarize
  );
  // Strip any duplicate <must_keep_facts> from freeform summary and re-attach authoritative block once
  const cleanSummary = rawSummaryBlock.replace(/<must_keep_facts[\s\S]*?<\/must_keep_facts>\s*/gi, "").trim();
  const summaryBlock = mustKeepBlock ? `${mustKeepBlock}\n\n${cleanSummary}` : cleanSummary;

  const compressed = assembleCompressedMessages(systemHead, droppedMessages, keptTail, summaryBlock, maxChars);
  const afterChars = totalConversationChars(compressed);
  const savedPct = beforeChars > 0 ? Math.max(0, Math.round(((beforeChars - afterChars) / beforeChars) * 100)) : 0;
  return {
    messages: compressed, compacted: true, usedLlm, droppedGroups: droppedCount,
    beforeChars, afterChars, savedPct, deadEndsCount: deadEnds.length, summaryBlock,
  };
}
