"use client";

import * as React from "react";
import { BUILTIN_SLASH_COMMANDS, type MentionFileItem, type SlashCommandItem } from "@/components/app/composer-autocomplete";
import type { ChatPaneProps } from "./chat-types";
import { filterSlashCommands } from "./chat-helpers";

type AutocompleteProps = Pick<ChatPaneProps,
  "viewMode" | "localCwd" | "onCompactConversation" | "onClearConversation" | "onForkConversation"
  | "onDoctorDiagnostic" | "onOpenMemorySettings" | "onRollbackCheckpoint"
>;

interface ComposerInputState {
  input: string;
  cursorPos: number | null;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  setCursorPos: React.Dispatch<React.SetStateAction<number | null>>;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function useChatAutocomplete({
  viewMode, localCwd, onCompactConversation, onClearConversation, onForkConversation,
  onDoctorDiagnostic, onOpenMemorySettings, onRollbackCheckpoint,
}: AutocompleteProps, { input, cursorPos, setInput, setCursorPos, composerRef }: ComposerInputState) {
  const [acIndex, setAcIndex] = React.useState(0);
  const [acDismissedFor, setAcDismissedFor] = React.useState<string | null>(null);
  const [skillSlashItems, setSkillSlashItems] = React.useState<SlashCommandItem[]>([]);
  const [mentionItems, setMentionItems] = React.useState<MentionFileItem[]>([]);

  React.useEffect(() => {
    if (viewMode !== "chat") return;
    const qs = localCwd ? `?cwd=${encodeURIComponent(localCwd)}` : "";
    fetch(`/api/customizations/skills${qs}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!Array.isArray(d?.skills)) return;
        const mapped: SlashCommandItem[] = d.skills
          .filter(
            (s: { enabled?: boolean; slug?: string }) =>
              s.enabled && !String(s.slug || "").toLowerCase().startsWith("learned-")
          )
          .map((s: { id: string; slug: string; name: string; description: string; sourceLabel: string }) => ({
            id: `skill-${s.id}`,
            command: s.slug,
            title: `/${s.slug}`,
            description: s.description || s.name,
            category: "skill" as const,
            badge: s.sourceLabel,
            immediate: false,
          }));
        setSkillSlashItems(mapped);
      })
      .catch(() => {});
  }, [viewMode, localCwd]);

  const activeAcTrigger = React.useMemo<{
    mode: "slash" | "mention";
    query: string;
    tokenStart: number;
    tokenEnd: number;
  } | null>(() => {
    const uptoCursor = cursorPos === null ? input : input.slice(0, cursorPos);
    if (!uptoCursor) return null;

    // 1. Leading `/command` before first space
    const slashMatch = /^\/([a-zA-Z0-9_:-]*)$/.exec(uptoCursor);
    if (slashMatch) {
      const key = `slash:${slashMatch[1]}`;
      if (acDismissedFor === key) return null;
      return {
        mode: "slash",
        query: slashMatch[1].toLowerCase(),
        tokenStart: 0,
        tokenEnd: uptoCursor.length,
      };
    }

    // 2. `@path` token preceded by start-of-string or whitespace
    const mentionMatch = /(?:^|\s)@([a-zA-Z0-9_./\\-]*)$/.exec(uptoCursor);
    if (mentionMatch) {
      const q = mentionMatch[1];
      const key = `mention:${q}`;
      if (acDismissedFor === key) return null;
      const atPos = uptoCursor.lastIndexOf("@");
      return {
        mode: "mention",
        query: q,
        tokenStart: atPos,
        tokenEnd: uptoCursor.length,
      };
    }

    return null;
  }, [input, cursorPos, acDismissedFor]);

  const filteredSlashItems = React.useMemo(() => {
    if (activeAcTrigger?.mode !== "slash") return [];
    return filterSlashCommands([...BUILTIN_SLASH_COMMANDS, ...skillSlashItems], activeAcTrigger.query);
  }, [activeAcTrigger, skillSlashItems]);

  React.useEffect(() => {
    if (activeAcTrigger?.mode !== "mention") {
      setMentionItems([]);
      return;
    }
    const q = activeAcTrigger.query;
    const t = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (localCwd) params.set("cwd", localCwd);
      if (q) params.set("q", q);
      fetch(`/api/local/search?${params.toString()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (Array.isArray(d?.items)) setMentionItems(d.items);
        })
        .catch(() => {});
    }, 90);
    return () => window.clearTimeout(t);
  }, [activeAcTrigger, localCwd]);

  React.useEffect(() => {
    setAcIndex(0);
  }, [activeAcTrigger?.mode, activeAcTrigger?.query]);

  const executeImmediateSlash = async (cmd: string, restArgs = "") => {
    setInput("");
    if (composerRef.current) composerRef.current.style.height = "auto";

    if (cmd === "compact") {
      await onCompactConversation(restArgs);
      return true;
    }
    if (cmd === "clear") {
      await onClearConversation();
      return true;
    }
    if (cmd === "fork") {
      await onForkConversation();
      return true;
    }
    if (cmd === "doctor") {
      await onDoctorDiagnostic();
      return true;
    }
    if (cmd === "memory") {
      onOpenMemorySettings();
      return true;
    }
    if (cmd === "rollback") {
      await onRollbackCheckpoint(restArgs.trim() || undefined);
      return true;
    }
    return false;
  };

  const handleSelectSlashItem = (item: SlashCommandItem) => {
    setAcDismissedFor(null);
    if (item.immediate) {
      void executeImmediateSlash(item.command);
      return;
    }
    const nextVal = `/${item.command} `;
    setInput(nextVal);
    setCursorPos(nextVal.length);
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextVal.length, nextVal.length);
    });
  };

  const handleSelectMentionItem = (item: MentionFileItem) => {
    if (!activeAcTrigger) return;
    const before = input.slice(0, activeAcTrigger.tokenStart);
    const after = input.slice(activeAcTrigger.tokenEnd);
    const inserted = `@${item.path} `;
    const nextVal = `${before}${inserted}${after.replace(/^\s+/, "")}`;
    const nextPos = before.length + inserted.length;
    setAcDismissedFor(null);
    setInput(nextVal);
    setCursorPos(nextPos);
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextPos, nextPos);
    });
  };

  return {
    activeAcTrigger, filteredSlashItems, mentionItems, acIndex, setAcIndex, setAcDismissedFor,
    executeImmediateSlash, handleSelectSlashItem, handleSelectMentionItem,
  };
}
