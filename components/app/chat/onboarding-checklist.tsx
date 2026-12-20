"use client";

import * as React from "react";
import { CheckCircle2, Compass, FolderOpen, ShieldCheck, X } from "lucide-react";

const STORAGE_KEY = "bitter_onboarding_dismissed_v1";

interface OnboardingChecklistProps {
  onInsertPrompt: (prompt: string) => void;
}

export function OnboardingChecklist({ onInsertPrompt }: OnboardingChecklistProps) {
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      setDismissed(false);
    }
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Ignore storage errors
    }
  };

  const reopen = () => {
    setDismissed(false);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  if (dismissed) {
    return (
      <div className="mt-2 flex justify-center">
        <button
          type="button"
          onClick={reopen}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Compass className="size-3" />
          <span>Quick start guide</span>
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label="Quick start guide"
      className="mt-4 rounded-xl border border-border/80 bg-card/70 px-3.5 py-3 text-left"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Compass className="size-3.5 text-muted-foreground" />
          <span>Quick start</span>
        </span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss quick start guide"
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <ul className="mt-2 grid gap-1.5 text-[11.5px] text-muted-foreground sm:grid-cols-2">
        <li className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5">
          <FolderOpen className="mt-0.5 size-3.5 shrink-0 text-foreground/70" />
          <span>Pick a local workspace folder from the sidebar first.</span>
        </li>
        <li className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-foreground/70" />
          <span>Review permissions, model, and effort below the input box.</span>
        </li>
        <li className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-foreground/70" />
          <button
            type="button"
            onClick={() => onInsertPrompt("Inspect the workspace and summarize the main modules.")}
            className="text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Try a safe read-only prompt (no files edited).
          </button>
        </li>
        <li className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-foreground/70" />
          <span>Inspect diffs and test status in the right panel after each turn.</span>
        </li>
      </ul>
    </section>
  );
}
