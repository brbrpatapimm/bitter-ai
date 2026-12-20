"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import type { InstalledSkillClient, SkillGroup } from "./types";
import { SkillCard } from "./skill-card";

interface ExternalSkillGroupsProps {
  groups: SkillGroup[];
  expandedGroups: Record<string, boolean>;
  hasSearchQuery: boolean;
  onSetExpandedGroups: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onViewSkill: (skill: InstalledSkillClient) => void;
  onDeleteSkill: (skill: InstalledSkillClient) => void;
  onToggleSkill: (skill: InstalledSkillClient, next: boolean) => void;
}

export function ExternalSkillGroups({
  groups,
  expandedGroups,
  hasSearchQuery,
  onSetExpandedGroups,
  onViewSkill,
  onDeleteSkill,
  onToggleSkill,
}: ExternalSkillGroupsProps) {
  const prefersReducedMotion = useReducedMotion();

  if (groups.length === 0) return null;

  const externalFilteredCount = groups.reduce((a, g) => a + g.items.length, 0);
  const allOpen = groups.every((g) => expandedGroups[g.label]);

  const handleToggleAll = () => {
    const next: Record<string, boolean> = {};
    for (const g of groups) {
      next[g.label] = !allOpen;
    }
    onSetExpandedGroups(next);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-medium text-foreground/80">
          Detected on PC ({externalFilteredCount})
        </h2>
        <button
          type="button"
          onClick={handleToggleAll}
          className="min-h-8 rounded px-2 text-xs text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>

      <div className="space-y-2">
        {groups.map((group) => {
          const isOpen = hasSearchQuery || Boolean(expandedGroups[group.label]);
          return (
            <div
              key={group.label}
              className="overflow-hidden rounded-xl border border-border bg-card"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() =>
                  onSetExpandedGroups((prev) => ({
                    ...prev,
                    [group.label]: !Boolean(expandedGroups[group.label]),
                  }))
                }
                className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-secondary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {isOpen ? (
                    <ChevronDown className="size-3.5 shrink-0 text-foreground/75" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-foreground/75" />
                  )}
                  <BrandAvatar src={group.avatarUrl} name={group.label} size="sm" />
                  <span className="truncate text-[13px] font-medium text-foreground">
                    {group.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-[11px] tabular-nums text-foreground/80">
                    {group.enabledCount}/{group.items.length} active
                  </span>
                </div>
              </button>

              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
                    animate={
                      prefersReducedMotion ? { opacity: 1 } : { opacity: 1, height: "auto" }
                    }
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={{
                      duration: prefersReducedMotion ? 0 : 0.18,
                      ease: "easeOut",
                    }}
                    className="overflow-hidden border-t border-border bg-background/40 p-3"
                  >
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {group.items.map((skill) => (
                        <SkillCard
                          key={skill.id}
                          skill={skill}
                          onView={() => onViewSkill(skill)}
                          onDelete={() => onDeleteSkill(skill)}
                          onToggle={(next) => onToggleSkill(skill, next)}
                        />
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </div>
  );
}
