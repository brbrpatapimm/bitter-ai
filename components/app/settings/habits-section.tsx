"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { HabitItem } from "./settings-types";

interface HabitsSectionProps {
  habitsList: HabitItem[];
  habitsDraft: string;
  savingHabits: boolean;
  onHabitsDraftChange: (value: string) => void;
  onSaveHabits: () => void;
  onHabitAction: (action: "confirm_habit" | "delete_habit", id: string) => void;
}

export function HabitsSection({
  habitsList,
  habitsDraft,
  savingHabits,
  onHabitsDraftChange,
  onSaveHabits,
  onHabitAction,
}: HabitsSectionProps) {
  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-foreground">
            Global Habits (HABITS.md)
          </p>
          <p className="text-[11px] text-muted-foreground">
            Scope-filtered recurring workflows across all sessions ([global] or [project:...]).
          </p>
        </div>
        <span className="font-mono text-[10.5px] text-muted-foreground">
          {habitsList.filter((h) => h.status === "confirmed").length} active
        </span>
      </div>

      {habitsList.length > 0 && (
        <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border/70 bg-background/60 p-2">
          {habitsList.map((h) => (
            <div
              key={h.id}
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11.5px] hover:bg-secondary/50"
            >
              <div className="min-w-0 flex-1">
                <span className="mr-1.5 rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {h.scope}
                </span>
                <span className="text-foreground/90">{h.action}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {h.status === "candidate" && (
                  <button
                    type="button"
                    disabled={savingHabits}
                    onClick={() => onHabitAction("confirm_habit", h.id)}
                    className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-foreground hover:bg-secondary/80"
                  >
                    Enable
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingHabits}
                  aria-label="Remove habit"
                  onClick={() => onHabitAction("delete_habit", h.id)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <textarea
        rows={3}
        value={habitsDraft}
        onChange={(e) => onHabitsDraftChange(e.target.value)}
        placeholder="- [global | trigger:after_build | safety:auto] Automatically run smoke test after build succeeds."
        className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
      />
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          disabled={savingHabits}
          onClick={onSaveHabits}
          className="text-xs"
        >
          {savingHabits && <Loader2 className="size-3.5 animate-spin" />}
          <span>Save Habits</span>
        </Button>
      </div>
    </div>
  );
}
