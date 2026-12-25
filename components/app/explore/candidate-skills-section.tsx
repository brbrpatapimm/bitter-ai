"use client";

import * as React from "react";
import { Check, ChevronDown, ChevronRight, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface CandidateSkillItem {
  slug: string;
  name: string;
  description: string;
  triggers: string[];
  status: string;
  updatedAt: string;
  content: string;
}

export function CandidateSkillsSection({
  onPromoted,
}: {
  onPromoted?: () => void;
}) {
  const [candidates, setCandidates] = React.useState<CandidateSkillItem[]>([]);
  const [expandedSlug, setExpandedSlug] = React.useState<string | null>(null);
  const [busySlug, setBusySlug] = React.useState<string | null>(null);

  const loadCandidates = React.useCallback(async () => {
    try {
      const res = await fetch("/api/customizations/skills?candidates=1", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { candidates?: CandidateSkillItem[] };
      if (Array.isArray(data.candidates)) setCandidates(data.candidates);
    } catch {
      // Non-fatal candidate list fetch
    }
  }, []);

  React.useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  if (candidates.length === 0) return null;

  const handlePromote = async (slug: string) => {
    setBusySlug(slug);
    try {
      const res = await fetch("/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "promote_candidate", slug, userApproved: true }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; candidates?: CandidateSkillItem[] } | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.error || "Failed to promote skill candidate");
        return;
      }
      if (Array.isArray(data.candidates)) setCandidates(data.candidates);
      else await loadCandidates();
      toast.success(`Promoted "${slug}" to active skills`);
      onPromoted?.();
    } finally {
      setBusySlug(null);
    }
  };

  const handleDelete = async (slug: string) => {
    setBusySlug(slug);
    try {
      const res = await fetch("/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_candidate", slug }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; candidates?: CandidateSkillItem[] } | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.error || "Failed to remove candidate");
        return;
      }
      if (Array.isArray(data.candidates)) setCandidates(data.candidates);
      else await loadCandidates();
      toast.success(`Removed candidate "${slug}"`);
    } finally {
      setBusySlug(null);
    }
  };

  return (
    <div data-candidate-skills-section="true" className="space-y-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-3.5 text-amber-500" />
          <h2 className="text-xs font-medium text-foreground">
            Pending Learned Candidates ({candidates.length})
          </h2>
        </div>
        <span className="text-[11px] text-muted-foreground">
          Review before activating
        </span>
      </div>

      <div className="space-y-2">
        {candidates.map((cand) => {
          const isOpen = expandedSlug === cand.slug;
          const isBusy = busySlug === cand.slug;
          return (
            <div key={cand.slug} className="rounded-lg border border-border bg-card p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setExpandedSlug(isOpen ? null : cand.slug)}
                    className="flex items-center gap-1.5 text-left"
                  >
                    {isOpen ? (
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {cand.slug}
                    </span>
                    <Badge variant="outline" className="h-4 px-1.5 font-mono text-[9.5px] text-amber-600 dark:text-amber-400">
                      {cand.status}
                    </Badge>
                  </button>
                  <p className="mt-1 pl-5 text-[11.5px] text-muted-foreground">
                    {cand.description}
                  </p>
                  {cand.triggers.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1 pl-5">
                      {cand.triggers.map((t) => (
                        <span key={t} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => void handlePromote(cand.slug)}
                    className="h-6 gap-1 rounded-md px-2 text-[11px]"
                  >
                    <Check className="size-3" />
                    <span>Promote</span>
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={isBusy}
                    aria-label={`Delete candidate ${cand.slug}`}
                    title="Delete candidate"
                    onClick={() => void handleDelete(cand.slug)}
                    className="size-6 rounded-md text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              </div>

              {isOpen && (
                <pre className="mt-2.5 max-h-56 overflow-auto rounded-md border border-border/70 bg-background/70 p-2.5 font-mono text-[10.5px] leading-relaxed text-foreground">
                  {cand.content}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
