"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface ProviderToggleSwitchProps {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}

export function ProviderToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: ProviderToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-150",
          checked
            ? "border-action-accent bg-action-accent"
            : "border-input bg-secondary hover:border-control-border-hover"
        )}
      >
        <span
          className={cn(
            "inline-block size-4.5 rounded-full bg-white shadow-sm transition-transform duration-150",
            checked ? "translate-x-5.5" : "translate-x-0.5"
          )}
        />
      </span>
    </button>
  );
}
