"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { completeMarkdown } from "@/components/ui/markdown";

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const SKIP_TAGS = new Set(["pre", "code", "script", "style", "svg", "kbd"]);

/**
 * Rehype plugin that splits ONLY brand-new tail text (after `noFadeChars`) outside code blocks
 * into word-level `<span class="bitter-word-fade">` elements.
 * Already-rendered text (`<= noFadeChars`) stays plain static text at opacity 1 so stream->saved
 * handoffs and mid-stream Markdown restructures NEVER flash from opacity 0 ("hilang dan timbul").
 */
function createRehypeWordFade(noFadeChars: number) {
  return function rehypeWordFade() {
    return (tree: HastNode) => {
      let charCursor = 0;

      const visit = (node: HastNode) => {
        if (!node.children || node.children.length === 0) return;
        if (node.type === "element" && node.tagName && SKIP_TAGS.has(node.tagName)) {
          return;
        }

        const nextChildren: HastNode[] = [];
        for (const child of node.children) {
          if (child.type === "text" && child.value) {
            const val = child.value;
            const nodeStart = charCursor;
            charCursor += val.length;

            // Entire text node was already painted earlier — keep static opacity 1 (no re-fade!)
            if (charCursor <= noFadeChars) {
              nextChildren.push(child);
              continue;
            }

            const splitOffset = Math.max(0, noFadeChars - nodeStart);
            if (splitOffset > 0) {
              nextChildren.push({ type: "text", value: val.slice(0, splitOffset) });
            }

            const tail = val.slice(splitOffset);
            const parts = tail.match(/\S+\s*|\s+/g);
            if (!parts) {
              if (tail) nextChildren.push({ type: "text", value: tail });
              continue;
            }
            for (const part of parts) {
              if (/^\s+$/.test(part)) {
                nextChildren.push({ type: "text", value: part });
              } else {
                nextChildren.push({
                  type: "element",
                  tagName: "span",
                  properties: { className: ["bitter-word-fade"] },
                  children: [{ type: "text", value: part }],
                });
              }
            }
          } else {
            visit(child);
            nextChildren.push(child);
          }
        }
        node.children = nextChildren;
      };

      visit(tree);
    };
  };
}

function estimateRenderedTextLen(md: string): number {
  if (!md) return 0;
  return md
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/```[a-zA-Z0-9_-]*\n?|```/g, "")
    .replace(/(^|\s)[#>*`~_-]{1,3}(?=\s|$)/gm, "$1")
    .replace(/\*\*|__|~~/g, "")
    .length;
}

const REMARK_PLUGINS = [remarkGfm];

/**
 * Splits a streaming Markdown buffer into an immutable completed block prefix and a
 * small live tail block at the last safe top-level `\n\n` boundary outside open code fences.
 * Keeps per-frame streaming Markdown parsing O(1) instead of re-parsing 10,000+ chars on every word.
 */
function splitStableMarkdownPrefix(md: string): { stablePrefix: string; liveTail: string } {
  if (!md || md.length < 320) {
    return { stablePrefix: "", liveTail: md };
  }

  let inFence = false;
  let fenceChar = "";
  let lastSafeSplit = -1;
  let i = 0;

  while (i < md.length) {
    const lineEnd = md.indexOf("\n", i);
    const end = lineEnd === -1 ? md.length : lineEnd;
    const line = md.slice(i, end).replace(/\r$/, "");
    const trimmed = line.trimStart();

    if (!inFence) {
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        inFence = true;
        fenceChar = trimmed.slice(0, 3);
      } else if (trimmed === "" && i > 0) {
        const nextStart = end + 1;
        if (nextStart < md.length) {
          const nextLineEnd = md.indexOf("\n", nextStart);
          const nextLine = md
            .slice(nextStart, nextLineEnd === -1 ? md.length : nextLineEnd)
            .replace(/\r$/, "");
          // Never split immediately before a table row or indented continuation line
          if (nextLine && !/^\s/.test(nextLine) && !nextLine.trimStart().startsWith("|")) {
            lastSafeSplit = nextStart;
          }
        }
      }
    } else if (trimmed.startsWith(fenceChar)) {
      inFence = false;
      fenceChar = "";
    }

    if (lineEnd === -1) break;
    i = lineEnd + 1;
  }

  if (lastSafeSplit < 200 || lastSafeSplit >= md.length) {
    return { stablePrefix: "", liveTail: md };
  }
  return {
    stablePrefix: md.slice(0, lastSafeSplit),
    liveTail: md.slice(lastSafeSplit),
  };
}

