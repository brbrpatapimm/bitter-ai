"use client";

import * as React from "react";
import { motion } from "motion/react";
import { FolderGit2, Loader2, Sparkles, Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { springs } from "@/lib/motion";
import type { InstalledSkillClient, SkillGroup, SkillSourceFilter } from "./types";
import { SKILL_SECONDARY_BUTTON_CLASS } from "./utils";
import { SkillCard } from "./skill-card";
import { BuiltInSkillsBundle } from "./builtin-skills-bundle";
import { CandidateSkillsSection } from "./candidate-skills-section";
import { ExternalSkillGroups } from "./external-skill-groups";

interface SkillsFilterCounts {
  all: number;
  builtin: number;
  bitter: number;
  workspace: number;
  external: number;
}

interface SkillsTabViewProps {
  skillFilter: SkillSourceFilter;
  counts: SkillsFilterCounts;
  appliesNextRun: boolean;
  loadingSkills: boolean;
  hasSearchQuery: boolean;
  filteredCount: number;
  builtInFiltered: InstalledSkillClient[];
  userOwnSkills: InstalledSkillClient[];
  groupedExternalSkills: SkillGroup[];
  bundleExpanded: boolean;
  masterChecked: boolean;
  masterMixed: boolean;
  expandedGroups: Record<string, boolean>;
  onSkillFilterChange: (filter: SkillSourceFilter) => void;
  onSetBundleExpanded: (next: boolean) => void;
  onToggleBundle: (next: boolean) => void;
  onSetExpandedGroups: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onViewSkill: (skill: InstalledSkillClient) => void;
  onDeleteSkill: (skill: InstalledSkillClient) => void;
  onToggleSkill: (skill: InstalledSkillClient, next: boolean) => void;
  onOpenMarketplaceSkills: () => void;
  onOpenGithubDialog: () => void;
  onRefreshSkills?: () => void;
}

export function SkillsTabView({
  skillFilter,
  counts,
  appliesNextRun,
  loadingSkills,
  hasSearchQuery,
  filteredCount,
  builtInFiltered,
  userOwnSkills,
  groupedExternalSkills,
  bundleExpanded,
  masterChecked,
  masterMixed,
  expandedGroups,
  onSkillFilterChange,
  onSetBundleExpanded,
  onToggleBundle,
  onSetExpandedGroups,
  onViewSkill,
  onDeleteSkill,
  onToggleSkill,
  onOpenMarketplaceSkills,
  onOpenGithubDialog,
  onRefreshSkills,
}: SkillsTabViewProps) {
  const filterPills = [
    { id: "all", label: `All (${counts.all})` },
    { id: "builtin", label: `Built-in (${counts.builtin})` },
    { id: "bitter", label: `Bitter AI (${counts.bitter})` },
    { id: "workspace", label: `Workspace (${counts.workspace})` },
    { id: "external", label: `Detected on PC (${counts.external})` },
  ] as const;

  return (
    <motion.div
      key="tab-skills"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="mt-4 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterPills.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onSkillFilterChange(f.id)}
              className={cn(
                "min-h-8 rounded-lg border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                skillFilter === f.id
                  ? "border-foreground/35 bg-secondary font-medium text-foreground"
                  : "border-border bg-card text-foreground/80 hover:text-foreground"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        {appliesNextRun && (
          <span
            role="status"
            className="rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground/90"
          >
            Applies to next run
          </span>
        )}
      </div>

      <CandidateSkillsSection onPromoted={onRefreshSkills} />

      {loadingSkills ? (
        <div className="flex items-center justify-center rounded-xl border border-border bg-card py-14 text-xs text-foreground/80">
          <Loader2 className="mr-2 size-4 animate-spin" />
          Scanning skills...
        </div>
      ) : filteredCount === 0 ? (
        <div className="rounded-xl border border-border bg-card px-6 py-12 text-center">
          <Sparkles className="mx-auto size-6 stroke-[1.5] text-foreground/75" />
          <p className="mt-3 text-sm font-medium text-foreground">
            {hasSearchQuery ? "No matching skills" : "No skills yet"}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onOpenMarketplaceSkills}
              className={SKILL_SECONDARY_BUTTON_CLASS}
            >
              <Store className="size-3.5" />
              <span>Marketplace</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onOpenGithubDialog}
              className={SKILL_SECONDARY_BUTTON_CLASS}
            >
              <FolderGit2 className="size-3.5" />
              <span>Install GitHub URL</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <BuiltInSkillsBundle
            builtInFiltered={builtInFiltered}
            bundleExpanded={bundleExpanded}
            hasSearchQuery={hasSearchQuery}
            masterChecked={masterChecked}
            masterMixed={masterMixed}
            onSetBundleExpanded={onSetBundleExpanded}
            onToggleBundle={onToggleBundle}
            onViewSkill={onViewSkill}
            onToggleSkill={onToggleSkill}
          />

          {userOwnSkills.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-medium text-foreground/80">
                  Installed ({userOwnSkills.length})
                </h2>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {userOwnSkills.map((skill) => (
                  <SkillCard
                    key={skill.id}
                    skill={skill}
                    onView={() => onViewSkill(skill)}
                    onDelete={() => onDeleteSkill(skill)}
                    onToggle={(next) => onToggleSkill(skill, next)}
                  />
                ))}
              </div>
            </div>
          )}

          <ExternalSkillGroups
            groups={groupedExternalSkills}
            expandedGroups={expandedGroups}
            hasSearchQuery={hasSearchQuery}
            onSetExpandedGroups={onSetExpandedGroups}
            onViewSkill={onViewSkill}
            onDeleteSkill={onDeleteSkill}
            onToggleSkill={onToggleSkill}
          />
        </div>
      )}
    </motion.div>
  );
}
