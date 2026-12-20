"use client";

export {
  APPEARANCE_STORAGE_KEY,
  APPEARANCE_EVENT,
  BUILTIN_THEME_PRESETS,
  APP_FONT_PRESETS,
  DEFAULT_APPEARANCE,
  type AppearanceThemePreset,
  type AppFontPreset,
  type AppearanceSettings,
} from "@/lib/appearance/presets";
export {
  loadAppearanceSettings,
  saveAppearanceSettings,
  buildCustomThemePreset,
  resolveActiveThemePreset,
  toggleLightDarkAppearance,
  applyAppearanceToDocument,
} from "@/lib/appearance/apply";
