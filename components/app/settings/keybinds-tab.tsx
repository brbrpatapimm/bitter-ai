"use client";

import * as React from "react";
import { motion } from "motion/react";
import { RotateCcw, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { springs } from "@/lib/motion";
import {
  KEYBIND_DEFINITIONS,
  formatChordTokens,
  type KeybindActionId,
  type KeybindGroup,
  type KeybindMap,
} from "@/lib/keybinds-store";
import type { PendingKeybindConflict } from "./settings-types";

const KEYBIND_GROUPS: KeybindGroup[] = ["Navigation", "Chat", "Workspace"];

interface KeybindsTabProps {
  keybinds: KeybindMap;
  recordingId: KeybindActionId | null;
  pendingConflict: PendingKeybindConflict | null;
  isMac: boolean;
  sidebarSearch: string;
  onToggleRecording: (id: KeybindActionId) => void;
  onResetSingle: (id: KeybindActionId) => void;
  onClearSingle: (id: KeybindActionId) => void;
  onSwapConflict: () => void;
  onCancelConflict: () => void;
}

export function KeybindsTab({
  keybinds,
  recordingId,
  pendingConflict,
  isMac,
  sidebarSearch,
  onToggleRecording,
  onResetSingle,
  onClearSingle,
  onSwapConflict,
  onCancelConflict,
}: KeybindsTabProps) {
  const [keybindFilter, setKeybindFilter] = React.useState("");
  const activeKeybindQuery = (keybindFilter || sidebarSearch).trim().toLowerCase();

  return (
    <motion.div
      key="keybinds"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative w-full max-w-[280px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keybindFilter}
            onChange={(e) => setKeybindFilter(e.target.value)}
            placeholder="Filter shortcuts"
            aria-label="Filter shortcuts"
            className="pl-9 text-xs"
          />
        </div>
        <span className="text-xs text-muted-foreground">
          Click any shortcut to rebind
        </span>
      </div>

      {pendingConflict && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
          <span className="text-foreground">
            <span className="font-mono font-medium">
              {formatChordTokens(pendingConflict.chord, isMac).join(" + ")}
            </span>{" "}
            is already used by{" "}
            <span className="font-medium">{pendingConflict.conflictDef.label}</span>
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={onSwapConflict}
              className="text-xs"
            >
              Swap
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={onCancelConflict}
              className="text-xs"
            >
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {KEYBIND_GROUPS.map((group) => {
        const groupItems = KEYBIND_DEFINITIONS.filter((def) => {
          if (def.group !== group) return false;
          if (!activeKeybindQuery) return true;
          const chordStr = formatChordTokens(keybinds[def.id], isMac)
            .join("+")
            .toLowerCase();
          return (
            def.label.toLowerCase().includes(activeKeybindQuery) ||
            chordStr.includes(activeKeybindQuery) ||
            group.toLowerCase().includes(activeKeybindQuery)
          );
        });

        if (groupItems.length === 0) return null;

        return (
          <section key={group} className="space-y-2.5">
            <CardSectionHeading>{group}</CardSectionHeading>

            <Card className="divide-y divide-border">
              {groupItems.map((def) => {
                const currentChord = keybinds[def.id] || "";
                const isRecording = recordingId === def.id;
                const isModified = currentChord !== def.defaultChord;
                const tokensList = formatChordTokens(currentChord, isMac);

                return (
                  <CardRow key={def.id} className="flex-wrap sm:flex-nowrap">
                    <div className="flex items-center gap-2">
                      <CardTitle>{def.label}</CardTitle>
                      {isModified && (
                        <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          Custom
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleRecording(def.id)}
                        className={cn(
                          "inline-flex min-h-11 min-w-[104px] items-center justify-center gap-1 rounded-lg border px-3 py-1.5 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isRecording
                            ? "animate-pulse border-foreground bg-secondary text-foreground"
                            : "border-input bg-background text-foreground hover:border-control-border-hover hover:bg-secondary/60"
                        )}
                      >
                        {isRecording ? (
                          <span className="font-medium">Press keys...</span>
                        ) : tokensList.length > 0 ? (
                          tokensList.map((tok, idx) => (
                            <kbd
                              key={`${def.id}-${idx}`}
                              className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
                            >
                              {tok}
                            </kbd>
                          ))
                        ) : (
                          <span className="text-muted-foreground">Unbound</span>
                        )}
                      </button>

                      {isModified && (
                        <Button
                          type="button"
                          size="icon-lg"
                          variant="ghost"
                          aria-label={`Reset ${def.label}`}
                          title="Reset"
                          onClick={() => onResetSingle(def.id)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <RotateCcw className="size-4" />
                        </Button>
                      )}

                      {currentChord && !isRecording && (
                        <Button
                          type="button"
                          size="icon-lg"
                          variant="ghost"
                          aria-label={`Clear ${def.label}`}
                          title="Unbind"
                          onClick={() => onClearSingle(def.id)}
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <X className="size-4" />
                        </Button>
                      )}
                    </div>
                  </CardRow>
                );
              })}
            </Card>
          </section>
        );
      })}
    </motion.div>
  );
}
