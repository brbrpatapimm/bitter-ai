import * as React from "react";
import { toggleLightDarkAppearance } from "@/lib/appearance-store";
import { KEYBINDS_EVENT, loadKeybinds, matchesKeybindEvent, type KeybindMap } from "@/lib/keybinds-store";
import type { ShellViewMode } from "./shell-types";

interface ShellKeybindOptions {
  setCmdOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
  setShowEditor: React.Dispatch<React.SetStateAction<boolean>>;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  setTheme: (theme: string) => void;
  settingsOpen: boolean;
  handleNewChatRef: React.RefObject<() => Promise<void>>;
}

export function useShellKeybinds({
  setCmdOpen,
  setSettingsOpen,
  setShowSidebar,
  setShowEditor,
  setViewMode,
  setTheme,
  settingsOpen,
  handleNewChatRef,
}: ShellKeybindOptions) {
  // Live customizable Keybinds synced with Settings > Keybinds
  const keybindsRef = React.useRef<KeybindMap>(loadKeybinds());
  React.useEffect(() => {
    keybindsRef.current = loadKeybinds();
    const onChanged = (ev: Event) => {
      const custom = ev as CustomEvent<KeybindMap>;
      keybindsRef.current = custom.detail ?? loadKeybinds();
    };
    window.addEventListener(KEYBINDS_EVENT, onChanged);
    return () => window.removeEventListener(KEYBINDS_EVENT, onChanged);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const kb = keybindsRef.current;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (matchesKeybindEvent(e, kb.commandPalette)) {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (matchesKeybindEvent(e, kb.openSettings)) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (matchesKeybindEvent(e, kb.toggleSidebar)) {
        e.preventDefault();
        setShowSidebar((v) => !v);
      } else if (matchesKeybindEvent(e, kb.toggleEditor)) {
        e.preventDefault();
        setShowEditor((v) => !v);
      } else if (matchesKeybindEvent(e, kb.openInbox)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("inbox");
      } else if (matchesKeybindEvent(e, kb.openAgents)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("agents");
      } else if (matchesKeybindEvent(e, kb.openAutomations)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("automations");
      } else if (matchesKeybindEvent(e, kb.openExtensions)) {
        e.preventDefault();
        setSettingsOpen(false);
        setViewMode("explore");
      } else if (matchesKeybindEvent(e, kb.newChat)) {
        e.preventDefault();
        setSettingsOpen(false);
        void handleNewChatRef.current();
      } else if (matchesKeybindEvent(e, kb.focusInput)) {
        e.preventDefault();
        setSettingsOpen(false);
        const composer = document.querySelector<HTMLTextAreaElement>(
          'textarea[placeholder*="instruction"], textarea[placeholder*="Ask"]'
        );
        composer?.focus();
      } else if (matchesKeybindEvent(e, kb.toggleTheme)) {
        e.preventDefault();
        toggleLightDarkAppearance(setTheme);
      } else if (matchesKeybindEvent(e, kb.stopGeneration) && !isEditable) {
        if (settingsOpen) {
          e.preventDefault();
          setSettingsOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleNewChatRef, setCmdOpen, setSettingsOpen, setShowEditor, setShowSidebar, setTheme, setViewMode, settingsOpen]);
}
