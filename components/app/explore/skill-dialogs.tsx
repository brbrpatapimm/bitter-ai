"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InstallScope, InstalledSkillClient } from "./types";

interface InstallGithubSkillDialogProps {
  open: boolean;
  githubUrl: string;
  githubScope: InstallScope;
  installing: boolean;
  onOpenChange: (open: boolean) => void;
  onUrlChange: (value: string) => void;
  onScopeChange: (scope: InstallScope) => void;
  onSubmit: (e: React.FormEvent) => void;
}

const SCOPE_OPTIONS = [
  { id: "global", title: "Global", desc: "~/.bitter-ai/skills" },
  { id: "workspace", title: "Workspace", desc: ".bitter/skills" },
] as const;

export function InstallGithubSkillDialog({
  open,
  githubUrl,
  githubScope,
  installing,
  onOpenChange,
  onUrlChange,
  onScopeChange,
  onSubmit,
}: InstallGithubSkillDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Install Skill from GitHub</DialogTitle>
          <DialogDescription>
            Paste a GitHub repository URL, subfolder URL, raw SKILL.md URL, or owner/repo shorthand.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="gh-skill-url" className="text-xs">
              GitHub URL or owner/repo
            </Label>
            <Input
              id="gh-skill-url"
              value={githubUrl}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder="GitHub or SKILL.md URL"
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Install location</Label>
            <div className="grid grid-cols-2 gap-2">
              {SCOPE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onScopeChange(opt.id)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors",
                    githubScope === opt.id
                      ? "border-foreground/40 bg-secondary"
                      : "border-border bg-card hover:bg-secondary/40"
                  )}
                >
                  <div className="text-xs font-medium text-foreground">{opt.title}</div>
                  <div className="font-mono text-[10px] text-muted-foreground">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!githubUrl.trim() || installing}>
              {installing && <Loader2 className="size-3.5 animate-spin" />}
              <span>Install skill</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ViewSkillDialogProps {
  skill: InstalledSkillClient | null;
  onClose: () => void;
}

export function ViewSkillDialog({ skill, onClose }: ViewSkillDialogProps) {
  return (
    <Dialog
      open={Boolean(skill)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            {skill && <BrandAvatar src={skill.avatarUrl} name={skill.name} size="sm" />}
            <span>{skill?.name}</span>
            {skill && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {skill.sourceLabel}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="truncate font-mono text-[11px]">
            {skill?.filePath}
          </DialogDescription>
        </DialogHeader>
        <pre className="max-h-[420px] overflow-auto rounded-xl border border-border bg-background/70 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
          {skill?.content}
        </pre>
        <DialogFooter>
          {skill && (
            <CopyButton
              value={skill.content}
              variant="outline"
              size="sm"
              copyLabel="Copy SKILL.md"
              copiedLabel="Copied"
              successTone="neutral"
            >
              Copy SKILL.md
            </CopyButton>
          )}
          <Button type="button" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
