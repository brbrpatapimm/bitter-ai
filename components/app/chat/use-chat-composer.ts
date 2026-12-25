"use client";

import * as React from "react";
import { toast } from "sonner";
import { MAX_PROMPT_QUEUE_ITEMS } from "@/lib/prompt-queue";
import type { ChatPaneProps } from "./chat-types";
import { useChatAttachments } from "./use-chat-attachments";
import { useChatAutocomplete } from "./use-chat-autocomplete";

export function useChatComposer(
  props: ChatPaneProps,
  isStreamingThisConv: boolean,
  isNearBottomRef: React.RefObject<boolean>,
) {
  const { onNewChat, externalDraftInsert, onSendMessage, promptQueue } = props;
  const [input, setInput] = React.useState("");
  const [queueAddSignal, setQueueAddSignal] = React.useState(0);
  const [quotedSelection, setQuotedSelection] = React.useState<string | null>(null);
  const [cursorPos, setCursorPos] = React.useState<number | null>(null);
  const composerRef = React.useRef<HTMLTextAreaElement | null>(null);
  const composerMirrorRef = React.useRef<HTMLDivElement | null>(null);
  const lastExternalDraftIdRef = React.useRef<number | null>(null);
  const files = useChatAttachments();
  const { attachments, setAttachments } = files;
  const autocomplete = useChatAutocomplete(props, { input, cursorPos, setInput, setCursorPos, composerRef });
  const { executeImmediateSlash, setAcDismissedFor } = autocomplete;

  const newChatLockRef = React.useRef<number>(0);
  const triggerSafeNewChat = React.useCallback(
    (prefillPrompt?: string) => {
      const now = Date.now();
      if (now - newChatLockRef.current < 350) return;
      newChatLockRef.current = now;
      onNewChat();
      if (prefillPrompt) {
        setInput(prefillPrompt);
        setCursorPos(prefillPrompt.length);
        window.requestAnimationFrame(() => {
          const el = composerRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(prefillPrompt.length, prefillPrompt.length);
          }
        });
      }
    },
    [onNewChat]
  );

  React.useEffect(() => {
    if (!externalDraftInsert) return;
    if (lastExternalDraftIdRef.current === externalDraftInsert.id) return;
    lastExternalDraftIdRef.current = externalDraftInsert.id;
    setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${externalDraftInsert.text}` : externalDraftInsert.text));
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.selectionStart = el.value.length;
        el.selectionEnd = el.value.length;
      }
    });
  }, [externalDraftInsert]);

  const composerExpandedRef = React.useRef(false);
  const adjustComposerHeight = React.useCallback((textVal: string) => {
    const el = composerRef.current;
    if (!el) return;
    // Fast-path single-line short input without forcing synchronous scrollHeight layout reflow on every keystroke
    if (!textVal.includes("\n") && textVal.length < 44) {
      if (composerExpandedRef.current) {
        el.style.height = "auto";
        composerExpandedRef.current = false;
      }
      return;
    }
    composerExpandedRef.current = true;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, []);

  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => adjustComposerHeight(input));
    return () => window.cancelAnimationFrame(raf);
  }, [input, adjustComposerHeight]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed && attachments.length === 0 && !quotedSelection) return;

    // Handle immediate built-in slash commands locally (`/compact`, `/clear`, `/fork`, `/doctor`, `/memory`)
    const slashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (slashMatch && attachments.length === 0 && !quotedSelection) {
      const cmd = slashMatch[1].toLowerCase();
      const rest = (slashMatch[2] || "").trim();
      if (
        cmd === "compact" ||
        cmd === "clear" ||
        cmd === "fork" ||
        cmd === "doctor" ||
        cmd === "memory" ||
        cmd === "rollback"
      ) {
        await executeImmediateSlash(cmd, rest);
        return;
      }
    }
    isNearBottomRef.current = true;
    const outgoingAttachments = attachments;
    let outgoingText = trimmed;
    if (quotedSelection) {
      const quotedBlock = quotedSelection
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      outgoingText = trimmed
        ? `${quotedBlock}\n\n${trimmed}`
        : `${quotedBlock}\n\nExplain this section in more detail.`;
    }
    if (isStreamingThisConv && promptQueue.items.length >= MAX_PROMPT_QUEUE_ITEMS) {
      toast.warning(`Queue is full (max ${MAX_PROMPT_QUEUE_ITEMS} items).`);
      return;
    }
    setInput("");
    setQuotedSelection(null);
    setAttachments([]);
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
    }
    await onSendMessage(outgoingText, outgoingAttachments);
  };

  const handleSelectGhostAction = React.useCallback((promptText: string) => {
    setAcDismissedFor(null);
    setInput(promptText);
    setCursorPos(promptText.length);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(promptText.length, promptText.length);
    });
  }, [setAcDismissedFor]);

  const openBlankQueueInput = React.useCallback(() => setQueueAddSignal((n) => n + 1), []);

  return {
    input, setInput, setCursorPos, composerRef, composerMirrorRef, quotedSelection, setQuotedSelection,
    queueAddSignal, openBlankQueueInput, files, autocomplete, handleSubmit, handleSelectGhostAction, triggerSafeNewChat,
  };
}

export type ChatComposerState = ReturnType<typeof useChatComposer>;
