"use client";

export type KeybindActionId =
  | "commandPalette"
  | "openSettings"
  | "toggleSidebar"
  | "toggleEditor"
  | "newChat"
  | "focusInput"
  | "stopGeneration"
  | "openInbox"
  | "openAgents"
  | "openAutomations"
  | "openExtensions"
  | "toggleTheme";

export type KeybindGroup = "Navigation" | "Chat" | "Workspace";

export interface KeybindDefinition {
  id: KeybindActionId;
  label: string;
  group: KeybindGroup;
  defaultChord: string;
}

export type KeybindMap = Record<KeybindActionId, string>;

export const KEYBINDS_STORAGE_KEY = "bitter_keybinds_v1";
export const KEYBINDS_EVENT = "bitter:keybinds-changed";

export const KEYBIND_DEFINITIONS: readonly KeybindDefinition[] = [
  { id: "commandPalette", label: "Command palette", group: "Navigation", defaultChord: "Mod+K" },
  { id: "openSettings", label: "Settings", group: "Navigation", defaultChord: "Mod+," },
  { id: "toggleSidebar", label: "Toggle sidebar", group: "Navigation", defaultChord: "Mod+B" },
  { id: "toggleEditor", label: "Toggle right panel", group: "Navigation", defaultChord: "Mod+J" },
  { id: "openInbox", label: "Inbox", group: "Navigation", defaultChord: "Mod+1" },
  { id: "openAgents", label: "Agents", group: "Navigation", defaultChord: "Mod+2" },
  { id: "openAutomations", label: "Automations", group: "Navigation", defaultChord: "Mod+3" },
  { id: "openExtensions", label: "Extensions", group: "Navigation", defaultChord: "Mod+4" },
  { id: "newChat", label: "New chat", group: "Chat", defaultChord: "Mod+N" },
  { id: "focusInput", label: "Focus input", group: "Chat", defaultChord: "Mod+L" },
  { id: "stopGeneration", label: "Stop response", group: "Chat", defaultChord: "Escape" },
  { id: "toggleTheme", label: "Switch dark / light", group: "Workspace", defaultChord: "Mod+Shift+L" },
];

export function getDefaultKeybinds(): KeybindMap {
  const out = {} as KeybindMap;
  for (const def of KEYBIND_DEFINITIONS) {
    out[def.id] = def.defaultChord;
  }
  return out;
}

export function loadKeybinds(): KeybindMap {
  const defaults = getDefaultKeybinds();
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<KeybindActionId, unknown>>;
    for (const def of KEYBIND_DEFINITIONS) {
      const val = parsed[def.id];
      if (typeof val === "string") {
        defaults[def.id] = val;
      }
    }
    return defaults;
  } catch {
    return defaults;
  }
}

export function saveKeybinds(next: KeybindMap): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(KEYBINDS_EVENT, { detail: next }));
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeKeyName(rawKey: string): string {
  if (!rawKey) return "";
  if (rawKey === " ") return "Space";
  if (rawKey === "Escape") return "Escape";
  if (rawKey === "Enter") return "Enter";
  if (rawKey === "Backspace") return "Backspace";
  if (rawKey === "Tab") return "Tab";
  if (rawKey.startsWith("Arrow")) return rawKey.replace("Arrow", "");
  if (rawKey.length === 1) return rawKey.toUpperCase();
  return rawKey;
}

const MODIFIER_ONLY_KEYS = new Set(["Control", "Meta", "Shift", "Alt", "OS"]);

/**
 * Converts a live KeyboardEvent into a canonical chord string (e.g. `Mod+Shift+K`, `Escape`).
 * Returns null if only modifier keys were pressed.
 */
export function keyboardEventToChord(e: KeyboardEvent): string | null {
  if (MODIFIER_ONLY_KEYS.has(e.key)) return null;
  const key = normalizeKeyName(e.key);
  if (!key) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && key !== "Shift") parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

export function matchesKeybindEvent(e: KeyboardEvent, chord: string): boolean {
  const clean = (chord || "").trim();
  if (!clean) return false;
  const eventChord = keyboardEventToChord(e);
  if (!eventChord) return false;
  return eventChord.toLowerCase() === clean.toLowerCase();
}

export function formatChordTokens(chord: string, isMac = false): string[] {
  const clean = (chord || "").trim();
  if (!clean) return [];
  return clean.split("+").map((tok) => {
    if (tok === "Mod") return isMac ? "⌘" : "Ctrl";
    if (tok === "Alt") return isMac ? "⌥" : "Alt";
    if (tok === "Shift") return isMac ? "⇧" : "Shift";
    if (tok === "Escape") return "Esc";
    return tok;
  });
}

export function findKeybindConflict(
  map: KeybindMap,
  targetId: KeybindActionId,
  chord: string
): KeybindDefinition | null {
  const needle = chord.trim().toLowerCase();
  if (!needle) return null;
  for (const def of KEYBIND_DEFINITIONS) {
    if (def.id === targetId) continue;
    if ((map[def.id] || "").trim().toLowerCase() === needle) {
      return def;
    }
  }
  return null;
}
