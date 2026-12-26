import {
  DSML_CLOSE_PREFIX,
  DSML_PREFIX,
  HIDDEN_BLOCK_PAIRS,
  PARTIAL_OPEN_PREFIXES,
  STRAY_CONTROL_TAG_RE,
} from "./types";

/**
 * Checks whether the tail of `buf` could be the incomplete beginning of a control tag
 * (e.g. `<`, `<t`, `<to`, `<tool_call`, `<function=`, `< | | DSML`).
 */
function findPotentialTagHoldbackIndex(buf: string): number {
  const lastLt = buf.lastIndexOf("<");
  if (lastLt === -1) return buf.length;
  const tail = buf.slice(lastLt);
  if (tail.includes(">") || tail.length > 48) return buf.length;
  if (/^<\/?\s*[｜|]/.test(tail)) return lastLt;

  const lowerTail = tail.toLowerCase();
  for (const prefix of PARTIAL_OPEN_PREFIXES) {
    if (prefix.startsWith(lowerTail) || lowerTail.startsWith(prefix)) {
      return lastLt;
    }
  }
  return buf.length;
}

function findEarliestHiddenBlock(pending: string): {
  idx: number;
  len: number;
  close: RegExp;
} | null {
  let earliestIdx = -1;
  let earliestLen = 0;
  let earliestClose: RegExp | null = null;

  for (const pair of HIDDEN_BLOCK_PAIRS) {
    const m = pair.open.exec(pending);
    if (m && (earliestIdx === -1 || m.index < earliestIdx)) {
      earliestIdx = m.index;
      earliestLen = m[0].length;
      earliestClose = pair.close;
    }
  }
  return earliestIdx !== -1 && earliestClose
    ? { idx: earliestIdx, len: earliestLen, close: earliestClose }
    : null;
}

/**
 * Stateful real-time token sanitizer.
 * Intercepts `<think>`, `<thought>`, `<reasoning>`, `<tool_call>`, `<function=...>`,
 * `<function_call>`, and `<invoke>` blocks BEFORE they ever stream to the UI,
 * while keeping the complete `rawText` available for fallback tool-call extraction.
 */
export class StreamSanitizer {
  private pending = "";
  private activeCloseRe: RegExp | null = null;
  private inCodeFence = false;
  public rawText = "";
  public visibleText = "";
  public interceptedControlBlock = false;

  push(chunk: string): string {
    if (!chunk) return "";
    this.rawText += chunk;
    this.pending += chunk;
    return this.drain(false);
  }

  flush(): string {
    return this.drain(true);
  }

