"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  APPEARANCE_EVENT,
  BUILTIN_THEME_PRESETS,
  applyAppearanceToDocument,
  buildCustomThemePreset,
  loadAppearanceSettings,
  saveAppearanceSettings,
  type AppearanceSettings,
  type AppearanceThemePreset,
} from "@/lib/appearance-store";

export interface CustomThemeInput {
  name: string;
  mode: "dark" | "light";
  background: string;
  surface: string;
  accent: string;
  text: string;
}

export function useAppearanceSettings(open: boolean) {
  const { setTheme } = useTheme();
  const [appearance, setAppearance] = React.useState<AppearanceSettings>(() =>
    loadAppearanceSettings()
  );

  const appearanceRef = React.useRef<AppearanceSettings>(appearance);
  React.useEffect(() => {
    appearanceRef.current = appearance;
  }, [appearance]);

  React.useEffect(() => {
    if (!open) return;
    const loaded = loadAppearanceSettings();
    appearanceRef.current = loaded;
    setAppearance(loaded);
  }, [open]);

  React.useEffect(() => {
    const onAppearanceChanged = (ev: Event) => {
      const custom = ev as CustomEvent<AppearanceSettings>;
      const next = custom.detail ?? loadAppearanceSettings();
      appearanceRef.current = next;
      setAppearance(next);
    };
    window.addEventListener(APPEARANCE_EVENT, onAppearanceChanged);
    return () => window.removeEventListener(APPEARANCE_EVENT, onAppearanceChanged);
  }, []);

  const updateAppearance = React.useCallback(
    (patch: Partial<AppearanceSettings>) => {
      const next: AppearanceSettings = { ...appearanceRef.current, ...patch };
      appearanceRef.current = next;
      setAppearance(next);
      saveAppearanceSettings(next);
      applyAppearanceToDocument(next, setTheme);
    },
    [setTheme]
  );

  const saveCustomTheme = React.useCallback(
    (input: CustomThemeInput) => {
      const preset = buildCustomThemePreset({
        name: input.name.trim() || "Custom",
        mode: input.mode,
        background: input.background,
        surface: input.surface,
        accent: input.accent,
        text: input.text,
      });
      const nextCustom = [preset, ...appearanceRef.current.customThemes].slice(0, 8);
      updateAppearance({
        customThemes: nextCustom,
        themeId: preset.id,
      });
      toast.success(`Theme "${preset.name}" saved`);
      return preset;
    },
    [updateAppearance]
  );

  const deleteCustomTheme = React.useCallback(
    (id: string) => {
      const current = appearanceRef.current;
      const nextCustom = current.customThemes.filter((t) => t.id !== id);
      updateAppearance({
        customThemes: nextCustom,
        themeId: current.themeId === id ? "dark" : current.themeId,
      });
    },
    [updateAppearance]
  );

  const allThemes = React.useMemo<AppearanceThemePreset[]>(
    () => [...BUILTIN_THEME_PRESETS, ...appearance.customThemes],
    [appearance.customThemes]
  );

  return {
    appearance,
    allThemes,
    updateAppearance,
    saveCustomTheme,
    deleteCustomTheme,
  };
}