const StableMarkdownPrefix = React.memo(function StableMarkdownPrefix({
  content,
  components,
}: {
  content: string;
  components?: Components;
}) {
  if (!content) return null;
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
      {content}
    </ReactMarkdown>
  );
});

/**
 * Advances `cursor` forward by `wordCount` words (including trailing spaces/newlines)
 * so every reveal tick lands cleanly on a word boundary.
 */
function advanceByWords(text: string, cursor: number, wordCount: number): number {
  let pos = Math.min(cursor, text.length);
  for (let w = 0; w < wordCount && pos < text.length; w++) {
    // Consume leading whitespace if any
    while (pos < text.length && /\s/.test(text[pos])) {
      pos++;
    }
    // Consume the word characters (or a capped chunk for very long unbroken tokens/URLs)
    const wordStart = pos;
    while (pos < text.length && !/\s/.test(text[pos]) && pos - wordStart < 28) {
      pos++;
    }
    // Include single trailing space so punctuation/spacing feels cohesive
    if (pos < text.length && text[pos] === " ") {
      pos++;
    }
  }
  return Math.min(pos, text.length);
}

interface SmoothStreamingMarkdownProps {
  text: string;
  /** True while tokens are actively streaming from the server */
  streaming: boolean;
  /** Optional starting character offset ref for seamless handoff before first paint */
  initialRevealedLengthRef?: React.RefObject<number>;
  /** Reports current revealed length so parent can hand off seamlessly on stream completion */
  onRevealedLengthChange?: (length: number) => void;
  /** Called periodically as new words appear so scroll-to-bottom stays silky */
  onProgress?: () => void;
  /** Called once all text has finished gliding out after streaming ends */
  onComplete?: () => void;
  components?: Components;
}

/**
 * Gemini / Antigravity-style crisp word-by-word streaming Markdown renderer:
 * - Relaxed cinematic cadence (~48ms/word) with gentle adaptive catch-up for long answers
 * - Crisp opacity fade-in per word (no blur, no cursor/caret)
 * - Uses Wingo UI `completeMarkdown` so partial bold/code/links never flicker mid-stream
 */