  private updateFenceState(emitted: string) {
    const matches = emitted.match(/```/g);
    if (matches && matches.length % 2 === 1) {
      this.inCodeFence = !this.inCodeFence;
    }
  }

  private consumeActiveClose(isFinal: boolean): boolean {
    if (!this.activeCloseRe) return false;
    const closeMatch = this.activeCloseRe.exec(this.pending);
    if (closeMatch) {
      this.pending = this.pending.slice(closeMatch.index + closeMatch[0].length);
      this.activeCloseRe = null;
      return true;
    }
    if (!isFinal && this.pending.length > 64) {
      this.pending = this.pending.slice(-64);
    } else if (isFinal) {
      this.pending = "";
    }
    return false;
  }

  private stripNextStrayTag(): { consumed: boolean; emitted: string } {
    if (this.inCodeFence) return { consumed: false, emitted: "" };
    const strayMatch = STRAY_CONTROL_TAG_RE.exec(this.pending);
    STRAY_CONTROL_TAG_RE.lastIndex = 0;
    if (!strayMatch) return { consumed: false, emitted: "" };
    const before = this.pending.slice(0, strayMatch.index);
    this.updateFenceState(before);
    this.pending = this.pending.slice(strayMatch.index + strayMatch[0].length);
    this.interceptedControlBlock = true;
    return { consumed: true, emitted: before };
  }

  private drain(isFinal: boolean): string {
    let out = "";

    while (this.pending.length > 0) {
      if (this.activeCloseRe) {
        if (this.consumeActiveClose(isFinal)) continue;
        break;
      }

      const hidden = findEarliestHiddenBlock(this.pending);
      if (hidden) {
        const before = this.pending.slice(0, hidden.idx);
        if (before) {
          const cleaned = this.inCodeFence ? before : before.replace(STRAY_CONTROL_TAG_RE, "");
          out += cleaned;
          this.updateFenceState(cleaned);
        }
        this.pending = this.pending.slice(hidden.idx + hidden.len);
        this.activeCloseRe = hidden.close;
        this.interceptedControlBlock = true;
        continue;
      }

      const stray = this.stripNextStrayTag();
      if (stray.consumed) {
        out += stray.emitted;
        continue;
      }

      if (isFinal) {
        const finalPiece = this.inCodeFence
          ? this.pending
          : this.pending.replace(STRAY_CONTROL_TAG_RE, "");
        out += finalPiece;
        this.updateFenceState(finalPiece);
        this.pending = "";
        break;
      }

      const safeEnd = findPotentialTagHoldbackIndex(this.pending);
      if (safeEnd > 0) {
        const safe = this.pending.slice(0, safeEnd);
        out += safe;
        this.updateFenceState(safe);
        this.pending = this.pending.slice(safeEnd);
      }
      break;
    }

    this.visibleText += out;
    return out;
  }
}

/**
 * Strips any legacy leaked `<think>`, `<tool_call>`, or `<function=...>` blocks
 * from stored assistant messages before feeding conversation history back to an LLM
 * so models do not imitate broken formatting from prior turns.
 */
export function sanitizeHistoryAssistantText(text: string): string {
  if (!text) return "";
  const dsmlBlockRe = new RegExp(
    `${DSML_PREFIX}(?:function_calls|calls|invoke)\\b[^>]*>[\\s\\S]*?(?:${DSML_CLOSE_PREFIX}(?:function_calls|calls|invoke)\\s*>|$)`,
    "gi"
  );
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, "")
    .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<additional_metadata\b[^>]*>[\s\S]*?(?:<\/additional_metadata>|$)/gi, "")
    .replace(/<system_message\b[^>]*>[\s\S]*?(?:<\/system_message>|$)/gi, "")
    .replace(/<ephemeral_message\b[^>]*>[\s\S]*?(?:<\/ephemeral_message>|$)/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi, "")
    .replace(/<function_call\b[^>]*>[\s\S]*?(?:<\/function_call>|$)/gi, "")
    .replace(/<function\s*=\s*[^>]+>[\s\S]*?(?:<\/function>|$)/gi, "")
    .replace(dsmlBlockRe, "")
    .replace(STRAY_CONTROL_TAG_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const META_SELF_TALK_LINE_RE =
  /^(?:oops|aha\s*[—–-]\s*wait|wait\s*:|whoops|let'?s\s+send\s+cleanly|let\s+me\s+(?:fix|remove|strip)\s+that\s+(?:stray|extra)|remove\s+that\s+(?:stray|extra))\b[^\n]{0,180}$/i;

/**
 * Strips stray short meta self-correction scratchpad lines emitted by reasoning models
 * right before fixing a `<tool_call>` tag so internal formatting hiccups never leak.
 */
export function stripMetaSelfTalk(text: string): string {
  if (!text || !text.trim()) return "";
  const withoutInternalXml = text
    .replace(/<context_summary\b[^>]*>[\s\S]*?<\/context_summary>/gi, "")
    .replace(/<\/?context_summary\b[^>]*>/gi, "")
    .replace(/<additional_metadata\b[^>]*>[\s\S]*?(?:<\/additional_metadata>|$)/gi, "")
    .replace(/<system_message\b[^>]*>[\s\S]*?(?:<\/system_message>|$)/gi, "")
    .replace(/<ephemeral_message\b[^>]*>[\s\S]*?(?:<\/ephemeral_message>|$)/gi, "")
    .replace(/<\/?(?:additional_metadata|system_message|ephemeral_message|user_request)\b[^>]*>/gi, "");
  const lines = withoutInternalXml.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const t = line.trim();
    return !t || !META_SELF_TALK_LINE_RE.test(t);
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Extracts clean, user-facing interleaved live-update prose emitted right before
 * a tool call. Filters out raw markup, JSON/code blocks, safety-classifier noise, and meta self-talk.
 */
export function extractCleanLiveUpdateText(raw: string): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = stripMetaSelfTalk(raw)
    .replace(/<tool_call[\s\S]*$/i, "")
    .replace(/<function\s*=[\s\S]*$/i, "")
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .trim();
  if (cleaned.length < 12) return null;
  if (/^\s*Safety:\s*(?:Safe|Unsafe)\b/i.test(cleaned)) return null;
  if (/^\s*[{[]\s*"/.test(cleaned)) return null;
  if (cleaned.includes("```")) return null;
  if (cleaned.length <= 650) return cleaned;
  const sliced = cleaned.slice(0, 650);
  const lastPeriod = Math.max(
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf("!\n"),
    sliced.lastIndexOf("?\n")
  );
  if (lastPeriod >= 280) {
    return sliced.slice(0, lastPeriod + 1).trim();
  }
  return `${sliced.trimEnd()}…`;
}
