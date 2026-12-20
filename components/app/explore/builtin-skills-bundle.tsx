"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { InstalledSkillClient } from "./types";
import { ToggleSwitch } from "./toggle-switch";
import { SkillCard } from "./skill-card";

interface BuiltInSkillsBundleProps {
  builtInFiltered: InstalledSkillClient[];
  bundleExpanded: boolean;
  hasSearchQuery: boolean;
  masterChecked: boolean;
  masterMixed: boolean;
  onSetBundleExpanded: (next: boolean) => void;
  onToggleBundle: (next: boolean) => void;
  onViewSkill: (skill: InstalledSkillClient) => void;
  onToggleSkill: (skill: InstalledSkillClient, next: boolean) => void;
}

export function BuiltInSkillsBundle({
  builtInFiltered,
  bundleExpanded,
  hasSearchQuery,
  masterChecked,
  masterMixed,
  onSetBundleExpanded,
  onToggleBundle,
  onViewSkill,
  onToggleSkill,
}: BuiltInSkillsBundleProps) {
  const prefersReducedMotion = useReducedMotion();
  const bundleCardRef = React.useRef<HTMLDivElement | null>(null);
  const bundleRegionId = React.useId();

  if (builtInFiltered.length === 0) return null;

  const effectiveBundleExpanded = hasSearchQuery ? builtInFiltered.length > 0 : bundleExpanded;

  return (
    <div
      ref={bundleCardRef}
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          aria-expanded={effectiveBundleExpanded}
          aria-controls={bundleRegionId}
          onClick={() => {
            if (hasSearchQuery) return;
            onSetBundleExpanded(!bundleExpanded);
          }}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 text-left transition-colors hover:bg-secondary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
        >
          {effectiveBundleExpanded ? (
            <ChevronDown className="size-4 shrink-0 text-foreground/80" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-foreground/80" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[13px] font-medium text-foreground">
                Bitter Built-in
              </span>
              <span className="rounded-md border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-foreground/90">
                {builtInFiltered.length}{" "}
                {builtInFiltered.length === 1 ? "skill" : "skills"}
              </span>
            </div>
            <div className="truncate text-[11.5px] text-foreground/80">
              Included with Bitter AI
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {!effectiveBundleExpanded && (
            <button
              type="button"
              onClick={() => {
                onSetBundleExpanded(true);
                bundleCardRef.current?.scrollIntoView({
                  behavior: prefersReducedMotion ? "auto" : "smooth",
                  block: "nearest",
                });
              }}
              className="inline-flex min-h-8 items-center rounded-lg px-2.5 text-xs font-medium text-foreground/85 transition-colors hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              See all
            </button>
          )}
          <ToggleSwitch
            checked={masterChecked}
            indeterminate={masterMixed}
            onChange={onToggleBundle}
            label="Toggle Bitter Built-in skills"
          />
        </div>
      </div>

      {!effectiveBundleExpanded && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border bg-background/35 px-4 py-2.5">
          {builtInFiltered.slice(0, 3).map((skill) => (
            <span
              key={skill.id}
              className="rounded-md border border-border bg-secondary/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90"
            >
              {skill.name}
            </span>
          ))}
          {builtInFiltered.length > 3 && (
            <span className="px-1 text-[11px] font-medium text-foreground/80">
              +{builtInFiltered.length - 3} more
            </span>
          )}
        </div>
      )}

      <AnimatePresence initial={false}>
        {effectiveBundleExpanded && (
          <motion.div
            id={bundleRegionId}
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, height: "auto" }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={{
              duration: prefersReducedMotion ? 0 : 0.18,
              ease: "easeOut",
            }}
            className="overflow-hidden border-t border-border bg-background/40 p-3"
          >
            <div className="grid gap-2.5 sm:grid-cols-2">
              {builtInFiltered.map((skill) => (
                <SkillCard
                  key={skill.id}
                  skill={skill}
                  hideSourceBadge
                  hideDelete
                  onView={() => onViewSkill(skill)}
                  onDelete={() => {}}
                  onToggle={(next) => onToggleSkill(skill, next)}
                />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