export function SmoothStreamingMarkdown({
  text,
  streaming,
  initialRevealedLengthRef,
  onRevealedLengthChange,
  onProgress,
  onComplete,
  components,
}: SmoothStreamingMarkdownProps) {
  // Synchronously initialize from handoff offset on first render so stream -> saved handoff
  // NEVER paints a blank 0-char frame (eliminates "reply disappeared then reappeared" flash).
  const initialStart = React.useMemo(() => {
    const refVal = initialRevealedLengthRef?.current ?? 0;
    if (!streaming && refVal >= Math.max(0, text.length - 80)) {
      return text.length;
    }
    return Math.min(Math.max(0, refVal), text.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [revealedLen, setRevealedLen] = React.useState<number>(initialStart);

  const targetRef = React.useRef(text);
  const streamingRef = React.useRef(streaming);
  const revealedRef = React.useRef(initialStart);
  const prevTextRef = React.useRef(text);
  const lastStepAtRef = React.useRef(0);
  const lastProgressAtRef = React.useRef(0);
  const completedNotifiedRef = React.useRef(false);

  targetRef.current = text;
  streamingRef.current = streaming;

  // Keep handoff offset synced if ref updated right before mount paint
  React.useLayoutEffect(() => {
    const refVal = initialRevealedLengthRef?.current ?? 0;
    const start =
      !streamingRef.current && refVal >= Math.max(0, targetRef.current.length - 80)
        ? targetRef.current.length
        : Math.min(Math.max(0, refVal), targetRef.current.length);
    if (start > revealedRef.current) {
      revealedRef.current = start;
      setRevealedLen(start);
    }
  }, [initialRevealedLengthRef]);

  // Handle replace_text cleanly:
  // - If cleared to empty (""), reset to 0.
  // - If replaced with a polished/trimmed non-empty revision (e.g. stripMetaSelfTalk, URL resolve,
  //   or stream -> saved .trim()), keep revealed progress in place instead of wiping to 0 & re-typing!
  React.useEffect(() => {
    const prevRevealedPrefix = prevTextRef.current.slice(0, revealedRef.current);
    const wasReplaced =
      text.length < revealedRef.current ||
      (revealedRef.current > 0 && !text.startsWith(prevRevealedPrefix));
    if (wasReplaced) {
      if (!text.trim()) {
        revealedRef.current = 0;
        setRevealedLen(0);
        completedNotifiedRef.current = false;
        onRevealedLengthChange?.(0);
      } else {
        const clamped = !streamingRef.current
          ? text.length
          : Math.min(revealedRef.current, text.length);
        revealedRef.current = clamped;
        setRevealedLen(clamped);
        onRevealedLengthChange?.(clamped);
      }
    }
    prevTextRef.current = text;
  }, [text, onRevealedLengthChange]);

  React.useEffect(() => {
    let rafId = 0;

    const tick = (now: number) => {
      const full = targetRef.current;
      const cur = revealedRef.current;

      if (cur < full.length) {
        completedNotifiedRef.current = false;
        const backlog = full.length - cur;

        // Relaxed & cinematic Gemini cadence:
        // ~46ms per word normally; gently speeds up only when backlog is very large
        const intervalMs =
          backlog > 900 ? 18 : backlog > 450 ? 28 : backlog > 180 ? 38 : 48;
        const wordsPerStep = backlog > 1200 ? 3 : backlog > 650 ? 2 : 1;

        if (now - lastStepAtRef.current >= intervalMs) {
          lastStepAtRef.current = now;
          const nextPos = advanceByWords(full, cur, wordsPerStep);
          if (nextPos !== cur) {
            revealedRef.current = nextPos;
            setRevealedLen(nextPos);
            onRevealedLengthChange?.(nextPos);
            if (now - lastProgressAtRef.current >= 90) {
              lastProgressAtRef.current = now;
              onProgress?.();
            }
          }
        }
        rafId = window.requestAnimationFrame(tick);
      } else if (streamingRef.current) {
        // Caught up to current SSE buffer; wait gently for next delta
        rafId = window.requestAnimationFrame(tick);
      } else if (!completedNotifiedRef.current) {
        completedNotifiedRef.current = true;
        onComplete?.();
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [text, streaming, onRevealedLengthChange, onProgress, onComplete]);

  const isStillRevealing = streaming || revealedLen < text.length;
  const visibleSlice = isStillRevealing ? text.slice(0, revealedLen) : text;

  const { stablePrefix, liveTail } = React.useMemo(
    () => (isStillRevealing ? splitStableMarkdownPrefix(visibleSlice) : { stablePrefix: "", liveTail: visibleSlice }),
    [isStillRevealing, visibleSlice]
  );

  const safeTailMarkdown = React.useMemo(
    () => (isStillRevealing ? completeMarkdown(liveTail) : liveTail),
    [isStillRevealing, liveTail]
  );

  // Never replay fade-in on already-visible prefix (measured in rendered-text coordinates so long
  // file:/// or https:// URLs in Markdown never skew the fade window):
  const initialRenderedStart = React.useMemo(
    () => estimateRenderedTextLen(text.slice(0, initialStart)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const stableRenderedLen = React.useMemo(
    () => (stablePrefix ? estimateRenderedTextLen(stablePrefix) : 0),
    [stablePrefix]
  );
  const tailRenderedLen = React.useMemo(
    () => estimateRenderedTextLen(safeTailMarkdown),
    [safeTailMarkdown]
  );
  const tailNoFadeChars = React.useMemo(() => {
    if (!isStillRevealing) return tailRenderedLen + 1;
    const totalRendered = stableRenderedLen + tailRenderedLen;
    const globalNoFade = Math.max(initialRenderedStart, Math.max(0, totalRendered - 22));
    return Math.max(0, globalNoFade - stableRenderedLen);
  }, [isStillRevealing, stableRenderedLen, tailRenderedLen, initialRenderedStart]);

  const rehypePlugins = React.useMemo(
    () => (tailNoFadeChars >= tailRenderedLen ? undefined : [createRehypeWordFade(tailNoFadeChars)]),
    [tailNoFadeChars, tailRenderedLen]
  );

  if (!stablePrefix && !safeTailMarkdown) return null;

  return (
    <div className="bitter-prose">
      {stablePrefix ? (
        <StableMarkdownPrefix content={stablePrefix} components={components} />
      ) : null}
      {safeTailMarkdown ? (
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={rehypePlugins}
          components={components}
        >
          {safeTailMarkdown}
        </ReactMarkdown>
      ) : null}
    </div>
  );
}
