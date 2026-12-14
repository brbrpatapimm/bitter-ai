import type OpenAI from "openai";
import {
  totalConversationChars,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import { extractCodeSymbolManifest } from "@/lib/efficiency-engine";

export interface DeadEndEntry {
  tool: string;
  target: string;
  reason: string;
}

export interface MicroCompactResult<T extends ChatCompressionMessage> {
  messages: T[];
  compactedCount: number;
  beforeChars: number;
  afterChars: number;
  savedPct: number;
}

export interface SemanticCompactResult<T extends ChatCompressionMessage> {
  messages: T[];
  compacted: boolean;
  usedLlm: boolean;
  droppedGroups: number;
  beforeChars: number;
  afterChars: number;
  savedPct: number;
  deadEndsCount: number;
  summaryBlock: string;
}

export interface ContextBudgetStats {
  usedChars: number;
  maxChars: number;
  estTokens: number;
  maxTokens: number;
  usagePct: number;
  level: "ok" | "warm" | "critical";
}

const MICRO_COMPACTABLE_READ_TOOLS = new Set([
  "read_file",
  "search_code",
  "list_files",
  "find_symbol",
  "repo_map",
  "find_callers",
  "read_symbol",
  "semantic_code_search",
  "lsp_query",
  "web_search",
  "scrape_url",
  "get_dependency_graph",
  "git_inspect",
]);

const MCP_READONLY_MICRO_COMPACT_RE =
  /^mcp__[a-z0-9_-]+?__(?:get_|list_|read_|search_|find_|dump_|inspect_|check_|recall_|query_|script_grep|gc_scan|describe_|fetch_|browse_|view_|show_|preview_|ping$)/i;

const MCP_MUTATING_EXCLUDE_RE =
  /^mcp__[a-z0-9_-]+?__(?:write_|edit_|create_|update_|delete_|remove_|execute|eval$|live_reload|fire_remote|send_input|click_|type_|set_|inject|launch_)/i;

/**
 * Returns true if a tool is a read-only exploration tool (built-in or MCP) whose
 * stale bulky payload (>3 steps old) can be safely micro-compacted into a 1-line
 * provenance stub without losing edits, commands, or active error state.
 */
export function isMicroCompactableReadTool(toolName: string): boolean {
  if (!toolName) return false;
  if (MICRO_COMPACTABLE_READ_TOOLS.has(toolName)) return true;
  return MCP_READONLY_MICRO_COMPACT_RE.test(toolName) && !MCP_MUTATING_EXCLUDE_RE.test(toolName);
}

function getMsgName(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const val = (msg as Record<string, unknown>).name;
  return typeof val === "string" ? val : "";
}

function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "text" in part) {
        return typeof (part as { text?: unknown }).text === "string"
          ? ((part as { text: string }).text)
          : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function buildToolCallMetaMap<T extends ChatCompressionMessage>(
  messages: T[]
): Map<string, { name: string; target: string }> {
  const map = new Map<string, { name: string; target: string }>();
  for (const msg of messages) {
    if (msg.role !== "assistant" || !Array.isArray(msg.tool_calls)) continue;
    for (const tc of msg.tool_calls) {
      const id = tc.id;
      const name = tc.function?.name ?? "";
      if (!id || !name) continue;
      let target = "";
      try {
        const parsed = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
        const rawPath =
          parsed.path ??
          parsed.filePath ??
          parsed.file_path ??
          parsed.script ??
          parsed.instance ??
          parsed.target ??
          parsed.name ??
          parsed.code ??
          parsed.query ??
          parsed.pattern ??
          parsed.symbol ??
          parsed.command;
        if (typeof rawPath === "string" && rawPath.trim()) {
          target = rawPath.trim().replace(/\s+/g, " ").slice(0, 90);
        }
        const s = parsed.start_line ?? parsed.startLine;
        const e = parsed.end_line ?? parsed.endLine;
        if (s || e) {
          target = `${target} L${s ?? 1}-${e ?? "end"}`.trim();
        }
      } catch {
        // Ignore unparseable args
      }
      map.set(id, { name, target });
    }
  }
  return map;
}

/**
 * Extracts a deduplicated Dead-End Ledger of failed commands, rejected edits,
 * and failing verifications from conversation history so compaction NEVER loses
 * track of approaches that already failed.
 */
export function extractDeadEndLedger<T extends ChatCompressionMessage>(
  messages: T[],
  maxEntries = 10
): DeadEndEntry[] {
  const metaMap = buildToolCallMetaMap(messages);
  const entries: DeadEndEntry[] = [];
  const seen = new Set<string>();

  for (const msg of messages) {
    if (msg.role !== "tool") continue;
    const text = extractContentText(msg.content);
    if (!text) continue;
    const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
    const toolName = meta?.name || getMsgName(msg) || "tool";
    let target = meta?.target || "";
    let reason = "";

    if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (parsed.ok === false || (typeof parsed.exitCode === "number" && parsed.exitCode !== 0)) {
          if (typeof parsed.command === "string" && parsed.command.trim()) {
            target = parsed.command.trim().replace(/\s+/g, " ").slice(0, 90);
          } else if (typeof parsed.path === "string" && parsed.path.trim()) {
            target = parsed.path.trim().slice(0, 90);
          }
          const errRaw =
            typeof parsed.error === "string"
              ? parsed.error
              : typeof parsed.output === "string"
                ? parsed.output.slice(-220)
                : `exitCode=${String(parsed.exitCode ?? "error")}`;
          reason = errRaw.replace(/\s+/g, " ").trim().slice(0, 180);
        }
      } catch {
        // Non-JSON payload
      }
    } else if (/^(?:Error|Failed|Edit failed|Command timed out)/i.test(text.trim())) {
      reason = text.replace(/\s+/g, " ").trim().slice(0, 180);
    }

    if (!reason) continue;
    const dedupeKey = `${toolName}|${target.slice(0, 50)}|${reason.slice(0, 70)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    entries.push({ tool: toolName, target: target || "(no target)", reason });
  }

  return entries.slice(-maxEntries);
}

/**
 * Tier 1 — Micro-Compaction (Zero-LLM, <2ms, ACP-safe):
 * Replaces stale (>keepRecentMessages old) bulky read-only exploration tool outputs
 * (`read_file`, `search_code`, `find_symbol`, etc.) with crisp 1-line stubs preserving
 * exact path/query provenance & `tool_call_id` while keeping recent reads, all edits,
 * and all failing command/verification outputs 100% intact.
 */
export function microCompactConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  options?: {
    keepRecentMessages?: number;
    minToolCharsToPrune?: number;
  }
): MicroCompactResult<T> {
  const beforeChars = totalConversationChars(messages);
  const keepRecent = Math.max(4, options?.keepRecentMessages ?? 10);
  const minChars = Math.max(400, options?.minToolCharsToPrune ?? 900);

  if (messages.length <= keepRecent + 2) {
    return {
      messages,
      compactedCount: 0,
      beforeChars,
      afterChars: beforeChars,
      savedPct: 0,
    };
  }

  const metaMap = buildToolCallMetaMap(messages);
  const cutoffIdx = messages.length - keepRecent;
  const next: T[] = messages.slice();
  let compactedCount = 0;

  for (let i = 1; i < cutoffIdx; i++) {
    const msg = next[i];
    if (msg.role !== "tool" || typeof msg.content !== "string") continue;
    if (msg.content.length < minChars) continue;
    if (msg.content.startsWith("[Micro-Compacted ")) continue;

    const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
    const toolName = meta?.name || getMsgName(msg) || "";

    // Stale successful `run_command` outputs (e.g. 24KB javap/Get-ChildItem dumps) are the #1 cause
    // of Tier-2 compaction thrashing. Micro-compact ONLY exitCode === 0 outputs while keeping every
    // failing command (exitCode !== 0) and recent commands 100% intact.
    if (toolName === "run_command" && msg.content.length >= Math.max(minChars, 1_400)) {
      if (msg.content.startsWith("{")) {
        try {
          const parsed = JSON.parse(msg.content) as Record<string, unknown>;
          const isCleanSuccess =
            parsed.exitCode === 0 &&
            parsed.ok !== false &&
            parsed.blocked !== true &&
            parsed.executed !== false;
          if (isCleanSuccess) {
            const outStr = typeof parsed.output === "string" ? parsed.output : "";
            const head = outStr.slice(0, 220).replace(/\s+/g, " ").trim();
            const tail =
              outStr.length > 480 ? outStr.slice(-220).replace(/\s+/g, " ").trim() : "";
            const snippet = tail ? `head: ${head} ... tail: ${tail}` : `output: ${head}`;
            const targetLabel = meta?.target ? `("${meta.target}")` : "";
            next[i] = {
              ...msg,
              content: `[Micro-Compacted run_command${targetLabel} exit=0 — ${msg.content.length} chars pruned; ${snippet}]`,
            };
            compactedCount += 1;
          }
        } catch {
          // Leave unparseable run_command payload intact
        }
      }
      continue;
    }

    if (!isMicroCompactableReadTool(toolName)) continue;

    // Never prune genuine error payloads so error context stays intact
    if (/"ok"\s*:\s*false\b|^Error\s*\(/i.test(msg.content.slice(0, 160))) continue;

    const targetLabel = meta?.target ? `("${meta.target}")` : "";
    const firstLine = msg.content.split(/\r?\n/, 1)[0]?.trim().slice(0, 110) || "";
    const headerNote = firstLine.startsWith("[Lines ") ? ` ${firstLine}` : "";
    next[i] = {
      ...msg,
      content: `[Micro-Compacted ${toolName}${targetLabel}${headerNote} — ${msg.content.length} chars pruned for context purity; re-read exact line range if needed]`,
    };
    compactedCount += 1;
  }

  const afterChars = totalConversationChars(next);
  const savedPct =
    beforeChars > 0 ? Math.max(0, Math.round(((beforeChars - afterChars) / beforeChars) * 100)) : 0;

  return {
    messages: compactedCount > 0 ? next : messages,
    compactedCount,
    beforeChars,
    afterChars,
    savedPct,
  };
}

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

function buildDeterministicSemanticSummary<T extends ChatCompressionMessage>(
  droppedMessages: T[],
  deadEnds: DeadEndEntry[]
): string {
  const userGoals: string[] = [];
  const editedFiles = new Map<string, string>();
  const confirmedRefs = new Set<string>();
  const commandFindings: string[] = [];
  const activeErrors: string[] = [];
  const recentActions: string[] = [];
  const metaMap = buildToolCallMetaMap(droppedMessages);

  for (const msg of droppedMessages) {
    const txt = extractContentText(msg.content).trim();
    if (msg.role === "user" && txt) {
      userGoals.push(txt.replace(/\s+/g, " ").slice(0, 260));
    } else if (msg.role === "assistant") {
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) {
          const name = tc.function?.name || "tool";
          try {
            const args = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
            const p = typeof args.path === "string" ? args.path.trim() : "";
            if ((name === "edit_file" || name === "write_file") && p) {
              let sym = editedFiles.get(p) || "";
              const body =
                typeof args.content === "string"
                  ? args.content
                  : typeof args.replacement === "string"
                    ? args.replacement
                    : "";
              if (body) {
                const prunedSymMatch = /\|\s*symbols:\s*([^\]]+)\]/i.exec(body);
                if (prunedSymMatch) {
                  sym = prunedSymMatch[1].trim();
                } else {
                  const extracted = extractCodeSymbolManifest(body, p);
                  if (extracted) sym = extracted;
                }
              }
              editedFiles.set(p, sym);
            } else if (p) {
              const s = args.start_line ?? args.startLine;
              confirmedRefs.add(s ? `${p}:${String(s)}` : p);
            }
          } catch {
            // Ignore malformed args
          }
        }
        recentActions.push(msg.tool_calls.map((c) => c.function?.name || "tool").join(", "));
      } else if (txt) {
        recentActions.push(txt.replace(/\s+/g, " ").slice(0, 160));
      }
    } else if (msg.role === "tool" && txt) {
      if (/"ok"\s*:\s*false|"exitCode"\s*:\s*[1-9]/.test(txt)) {
        activeErrors.push(txt.replace(/\s+/g, " ").slice(-240));
      } else {
        const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
        if (meta?.name === "run_command" && meta.target) {
          let preview = "";
          if (txt.startsWith("{")) {
            try {
              const parsed = JSON.parse(txt) as { output?: unknown };
              if (typeof parsed.output === "string" && parsed.output.trim()) {
                preview = parsed.output.replace(/\s+/g, " ").trim().slice(-150);
              }
            } catch {
              // ignore
            }
          } else if (txt.startsWith("[Micro-Compacted run_command")) {
            preview = txt.slice(-150);
          }
          if (preview) {
            commandFindings.push(`[cmd] ${meta.target.slice(0, 70)} => ${preview}`);
          }
        }
      }
    }
  }

  const goalBlock = userGoals.length > 0 ? userGoals.slice(-2).join(" | ") : "(continue active task)";
  const findingLines = [
    ...Array.from(confirmedRefs).slice(-12).map((r) => `- ${r}`),
    ...commandFindings.slice(-6).map((c) => `- ${c}`),
  ];
  const findingsBlock =
    findingLines.length > 0
      ? findingLines.join("\n")
      : "- (none recorded in compacted span)";
  const editsBlock =
    editedFiles.size > 0
      ? Array.from(editedFiles.entries())
          .map(([f, sym]) => (sym ? `- ${f} (${sym})` : `- ${f}`))
          .join("\n")
      : "- (no file edits applied yet)";
  const deadEndsBlock =
    deadEnds.length > 0
      ? deadEnds.map((d) => `- [${d.tool}] ${d.target} -> FAILED: ${d.reason}`).join("\n")
      : "- (none)";
  const errorsBlock =
    activeErrors.length > 0
      ? activeErrors.slice(-3).map((e) => `- ${e}`).join("\n")
      : "- (none)";
  const nextHint =
    editedFiles.size === 0
      ? "Synthesize root cause from confirmed files, apply minimal surgical edit_file, and verify with tests."
      : "Continue iterating on the latest verification/test feedback without re-reading unchanged files.";

  return [
    "<context_summary tier=\"semantic\">",
    `<goal>\n${goalBlock}\n</goal>`,
    `<confirmed_findings>\n${findingsBlock}\n</confirmed_findings>`,
    `<files_edited>\n${editsBlock}\n</files_edited>`,
    `<failed_hypotheses note="DO NOT RETRY THESE DEAD ENDS">\n${deadEndsBlock}\n</failed_hypotheses>`,
    `<active_errors>\n${errorsBlock}\n</active_errors>`,
    `<next_action>\n${nextHint}\n</next_action>`,
    "</context_summary>",
  ].join("\n");
}

/**
 * Tier 2 — Structured LLM Semantic Auto-Compaction + Dead-End Ledger (`/compact` or budget overflow):
 * Keeps system prompt head + recent atomic tail intact, and condenses all older history into
 * a crisp 6-section `<context_summary>` using a fast non-CLI model (or deterministic fallback
 * when offline / fast-override).
 */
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
  const force = Boolean(options?.force);
  const keepRecentGroups = Math.max(2, options?.keepRecentGroups ?? 3);

  // Always apply Tier-1 micro-compaction first so recent context stays crisp
  const micro = microCompactConversationHistory(messages, {
    keepRecentMessages: Math.max(6, keepRecentGroups * 2),
  });
  const working = micro.messages;
  const beforeChars = totalConversationChars(messages);

  if (!force && totalConversationChars(working) <= maxChars) {
    const afterChars = totalConversationChars(working);
    return {
      messages: working,
      compacted: micro.compactedCount > 0,
      usedLlm: false,
      droppedGroups: 0,
      beforeChars,
      afterChars,
      savedPct: micro.savedPct,
      deadEndsCount: 0,
      summaryBlock: "",
    };
  }

  const systemHead = working[0]?.role === "system" ? [working[0]] : [];
  const body = working.slice(systemHead.length);
  const groups = buildAtomicGroups(body);

  if (groups.length <= keepRecentGroups) {
    const afterChars = totalConversationChars(working);
    return {
      messages: working,
      compacted: micro.compactedCount > 0,
      usedLlm: false,
      droppedGroups: 0,
      beforeChars,
      afterChars,
      savedPct: micro.savedPct,
      deadEndsCount: 0,
      summaryBlock: "",
    };
  }

  const keptTail = groups.slice(-keepRecentGroups);
  while (keptTail.length > 1 && keptTail[0].items[0]?.role === "tool") {
    keptTail.shift();
  }
  const droppedCount = groups.length - keptTail.length;
  if (droppedCount <= 0) {
    const afterChars = totalConversationChars(working);
    return {
      messages: working,
      compacted: micro.compactedCount > 0,
      usedLlm: false,
      droppedGroups: 0,
      beforeChars,
      afterChars,
      savedPct: micro.savedPct,
      deadEndsCount: 0,
      summaryBlock: "",
    };
  }

  const droppedMessages = groups.slice(0, droppedCount).flatMap((g) => g.items);
  const deadEnds = extractDeadEndLedger(droppedMessages, 10);
  const deterministicDraft = buildDeterministicSemanticSummary(droppedMessages, deadEnds);

  let summaryBlock = deterministicDraft;
  let usedLlm = false;

  if (options?.llmSummarize) {
    const transcriptLines: string[] = [];
    for (const m of droppedMessages) {
      const txt = extractContentText(m.content).replace(/\s+/g, " ").trim();
      if (m.role === "user" && txt) {
        transcriptLines.push(`USER: ${txt.slice(0, 450)}`);
      } else if (m.role === "assistant") {
        const tcNames = Array.isArray(m.tool_calls)
          ? m.tool_calls.map((c) => `${c.function?.name || "tool"}(${(c.function?.arguments || "").slice(0, 120)})`).join("; ")
          : "";
        transcriptLines.push(`ASSISTANT: ${txt.slice(0, 320)}${tcNames ? ` [CALLS: ${tcNames}]` : ""}`);
      } else if (m.role === "tool" && txt) {
        transcriptLines.push(`TOOL(${getMsgName(m) || m.tool_call_id || "res"}): ${txt.slice(0, 320)}`);
      }
    }
    const compactTranscript = transcriptLines.join("\n").slice(-16_000);
    try {
      const llmOut = await options.llmSummarize(compactTranscript, deterministicDraft);
      if (llmOut && llmOut.trim().length >= 80) {
        const trimmed = llmOut.trim();
        summaryBlock = trimmed.includes("<context_summary")
          ? trimmed
          : `<context_summary tier="semantic-llm">\n${trimmed}\n</context_summary>`;
        usedLlm = true;
      }
    } catch {
      // Fall back cleanly to deterministic 6-section summary
    }
  }

  const tailHasUser = keptTail.some((g) => g.items.some((i) => i.role === "user"));
  let lastDroppedUser: T | null = null;
  for (let i = droppedMessages.length - 1; i >= 0; i--) {
    if (droppedMessages[i].role === "user") {
      lastDroppedUser = droppedMessages[i];
      break;
    }
  }

  const summaryMsg = {
    role: "system",
    content: `${summaryBlock}\n\n(Internal memory snapshot only — NEVER echo or output <context_summary> tags to the user; answer the user's request directly in natural prose.)`,
  } as T;

  const compressed: T[] = [...systemHead, summaryMsg];
  if (!tailHasUser && lastDroppedUser) {
    compressed.push(lastDroppedUser);
  }
  for (const grp of keptTail) {
    compressed.push(...grp.items);
  }

  // Prevent compaction thrashing: if oversized tool payloads in keptTail still push compressed
  // history near/over maxChars, trim individual bulky tail tool outputs cleanly with Head+Tail
  // so afterChars drops safely below budget instead of re-triggering Tier-2 on the very next step.
  if (totalConversationChars(compressed) > Math.round(maxChars * 0.9)) {
    const tailItemCount = keptTail.reduce((acc, g) => acc + g.items.length, 0);
    const tailStartIdx = Math.max(systemHead.length + 1, compressed.length - tailItemCount);
    for (let i = tailStartIdx; i < compressed.length; i++) {
      const m = compressed[i];
      if (m.role !== "tool" || typeof m.content !== "string" || m.content.length <= 4_500) {
        continue;
      }
      const isErr = /"ok"\s*:\s*false\b|"exitCode"\s*:\s*[1-9]|^Error\s*\(/i.test(
        m.content.slice(0, 220)
      );
      const cap = isErr ? 6_000 : 4_000;
      if (m.content.length > cap) {
        const headLen = Math.round(cap * 0.6);
        const tailLen = Math.round(cap * 0.32);
        const omitted = m.content.length - headLen - tailLen;
        compressed[i] = {
          ...m,
          content: `${m.content.slice(0, headLen)}\n... [Compaction tail-trim: ${omitted} middle chars omitted] ...\n${m.content.slice(-tailLen)}`,
        };
      }
    }
  }

  const afterChars = totalConversationChars(compressed);
  const savedPct =
    beforeChars > 0 ? Math.max(0, Math.round(((beforeChars - afterChars) / beforeChars) * 100)) : 0;

  return {
    messages: compressed,
    compacted: true,
    usedLlm,
    droppedGroups: droppedCount,
    beforeChars,
    afterChars,
    savedPct,
    deadEndsCount: deadEnds.length,
    summaryBlock,
  };
}

/**
 * Builds an LLM-powered fast summarizer callback for `semanticCompactConversationHistory`.
 * Uses a fast non-CLI API model (never contends with Antigravity ACP) with a strict 10s timeout.
 */
export function buildFastSemanticSummarizer(opts: {
  modelId: string;
  getClient: (modelId: string) => { client: OpenAI; upstreamModel: string };
  signal?: AbortSignal;
  timeoutMs?: number;
}): (transcriptText: string, deterministicDraft: string) => Promise<string | null> {
  return async (transcriptText, deterministicDraft) => {
    const { client, upstreamModel } = opts.getClient(opts.modelId);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.min(Math.max(opts.timeoutMs ?? 10_000, 4_000), 18_000));
    const onParentAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onParentAbort, { once: true });
    try {
      const resp = await client.chat.completions.create(
        {
          model: upstreamModel,
          temperature: 0.1,
          max_tokens: 900,
          messages: [
            {
              role: "system",
              content:
                "You are a precision technical context compactor for an AI coding agent. Condense the earlier session into EXACTLY these 6 compact XML sections inside <context_summary tier=\"semantic-llm\">: <goal>, <confirmed_findings> (exact path:line facts), <files_edited>, <failed_hypotheses> (dead ends — DO NOT RETRY), <active_errors>, and <next_action>. Preserve concrete file paths, line numbers, symbols, and error messages verbatim. Be ultra-terse (<1,800 chars total).",
            },
            {
              role: "user",
              content: `Deterministic baseline facts:\n${deterministicDraft}\n\nEarlier step transcript:\n${transcriptText}`,
            },
          ],
        },
        { signal: ac.signal }
      );
      return resp.choices?.[0]?.message?.content?.trim() || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onParentAbort);
    }
  };
}

