"use client";

import * as React from "react";
import type { ChatPaneProps } from "./chat-types";
import type { ChatComposerState } from "./use-chat-composer";

function hasSelectionArea(rect: DOMRect | undefined): rect is DOMRect {
  return Boolean(rect && (rect.width !== 0 || rect.height !== 0));
}

function getSelectionRect(range: Range): DOMRect | undefined {
  const boundingRect = range.getBoundingClientRect();
  if (hasSelectionArea(boundingRect)) return boundingRect;
  const firstRect = range.getClientRects()[0];
  return hasSelectionArea(firstRect) ? firstRect : undefined;
}

export function useAskSelection(
  { viewMode, activeConversation }: Pick<ChatPaneProps, "viewMode" | "activeConversation">,
  { setQuotedSelection, composerRef }: Pick<ChatComposerState, "setQuotedSelection" | "composerRef">,
) {
  const [selectionPopup, setSelectionPopup] = React.useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);

  const attachQuotedSnippet = React.useCallback((rawText: string) => {
    const normalized = rawText.replace(/\r\n/g, "\n").trim().slice(0, 1600);
    if (!normalized) return;
    setQuotedSelection(normalized);
    setSelectionPopup(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [composerRef, setQuotedSelection]);

  React.useEffect(() => {
    if (viewMode !== "chat") {
      setSelectionPopup(null);
      return;
    }

    const resolveAssistantSelection = (): { text: string; top: number; left: number } | null => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const text = sel.toString().trim();
      if (text.length < 2) return null;

      const anchorEl =
        sel.anchorNode instanceof Element
          ? sel.anchorNode
          : sel.anchorNode?.parentElement ?? null;
      const focusEl =
        sel.focusNode instanceof Element
          ? sel.focusNode
          : sel.focusNode?.parentElement ?? null;
      if (!anchorEl || !focusEl) return null;

      const anchorReply = anchorEl.closest("[data-assistant-reply='true']");
      const focusReply = focusEl.closest("[data-assistant-reply='true']");
      if (!anchorReply || !focusReply) return null;

      if (anchorEl.closest("button, input, textarea, [data-composer='true']")) {
        return null;
      }

      const rect = getSelectionRect(sel.getRangeAt(0));
      if (!rect) return null;

      const pillWidth = 108;
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(
        12 + pillWidth / 2,
        Math.min(window.innerWidth - 12 - pillWidth / 2, centerX)
      );
      const preferAbove = rect.top > 68;
      const top = preferAbove ? rect.top - 42 : Math.min(window.innerHeight - 48, rect.bottom + 8);
      return { text, top, left };
    };

    const syncSelection = () => {
      const next = resolveAssistantSelection();
      setSelectionPopup((prev) => {
        if (!prev && !next) return prev;
        if (
          prev &&
          next &&
          prev.text === next.text &&
          Math.abs(prev.top - next.top) < 2 &&
          Math.abs(prev.left - next.left) < 2
        ) {
          return prev;
        }
        return next;
      });
    };

    // On selectionchange, only clear an open popup when selection collapses (avoid 60Hz reflow/re-render while dragging or typing)
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionPopup((prev) => (prev ? null : prev));
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionPopup((prev) => (prev ? null : prev));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
        const active = resolveAssistantSelection();
        if (active) {
          e.preventDefault();
          attachQuotedSnippet(active.text);
        }
      }
    };

    let selRafId: number | null = null;
    const onMouseUp = () => {
      if (selRafId !== null) window.cancelAnimationFrame(selRafId);
      selRafId = window.requestAnimationFrame(() => {
        selRafId = null;
        syncSelection();
      });
    };

    document.addEventListener("mouseup", onMouseUp, { passive: true });
    document.addEventListener("keyup", onMouseUp, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (selRafId !== null) window.cancelAnimationFrame(selRafId);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("keyup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [viewMode, attachQuotedSnippet]);

  React.useEffect(() => {
    setSelectionPopup(null);
  }, [activeConversation?.id]);

  return { selectionPopup, setSelectionPopup, attachQuotedSnippet };
}

export type AskSelection = ReturnType<typeof useAskSelection>;
