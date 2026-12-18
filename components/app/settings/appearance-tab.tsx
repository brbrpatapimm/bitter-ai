"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Check, Grid2X2, Palette, Plus, Type, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { springs } from "@/lib/motion";
import {
  APP_FONT_PRESETS,
  type AppearanceSettings,
  type AppearanceThemePreset,
} from "@/lib/appearance-store";
import { CustomThemeForm } from "./custom-theme-form";
import { SettingsSwitch } from "./settings-switch";
import type { CustomThemeInput } from "./use-appearance-settings";

interface AppearanceTabProps {
  appearance: AppearanceSettings;
  allThemes: AppearanceThemePreset[];
  onUpdateAppearance: (patch: Partial<AppearanceSettings>) => void;
  onSaveCustomTheme: (input: CustomThemeInput) => void;
  onDeleteCustomTheme: (id: string) => void;
}

export function AppearanceTab({
  appearance,
  allThemes,
  onUpdateAppearance,
  onSaveCustomTheme,
  onDeleteCustomTheme,
}: AppearanceTabProps) {
  const [themeFilter, setThemeFilter] = React.useState<"all" | "dark" | "light" | "custom">("all");
  const [showCustomThemeForm, setShowCustomThemeForm] = React.useState(false);

  const visibleThemes = React.useMemo(() => {
    if (themeFilter === "dark") return allThemes.filter((t) => t.mode === "dark");
    if (themeFilter === "light") return allThemes.filter((t) => t.mode === "light");
    if (themeFilter === "custom") return allThemes.filter((t) => Boolean(t.isCustom));
    return allThemes;
  }, [allThemes, themeFilter]);

  return (
    <motion.div
      key="appearance"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-3"
    >
      <CardSectionHeading>Theme</CardSectionHeading>

      <Card className="divide-y divide-border">
        {/* Theme Swatches Row */}
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <Palette className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="space-y-0.5">
                <CardTitle>Color scheme</CardTitle>
                <CardDescription>
                  Choose a dark, light, or custom palette for the whole app.
                </CardDescription>
              </div>
            </div>

            <Select
              value={themeFilter}
              onValueChange={(val) =>
                setThemeFilter(val as "all" | "dark" | "light" | "custom")
              }
            >
              <SelectTrigger className="w-[156px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all">Color Themes</SelectItem>
                <SelectItem value="dark">Dark</SelectItem>
                <SelectItem value="light">Light</SelectItem>
                <SelectItem value="custom">Custom</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {showCustomThemeForm && (
            <CustomThemeForm
              onSave={(input) => {
                onSaveCustomTheme(input);
                setShowCustomThemeForm(false);
              }}
              onCancel={() => setShowCustomThemeForm(false)}
            />
          )}

          {/* 3-Column Theme Swatch Grid */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <button
              type="button"
              onClick={() => setShowCustomThemeForm((v) => !v)}
              className="flex min-h-[72px] flex-col justify-between gap-2 rounded-xl border border-input bg-background p-2.5 text-left transition-colors duration-150 hover:border-control-border-hover hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex h-6 w-full items-center justify-center rounded-md bg-secondary text-muted-foreground">
                <Plus className="size-4" />
              </div>
              <span className="text-xs font-medium text-foreground">
                Add Custom Theme
              </span>
            </button>

            {visibleThemes.map((preset) => {
              const isSelected = appearance.themeId === preset.id;
              return (
                <div
                  key={preset.id}
                  className={cn(
                    "group relative rounded-xl border p-2.5 transition-colors duration-150",
                    isSelected
                      ? "border-foreground bg-secondary/50 ring-1 ring-foreground/25"
                      : "border-border bg-background hover:border-control-border-hover hover:bg-secondary/35"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onUpdateAppearance({ themeId: preset.id })}
                    className="flex min-h-[54px] w-full flex-col justify-between gap-2 text-left focus-visible:outline-none"
                  >
                    <div className="grid h-6 w-full grid-cols-4 overflow-hidden rounded-md border border-border">
                      {preset.swatches.map((hex, i) => (
                        <span
                          key={`${preset.id}-${i}`}
                          style={{ backgroundColor: hex }}
                          className="block h-full w-full"
                        />
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-foreground">
                        {preset.name}
                      </span>
                      {isSelected && (
                        <Check className="size-3.5 shrink-0 text-foreground" />
                      )}
                    </div>
                  </button>
                  {preset.isCustom && (
                    <button
                      type="button"
                      aria-label={`Delete ${preset.name}`}
                      onClick={() => onDeleteCustomTheme(preset.id)}
                      className="absolute right-1.5 top-1.5 hidden size-8 items-center justify-center rounded-md bg-background/90 text-muted-foreground hover:text-destructive group-hover:flex"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Interface Grid Row */}
        <CardRow>
          <div className="flex items-start gap-3">
            <Grid2X2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="space-y-0.5">
              <CardTitle>Interface Grid</CardTitle>
              <CardDescription>Show a subtle grid overlay across the workspace.</CardDescription>
            </div>
          </div>
          <SettingsSwitch
            ariaLabel="Interface Grid"
            checked={appearance.interfaceGrid}
            onToggle={() =>
              onUpdateAppearance({ interfaceGrid: !appearance.interfaceGrid })
            }
          />
        </CardRow>

        {/* App Font Row */}
        <div className="space-y-3 p-4">
          <div className="flex items-start gap-3">
            <Type className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="space-y-0.5">
              <CardTitle>App Font</CardTitle>
              <CardDescription>
                Active font:{" "}
                {APP_FONT_PRESETS.find((f) => f.id === appearance.fontId)?.name || "Inter"}
              </CardDescription>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pl-7">
            {APP_FONT_PRESETS.map((font) => {
              const isSelected = appearance.fontId === font.id;
              return (
                <button
                  key={font.id}
                  type="button"
                  title={font.name}
                  onClick={() => onUpdateAppearance({ fontId: font.id })}
                  className={cn(
                    "relative flex size-12 flex-col items-center justify-center rounded-lg border text-[16px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isSelected
                      ? "border-foreground bg-secondary text-foreground"
                      : "border-input bg-background text-muted-foreground hover:border-control-border-hover hover:text-foreground"
                  )}
                  style={{ fontFamily: font.stack }}
                >
                  {isSelected && (
                    <span className="absolute left-1 top-1 flex size-3.5 items-center justify-center rounded-full bg-foreground text-background">
                      <Check className="size-2.5" />
                    </span>
                  )}
                  <span>Aa</span>
                </button>
              );
            })}
          </div>
        </div>
      </Card>
    </motion.div>
  );
}
