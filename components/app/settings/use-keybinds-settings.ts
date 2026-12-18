"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  KEYBIND_DEFINITIONS,
  findKeybindConflict,
  getDefaultKeybinds,
  keyboardEventToChord,
  loadKeybinds,
  saveKeybinds,
  type KeybindActionId,
  type KeybindMap,
} from "@/lib/keybinds-store";
import type { PendingKeybindConflict } from "./settings-types";

export function useKeybindsSettings(open: boolean) {
  const [keybinds, setKeybinds] = React.useState<KeybindMap>(() => loadKeybinds());
  const [recordingId, setRecordingId] = React.useState<KeybindActionId | null>(null);
  const [pendingConflict, setPendingConflict] =
    React.useState<PendingKeybindConflict | null>(null);

  const isMac = React.useMemo(
    () =>
      typeof navigator !== "undefined" &&
      /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent),
    []
  );

  const defaultKeybinds = React.useMemo(() => getDefaultKeybinds(), []);
  const customizedKeybindCount = React.useMemo(
    () => KEYBIND_DEFINITIONS.filter((d) => keybinds[d.id] !== d.defaultChord).length,
    [keybinds]
  );

  React.useEffect(() => {
    if (!open) {
      setRecordingId(null);
      setPendingConflict(null);
      return;
    }
    setKeybinds(loadKeybinds());
  }, [open]);

  React.useEffect(() => {
    if (!open || !recordingId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecordingId(null);
        setPendingConflict(null);
        return;
      }

      const chord = keyboardEventToChord(e);
      if (!chord) return;

      const conflict = findKeybindConflict(keybinds, recordingId, chord);
      if (conflict) {
        setPendingConflict({ targetId: recordingId, chord, conflictDef: conflict });
        setRecordingId(null);
        return;
      }

      const next: KeybindMap = { ...keybinds, [recordingId]: chord };
      setKeybinds(next);
      saveKeybinds(next);
      setRecordingId(null);
      setPendingConflict(null);
      toast.success("Shortcut updated");
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keybinds, open, recordingId]);

  const toggleRecording = React.useCallback((id: KeybindActionId) => {
    setPendingConflict(null);
    setRecordingId((prev) => (prev === id ? null : id));
  }, []);

  const resetSingleKeybind = React.useCallback(
    (id: KeybindActionId) => {
      const next: KeybindMap = { ...keybinds, [id]: defaultKeybinds[id] };
      setKeybinds(next);
      saveKeybinds(next);
      setPendingConflict(null);
    },
    [defaultKeybinds, keybinds]
  );

  const clearKeybind = React.useCallback(
    (id: KeybindActionId) => {
      const next: KeybindMap = { ...keybinds, [id]: "" };
      setKeybinds(next);
      saveKeybinds(next);
      setPendingConflict(null);
    },
    [keybinds]
  );

  const resetAllKeybinds = React.useCallback(() => {
    const defaults = getDefaultKeybinds();
    setKeybinds(defaults);
    saveKeybinds(defaults);
    setRecordingId(null);
    setPendingConflict(null);
    toast.success("Keybinds reset");
  }, []);

  const swapConflict = React.useCallback(() => {
    if (!pendingConflict) return;
    const { targetId, chord, conflictDef } = pendingConflict;
    const prevChord = keybinds[targetId] || "";
    const next: KeybindMap = {
      ...keybinds,
      [targetId]: chord,
      [conflictDef.id]: prevChord,
    };
    setKeybinds(next);
    saveKeybinds(next);
    setPendingConflict(null);
    toast.success("Shortcuts swapped");
  }, [keybinds, pendingConflict]);

  const cancelConflict = React.useCallback(() => {
    setPendingConflict(null);
  }, []);

  return {
    keybinds,
    recordingId,
    pendingConflict,
    isMac,
    customizedKeybindCount,
    toggleRecording,
    resetSingleKeybind,
    clearKeybind,
    resetAllKeybinds,
    swapConflict,
    cancelConflict,
  };
}