const VOLATILE_PROMPT_TAGS = [
  "current_time",
  "current_datetime",
  "episodic_memory",
  "repo_operational_rules",
  "active_skill",
  "resume_checkpoint",
  "fast_scout_brief",
];

/**
 * Prefix Cache Hygiene:
 * Reorders volatile per-turn XML blocks (datetime, recalled memories, dynamic repo rules,
 * fast-scout briefs) cleanly to the END of the system prompt so the static core prefix stays
 * byte-identical across turns and steps — maximizing provider KV / prompt cache hit rates.
 */
export function stabilizeSystemPromptForPrefixCache(systemPrompt: string): {
  prompt: string;
  staticPrefixChars: number;
  volatileSuffixChars: number;
} {
  if (!systemPrompt) {
    return { prompt: "", staticPrefixChars: 0, volatileSuffixChars: 0 };
  }
  let staticPart = systemPrompt;
  const volatileBlocks: string[] = [];

  for (const tag of VOLATILE_PROMPT_TAGS) {
    const re = new RegExp(`\\n?<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>\\n?`, "gi");
    staticPart = staticPart.replace(re, (match) => {
      const trimmed = match.trim();
      if (trimmed) volatileBlocks.push(trimmed);
      return "\n";
    });
  }

  const cleanStatic = staticPart.replace(/\n{3,}/g, "\n\n").trimEnd();
  if (volatileBlocks.length === 0) {
    return {
      prompt: cleanStatic,
      staticPrefixChars: cleanStatic.length,
      volatileSuffixChars: 0,
    };
  }
  const suffix = volatileBlocks.join("\n\n");
  return {
    prompt: `${cleanStatic}\n\n${suffix}`,
    staticPrefixChars: cleanStatic.length,
    volatileSuffixChars: suffix.length,
  };
}

/**
 * Computes live context budget utilization for UI Context Meter & compaction telemetry.
 */
export function computeContextBudgetStats<T extends ChatCompressionMessage>(
  messages: T[],
  maxChars: number
): ContextBudgetStats {
  const usedChars = totalConversationChars(messages);
  const safeMax = Math.max(8_000, maxChars);
  const usagePct = Math.min(100, Math.round((usedChars / safeMax) * 100));
  const estTokens = Math.round(usedChars / 4);
  const maxTokens = Math.round(safeMax / 4);
  const level: ContextBudgetStats["level"] =
    usagePct >= 82 ? "critical" : usagePct >= 60 ? "warm" : "ok";
  return {
    usedChars,
    maxChars: safeMax,
    estTokens,
    maxTokens,
    usagePct,
    level,
  };
}
