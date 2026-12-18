"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface SettingsSwitchProps {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}

export function SettingsSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: SettingsSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-150 ease-out motion-reduce:transition-none",
          checked
            ? "border-foreground bg-foreground"
            : "border-input bg-secondary hover:border-control-border-hover"
        )}
      >
        <span
          className={cn(
            "inline-block size-4.5 rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none",
            checked ? "translate-x-5.5 bg-background" : "translate-x-0.5 bg-muted-foreground"
          )}
        />
      </span>
    </button>
  );
}
