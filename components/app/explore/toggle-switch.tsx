"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface ToggleSwitchProps {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}

export function ToggleSwitch({
  checked,
  indeterminate = false,
  disabled,
  onChange,
  label,
}: ToggleSwitchProps) {
  const handleToggle = () => {
    // Indeterminate (mixed) turns all ON first
    onChange(indeterminate ? true : !checked);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      disabled={disabled}
      onClick={handleToggle}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-1 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-5 w-9 items-center rounded-full border transition-colors duration-150",
          indeterminate
            ? "border-foreground/50 bg-secondary"
            : checked
              ? "border-foreground bg-foreground"
              : "border-border bg-secondary"
        )}
      >
        {indeterminate ? (
          <span className="mx-auto block h-0.5 w-3.5 rounded-full bg-foreground" />
        ) : (
          <span
            className={cn(
              "inline-block size-3.5 rounded-full transition-transform duration-150",
              checked
                ? "translate-x-[18px] bg-background"
                : "translate-x-[2px] bg-foreground/70"
            )}
          />
        )}
      </span>
    </button>
  );
}
