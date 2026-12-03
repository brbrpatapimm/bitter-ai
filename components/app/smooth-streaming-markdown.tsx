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
 * Rehype plugin that splits text nodes outside code blocks into word-level
 * `<span class="bitter-word-fade">` elements. Because React reconciles siblings
 * by index within each element, already-rendered words stay mounted without
 * re-animating while each newly arriving word fades in crisply (Gemini style).
 */
function rehypeWordFade() {
  return (tree: HastNode) => {
    const visit = (node: HastNode) => {
      if (!node.children || node.children.length === 0) return;
      if (node.type === "element" && node.tagName && SKIP_TAGS.has(node.tagName)) {
        return;
      }

      const nextChildren: HastNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && child.value) {
          const parts = child.value.match(/\S+\s*|\s+/g);
          if (!parts) {
            nextChildren.push(child);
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
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeWordFade];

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
  const [revealedLen, setRevealedLen] = React.useState<number>(0);

  const targetRef = React.useRef(text);
  const streamingRef = React.useRef(streaming);
  const revealedRef = React.useRef(0);
  const prevTextRef = React.useRef(text);
  const lastStepAtRef = React.useRef(0);
  const completedNotifiedRef = React.useRef(false);

  targetRef.current = text;
  streamingRef.current = streaming;

  // Synchronously pick up exact character offset before first paint on stream -> final handoff
  React.useLayoutEffect(() => {
    const start = Math.min(initialRevealedLengthRef?.current ?? 0, targetRef.current.length);
    if (start > revealedRef.current) {
      revealedRef.current = start;
      setRevealedLen(start);
    }
  }, [initialRevealedLengthRef]);

  // Reset if a brand-new shorter message mounts or replace_text altered already-revealed prefix
  React.useEffect(() => {
    const prevRevealedPrefix = prevTextRef.current.slice(0, revealedRef.current);
    const wasReplaced =
      text.length < revealedRef.current ||
      (revealedRef.current > 0 && !text.startsWith(prevRevealedPrefix));
    if (wasReplaced) {
      revealedRef.current = 0;
      setRevealedLen(0);
      completedNotifiedRef.current = false;
      onRevealedLengthChange?.(0);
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
            onProgress?.();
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
  const safeMarkdown = React.useMemo(
    () => (isStillRevealing ? completeMarkdown(visibleSlice) : visibleSlice),
    [isStillRevealing, visibleSlice]
  );

  if (!safeMarkdown) return null;

  return (
    <div className="bitter-prose">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
      >
        {safeMarkdown}
      </ReactMarkdown>
    </div>
  );
}
