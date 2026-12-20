"use client";

import * as React from "react";
import { BookOpen, ExternalLink, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import type { InstalledSkillClient } from "./types";
import { isBuiltInSkill } from "./utils";
import { ToggleSwitch } from "./toggle-switch";

interface SkillCardProps {
  skill: InstalledSkillClient;
  onView: () => void;
  onDelete: () => void;
  onToggle: (next: boolean) => void;
  hideSourceBadge?: boolean;
  hideDelete?: boolean;
}

export const SkillCard = React.memo(function SkillCard({
  skill,
  onView,
  onDelete,
  onToggle,
  hideSourceBadge = false,
  hideDelete = false,
}: SkillCardProps) {
  const builtIn = isBuiltInSkill(skill);
  const canDelete = skill.removable && !builtIn && !hideDelete;

  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover hover:bg-secondary/20">
      <div className="flex items-start gap-2.5">
        <BrandAvatar src={skill.avatarUrl} name={skill.name} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">
              {skill.name}
            </span>
            <ToggleSwitch
              checked={skill.enabled}
              onChange={onToggle}
              label={`Toggle ${skill.name}`}
            />
          </div>
          <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-foreground/80">
            {skill.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {!hideSourceBadge && (
            <Badge
              variant="outline"
              className="h-5 max-w-[140px] truncate px-1.5 font-mono text-[10px] text-foreground/85"
            >
              {skill.sourceLabel}
            </Badge>
          )}
          {skill.sourceUrl && (
            <a
              href={skill.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-[11px] text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={skill.sourceUrl}
            >
              <ExternalLink className="size-3" />
              <span>GitHub</span>
            </a>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onView}
            className="h-8 min-h-8 gap-1 px-2.5 text-xs text-foreground/85 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BookOpen className="size-3.5" />
            <span>View</span>
          </Button>
          {canDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Delete ${skill.name}`}
              onClick={onDelete}
              className="size-8 min-h-8 text-foreground/75 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});
