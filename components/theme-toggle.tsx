"use client";

import * as React from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import {
  APPEARANCE_EVENT,
  loadAppearanceSettings,
  resolveActiveThemePreset,
  toggleLightDarkAppearance,
  type AppearanceSettings,
} from "@/lib/appearance-store";

export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  const [appearanceMode, setAppearanceMode] = React.useState<"dark" | "light">("dark");

  React.useEffect(() => {
    setMounted(true);
    const sync = (settings?: AppearanceSettings) => {
      const preset = resolveActiveThemePreset(settings ?? loadAppearanceSettings());
      setAppearanceMode(preset.mode);
    };
    sync();
    const onAppearance = (ev: Event) => {
      const custom = ev as CustomEvent<AppearanceSettings>;
      sync(custom.detail);
    };
    window.addEventListener(APPEARANCE_EVENT, onAppearance);
    return () => window.removeEventListener(APPEARANCE_EVENT, onAppearance);
  }, []);

  const isDark = mounted ? appearanceMode === "dark" || resolvedTheme === "dark" : false;
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={className ?? "text-muted-foreground hover:text-foreground"}
      onClick={() => {
        const next = toggleLightDarkAppearance(setTheme);
        setAppearanceMode(resolveActiveThemePreset(next).mode);
      }}
    >
      {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </Button>
  );
}
