"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Check, Copy, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

const PRESET_DETAILS = {
  Smartest: {
    chain: "deepseek-r1 → qwen3-235b → llama-3.3-70b",
    note: "Deep reasoning for architecture, cross-file refactors, and complex bug audits",
  },
  Balanced: {
    chain: "qwen3-coder → llama-3.3-70b → mistral-small",
    note: "Balanced speed and accuracy for daily coding and CLI workflows",
  },
  Fast: {
    chain: "llama-3.3-70b-fast → gemma-3-27b → qwen2.5-coder",
    note: "Instant responses for quick terminal commands, lookups, and small edits",
  },
} as const;

type PresetKey = keyof typeof PRESET_DETAILS;

export function InteractiveCapabilities() {
  const [copiedCli, setCopiedCli] = React.useState(false);
  const [selectedPreset, setSelectedPreset] = React.useState<PresetKey>("Balanced");
  const cliCommand = 'bitter chat "fix auth tests" --model balanced';

  return (
    <div className="mt-10 grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Primary Wide Card: Inline Diff Specimen */}
      <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-6 lg:col-span-7">
        <div>
          <h3 className="text-base font-medium text-foreground">
            Line-by-line diffs right inside your workspace
          </h3>
          <p className="mt-2 max-w-lg text-sm leading-relaxed text-text-secondary">
            Every file edit appears as a clean inline diff inside the conversation and in Monaco DiffEditor, keeping every change transparent.
          </p>
        </div>

        <div className="mt-6 overflow-hidden rounded-xl border border-border bg-background">
          <div className="flex h-8 items-center justify-between border-b border-border bg-secondary/40 px-3.5 text-xs">
            <span className="font-mono text-foreground">lib/rate-limit.ts</span>
            <span className="font-mono text-[11px] tabular-nums">
              <span className="text-positive">+4</span>{" "}
              <span className="text-destructive">-1</span>
            </span>
          </div>
          <div className="overflow-x-auto py-2.5 font-mono text-xs leading-relaxed">
            <div className="px-3.5 py-0.5 whitespace-pre text-muted-foreground">
              {"  const windowMs = 60_000;"}
            </div>
            <div className="bg-destructive/10 px-3.5 py-0.5 whitespace-pre text-destructive">
              {"- if (bucket.count > maxRequests) return false;"}
            </div>
            <div className="bg-positive/10 px-3.5 py-0.5 whitespace-pre text-positive">
              {"+ if (bucket.count >= maxRequests) {"}
            </div>
            <div className="bg-positive/10 px-3.5 py-0.5 whitespace-pre text-positive">
              {"+   return { allowed: false, retryAfterMs: bucket.resetAt - now };"}
            </div>
            <div className="bg-positive/10 px-3.5 py-0.5 whitespace-pre text-positive">
              {"+ }"}
            </div>
          </div>
        </div>
      </div>

      {/* Secondary Stacked Column */}
      <div className="flex flex-col gap-4 lg:col-span-5">
        <div className="flex flex-1 flex-col justify-between rounded-xl border border-border bg-card p-6">
          <div>
            <h3 className="text-base font-medium text-foreground">
              Desktop, Web, and CLI in one session
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-text-secondary">
              Run the native Windows app with direct local PowerShell access, or continue the same session from your terminal with a personal token.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(cliCommand);
              setCopiedCli(true);
              setTimeout(() => setCopiedCli(false), 1600);
            }}
            className="group mt-5 flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-3.5 py-2.5 text-left font-mono text-xs text-foreground transition-colors duration-150 hover:border-control-border-hover"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Terminal className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
              <span className="truncate">{cliCommand}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 font-sans text-xs text-muted-foreground group-hover:text-foreground">
              {copiedCli ? (
                <>
                  <Check className="size-3.5 stroke-[1.5] text-positive" />
                  <span className="text-positive">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="size-3.5 stroke-[1.5]" />
                  <span>Copy</span>
                </>
              )}
            </span>
          </button>
        </div>

        <div className="flex flex-1 flex-col justify-between rounded-xl border border-border bg-card p-6">
          <div>
            <h3 className="text-base font-medium text-foreground">
              Model routing with automatic fallback
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-text-secondary">
              {PRESET_DETAILS[selectedPreset].note}
            </p>
          </div>

          <div className="mt-5 space-y-2.5">
            <div className="inline-flex h-8 items-center rounded-lg border border-border bg-muted/60 p-0.5 dark:bg-background">
              {(["Smartest", "Balanced", "Fast"] as const).map((preset) => {
                const active = selectedPreset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSelectedPreset(preset)}
                    className={cn(
                      "relative inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs transition-colors duration-150 select-none",
                      active
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="landing-preset-pill"
                        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                        className="surface-active absolute inset-0 rounded-md"
                      />
                    )}
                    <span className="relative z-10">{preset}</span>
                  </button>
                );
              })}
            </div>

            <div className="truncate font-mono text-[11px] text-muted-foreground">
              {PRESET_DETAILS[selectedPreset].chain}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
