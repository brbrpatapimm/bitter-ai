"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { CustomThemeInput } from "./use-appearance-settings";

interface CustomThemeFormProps {
  onSave: (input: CustomThemeInput) => void;
  onCancel: () => void;
}

export function CustomThemeForm({ onSave, onCancel }: CustomThemeFormProps) {
  const [name, setName] = React.useState("");
  const [mode, setMode] = React.useState<"dark" | "light">("dark");
  const [background, setBackground] = React.useState("#11131a");
  const [surface, setSurface] = React.useState("#1a1d29");
  const [accent, setAccent] = React.useState("#60a5fa");
  const [text, setText] = React.useState("#eef2ff");

  const handleSave = () => {
    onSave({ name, mode, background, surface, accent, text });
    setName("");
  };

  const swatches = [
    { label: "Bg", val: background, set: setBackground },
    { label: "Card", val: surface, set: setSurface },
    { label: "Accent", val: accent, set: setAccent },
    { label: "Text", val: text, set: setText },
  ] as const;

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Custom Theme</CardTitle>
        <div className="inline-flex rounded-lg border border-input bg-card p-1">
          {(["dark", "light"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={cn(
                "min-h-9 rounded-md px-3 text-xs font-medium capitalize transition-colors",
                mode === m
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-5">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Theme name"
          className="text-xs sm:col-span-1"
        />
        {swatches.map((swatch) => (
          <label
            key={swatch.label}
            className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 text-xs text-muted-foreground hover:border-control-border-hover"
          >
            <span>{swatch.label}</span>
            <input
              type="color"
              value={swatch.val}
              onChange={(e) => swatch.set(e.target.value)}
              className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
            />
          </label>
        ))}
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} className="text-xs">
          Cancel
        </Button>
        <Button type="button" onClick={handleSave} className="text-xs">
          Save
        </Button>
      </div>
    </div>
  );
}
