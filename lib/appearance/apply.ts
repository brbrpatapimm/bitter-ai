"use client";

import {
  APPEARANCE_EVENT,
  APPEARANCE_STORAGE_KEY,
  APP_FONT_PRESETS,
  BUILTIN_THEME_PRESETS,
  DEFAULT_APPEARANCE,
  type AppearanceSettings,
  type AppearanceThemePreset,
} from "@/lib/appearance/presets";

export function loadAppearanceSettings(): AppearanceSettings {
  if (typeof window === "undefined") return DEFAULT_APPEARANCE;
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    return {
      themeId: typeof parsed.themeId === "string" ? parsed.themeId : "dark",
      interfaceGrid: Boolean(parsed.interfaceGrid),
      fontId: typeof parsed.fontId === "string" ? parsed.fontId : "inter",
      customThemes: Array.isArray(parsed.customThemes) ? parsed.customThemes : [],
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearanceSettings(next: AppearanceSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: next }));
  } catch {
    // Ignore storage quota issues
  }
}

export function buildCustomThemePreset(input: {
  name: string;
  mode: "dark" | "light";
  background: string;
  surface: string;
  accent: string;
  text: string;
}): AppearanceThemePreset {
  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = `custom-${slug || "theme"}-${Date.now().toString(36).slice(-4)}`;
  const isDark = input.mode === "dark";
  return {
    id,
    name: input.name.trim().slice(0, 28) || "Custom",
    mode: input.mode,
    isCustom: true,
    swatches: [input.background, input.surface, input.accent, input.text],
    vars: {
      background: input.background,
      card: input.surface,
      sidebar: input.background,
      secondary: input.surface,
      muted: input.surface,
      accent: input.surface,
      primary: input.accent,
      primaryForeground: isDark ? "#0d0d0f" : "#ffffff",
      foreground: input.text,
      textSecondary: isDark ? "rgba(237, 237, 237, 0.72)" : "rgba(23, 23, 23, 0.68)",
      mutedForeground: isDark ? "rgba(237, 237, 237, 0.56)" : "rgba(23, 23, 23, 0.52)",
      border: isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)",
      ring: input.accent,
    },
  };
}

const CSS_VAR_KEYS: Array<keyof AppearanceThemePreset["vars"]> = [
  "background", "card", "sidebar", "secondary", "muted", "accent",
  "primary", "primaryForeground", "foreground", "textSecondary",
  "mutedForeground", "border", "ring",
];

function toCssVarName(k: keyof AppearanceThemePreset["vars"]): string {
  return `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
}

export function resolveActiveThemePreset(settings: AppearanceSettings): AppearanceThemePreset {
  const allThemes = [...BUILTIN_THEME_PRESETS, ...settings.customThemes];
  return allThemes.find((t) => t.id === settings.themeId) ?? BUILTIN_THEME_PRESETS[0];
}

export function toggleLightDarkAppearance(
  setNextTheme?: (mode: string) => void
): AppearanceSettings {
  const cur = loadAppearanceSettings();
  const active = resolveActiveThemePreset(cur);
  const next: AppearanceSettings = { ...cur, themeId: active.mode === "dark" ? "light" : "dark" };
  saveAppearanceSettings(next);
  applyAppearanceToDocument(next, setNextTheme);
  return next;
}

export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  setNextTheme?: (mode: string) => void
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const active = resolveActiveThemePreset(settings);

  root.classList.toggle("dark", active.mode === "dark");
  root.classList.toggle("light", active.mode === "light");
  root.style.colorScheme = active.mode;
  if (setNextTheme) setNextTheme(active.mode);

  if (active.id === "dark" || active.id === "light") {
    for (const k of CSS_VAR_KEYS) root.style.removeProperty(toCssVarName(k));
    for (const extra of [
      "--shell", "--popover", "--surface", "--canvas", "--sidebar-accent", "--sidebar-border",
      "--card-foreground", "--popover-foreground", "--sidebar-foreground",
    ]) {
      root.style.removeProperty(extra);
    }
  } else {
    for (const k of CSS_VAR_KEYS) root.style.setProperty(toCssVarName(k), active.vars[k]);
    root.style.setProperty("--shell", active.vars.sidebar);
    root.style.setProperty("--popover", active.vars.card);
    root.style.setProperty("--surface", active.vars.card);
    root.style.setProperty("--canvas", active.vars.background);
    root.style.setProperty("--sidebar-accent", active.vars.secondary);
    root.style.setProperty("--sidebar-border", active.vars.border);
    root.style.setProperty("--card-foreground", active.vars.foreground);
    root.style.setProperty("--popover-foreground", active.vars.foreground);
    root.style.setProperty("--sidebar-foreground", active.vars.foreground);
  }

  if (settings.interfaceGrid) root.setAttribute("data-bitter-grid", "true");
  else root.removeAttribute("data-bitter-grid");

  const font = APP_FONT_PRESETS.find((f) => f.id === settings.fontId) ?? APP_FONT_PRESETS[0];
  root.style.setProperty("--font-sans", font.stack);
  document.body.style.fontFamily = font.stack;
}
