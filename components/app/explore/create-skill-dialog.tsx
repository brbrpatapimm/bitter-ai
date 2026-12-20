"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InstallScope } from "./types";

interface CreateCustomSkillDialogProps {
  open: boolean;
  name: string;
  description: string;
  body: string;
  scope: InstallScope;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onScopeChange: (scope: InstallScope) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function CreateCustomSkillDialog({
  open,
  name,
  description,
  body,
  scope,
  creating,
  onOpenChange,
  onNameChange,
  onDescriptionChange,
  onBodyChange,
  onScopeChange,
  onSubmit,
}: CreateCustomSkillDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create Custom Skill</DialogTitle>
          <DialogDescription>
            Define reusable instructions (`SKILL.md`) that Bitter AI will follow automatically.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="skill-name" className="text-xs">
              Skill name
            </Label>
            <Input
              id="skill-name"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="Name"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="skill-desc" className="text-xs">
              Description
            </Label>
            <Input
              id="skill-desc"
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              placeholder="Description"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="skill-body" className="text-xs">
              Instructions
            </Label>
            <textarea
              id="skill-body"
              rows={7}
              value={body}
              onChange={(e) => onBodyChange(e.target.value)}
              placeholder="Instructions..."
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-xs text-muted-foreground">Scope:</Label>
            {(["global", "workspace"] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => onScopeChange(sc)}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-xs capitalize",
                  scope === sc
                    ? "border-foreground/40 bg-secondary text-foreground"
                    : "border-border text-muted-foreground"
                )}
              >
                {sc}
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || !body.trim() || creating}>
              {creating && <Loader2 className="size-3.5 animate-spin" />}
              <span>Save skill</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
