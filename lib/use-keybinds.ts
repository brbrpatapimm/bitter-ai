"use client";

import * as React from "react";
import {
  formatChordTokens,
  getDefaultKeybinds,
  KEYBINDS_EVENT,
  loadKeybinds,
  type KeybindActionId,
  type KeybindMap,
} from "@/lib/keybinds-store";

function detectIsMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

export function useKeybindLabels() {
  const [keybinds, setKeybinds] = React.useState<KeybindMap>(() => getDefaultKeybinds());
  const [isMac, setIsMac] = React.useState(false);

  React.useEffect(() => {
    setIsMac(detectIsMacPlatform());
    setKeybinds(loadKeybinds());
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<KeybindMap>).detail;
      if (detail && typeof detail === "object") {
        setKeybinds(detail);
      } else {
        setKeybinds(loadKeybinds());
      }
    };
    window.addEventListener(KEYBINDS_EVENT, onChange);
    return () => window.removeEventListener(KEYBINDS_EVENT, onChange);
  }, []);

  const getTokens = React.useCallback(
    (actionId: KeybindActionId): string[] => formatChordTokens(keybinds[actionId] || "", isMac),
    [keybinds, isMac]
  );

  const getLabel = React.useCallback(
    (actionId: KeybindActionId): string => {
      const tokens = formatChordTokens(keybinds[actionId] || "", isMac);
      return tokens.join("+");
    },
    [keybinds, isMac]
  );

  const saveLabel = isMac ? "⌘S" : "Ctrl+S";

  return {
    keybinds,
    isMac,
    saveLabel,
    getTokens,
    getLabel,
  };
}
