"use client";

import * as React from "react";
import {
  Brain,
  Clock,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardSectionHeading } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { ScheduledAutomationItem } from "@/lib/types";

interface AutomationsPaneProps {
  activeWorkspaceCwd?: string | null;
  onRunPromptInChat?: (prompt: string) => void;
  onCountChange?: (activeCount: number) => void;
}

const INTERVAL_OPTIONS = [
  { label: "Every 15m", value: 15 },
  { label: "Every 1h", value: 60 },
  { label: "Every 6h", value: 360 },
  { label: "Daily", value: 1440 },
];

const STARTER_ROUTINES = [
  {
    name: "Daily AI & Tech Brief",
    prompt: "Run deep research on the most important AI and technology releases today, and summarize them into 5 concise bullets with source links.",
    intervalMinutes: 1440,
  },
  {
    name: "Workspace Git Health Check",
    prompt: "Check git status and summarize uncommitted files in the active workspace with prioritized next steps.",
    intervalMinutes: 60,
  },
  {
    name: "Hourly Trend Monitor",
    prompt: "Search for the latest developments in Next.js, TypeScript, and open-source AI tools today and share a brief summary.",
    intervalMinutes: 360,
  },
];

function formatInterval(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) {
    const d = minutes / 1440;
    return d === 1 ? "Daily" : `Every ${d}d`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    return `Every ${minutes / 60}h`;
  }
  return `Every ${minutes}m`;
}

export function AutomationsPane({
  activeWorkspaceCwd,
  onRunPromptInChat,
  onCountChange,
}: AutomationsPaneProps) {
  const [automations, setAutomations] = React.useState<ScheduledAutomationItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [runningId, setRunningId] = React.useState<string | null>(null);
  const [showCreator, setShowCreator] = React.useState(false);
  const [name, setName] = React.useState("");
  const [prompt, setPrompt] = React.useState("");
  const [intervalMinutes, setIntervalMinutes] = React.useState(60);
  const [creating, setCreating] = React.useState(false);

  // Auto-learned habits & global memory editor
  const [memoryDraft, setMemoryDraft] = React.useState("");
  const [savingMemory, setSavingMemory] = React.useState(false);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    try {
      const [aRes, mRes] = await Promise.all([
        fetch("/api/automations", { cache: "no-store" }),
        fetch("/api/memory", { cache: "no-store" }),
      ]);
      if (aRes.ok) {
        const aData = (await aRes.json()) as { automations?: ScheduledAutomationItem[] };
        const list = Array.isArray(aData.automations) ? aData.automations : [];
        setAutomations(list);
        onCountChange?.(list.filter((i) => i.enabled).length);
      }
      if (mRes.ok) {
        const mData = (await mRes.json()) as { globalMemory?: string };
        if (typeof mData.globalMemory === "string") {
          setMemoryDraft(mData.globalMemory);
        }
      }
    } catch {
      // Ignore transient network errors
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  React.useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreate = async (preset?: {
    name: string;
    prompt: string;
    intervalMinutes: number;
  }) => {
    const finalName = (preset ? preset.name : name).trim();
    const finalPrompt = (preset ? preset.prompt : prompt).trim();
    const finalInterval = preset ? preset.intervalMinutes : intervalMinutes;
    if (!finalPrompt) {
      toast.error("Please enter an instruction prompt for the routine.");
      return;
    }
    setCreating(true);
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: finalName || finalPrompt.slice(0, 42),
          prompt: finalPrompt,
          intervalMinutes: finalInterval,
          workspaceCwd: activeWorkspaceCwd || undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to create routine");
      const data = (await res.json()) as { automations?: ScheduledAutomationItem[] };
      const list = Array.isArray(data.automations) ? data.automations : [];
      setAutomations(list);
      onCountChange?.(list.filter((i) => i.enabled).length);
      if (!preset) {
        setName("");
        setPrompt("");
        setShowCreator(false);
      }
      toast.success(`Scheduled "${finalName || "Routine"}"`);
    } catch {
      toast.error("Failed to create automation");
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (id: string, enabled: boolean) => {
    setAutomations((prev) => prev.map((a) => (a.id === id ? { ...a, enabled } : a)));
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle", id, enabled }),
      });
      if (res.ok) {
        const data = (await res.json()) as { automations?: ScheduledAutomationItem[] };
        if (Array.isArray(data.automations)) {
          setAutomations(data.automations);
          onCountChange?.(data.automations.filter((i) => i.enabled).length);
        }
      }
    } catch {
      toast.error("Failed to update routine");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id }),
      });
      if (res.ok) {
        const data = (await res.json()) as { automations?: ScheduledAutomationItem[] };
        const list = Array.isArray(data.automations) ? data.automations : [];
        setAutomations(list);
        onCountChange?.(list.filter((i) => i.enabled).length);
        toast.success("Routine removed");
      }
    } catch {
      toast.error("Failed to delete routine");
    }
  };

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_now", id }),
      });
      if (res.ok) {
        const data = (await res.json()) as { automations?: ScheduledAutomationItem[] };
        if (Array.isArray(data.automations)) {
          setAutomations(data.automations);
        }
        toast.success("Routine finished");
      }
    } catch {
      toast.error("Routine execution failed");
    } finally {
      setRunningId(null);
    }
  };

  const handleSaveMemory = async () => {
    setSavingMemory(true);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_memory",
          scope: "global",
          content: memoryDraft,
        }),
      });
      if (res.ok) {
        toast.success("Learned habits & memory saved");
      } else {
        toast.error("Failed to save memory");
      }
    } catch {
      toast.error("Failed to save memory");
    } finally {
      setSavingMemory(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div className="space-y-0.5">
          <h1 className="text-lg font-semibold tracking-[-0.015em] text-foreground">
            Automations &amp; Learned Habits
          </h1>
          <p className="max-w-[65ch] text-xs text-muted-foreground">
            Scheduled background routines and saved preferences that keep Bitter AI proactive.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => void loadAll()}
            className="gap-1.5 text-xs"
          >
            <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            Refresh
          </Button>
          <Button
            type="button"
            onClick={() => setShowCreator((v) => !v)}
            className="gap-1.5 text-xs"
          >
            <Plus className="size-4" />
            New Routine
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-5 sm:px-6">
          {/* Creator Card */}
          {showCreator && (
            <Card className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-foreground">Create Scheduled Routine</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {INTERVAL_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setIntervalMinutes(opt.value)}
                      className={cn(
                        "min-h-9 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                        intervalMinutes === opt.value
                          ? "border-foreground bg-secondary font-medium text-foreground"
                          : "border-input bg-background text-muted-foreground hover:border-control-border-hover hover:text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Routine title"
                className="text-xs"
              />
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                placeholder="Instruction..."
                className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setShowCreator(false)}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreate()}
                  className="gap-1.5 text-xs"
                >
                  {creating && <Loader2 className="size-3.5 animate-spin" />}
                  Save Routine
                </Button>
              </div>
            </Card>
          )}

          {/* Routines Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="size-4 text-muted-foreground" />
                <CardSectionHeading>Scheduled Routines</CardSectionHeading>
                <span className="rounded-full border border-border bg-secondary px-2 py-0.5 font-mono text-xs text-foreground">
                  {automations.length}
                </span>
              </div>
            </div>

            {automations.length === 0 ? (
              <Card className="space-y-3 p-4">
                <p className="text-xs text-muted-foreground">
                  No routines scheduled yet. Pick a starter below or create a custom one.
                </p>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  {STARTER_ROUTINES.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      disabled={creating}
                      onClick={() => void handleCreate(preset)}
                      className="flex min-h-16 flex-col items-start justify-between gap-1.5 rounded-xl border border-input bg-background p-3.5 text-left transition-colors hover:border-control-border-hover hover:bg-secondary/60"
                    >
                      <span className="text-xs font-medium text-foreground">{preset.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {formatInterval(preset.intervalMinutes)}
                      </span>
                    </button>
                  ))}
                </div>
              </Card>
            ) : (
              <div className="space-y-3">
                {automations.map((item) => {
                  const isRunning = runningId === item.id || item.lastStatus === "running";
                  return (
                    <Card key={item.id} className="space-y-3 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {item.name}
                            </span>
                            <span className="rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-xs text-muted-foreground">
                              {formatInterval(item.intervalMinutes)}
                            </span>
                            {item.runCount > 0 && (
                              <span className="font-mono text-xs text-muted-foreground">
                                {item.runCount} run{item.runCount > 1 ? "s" : ""}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 max-w-[65ch] line-clamp-2 text-xs text-muted-foreground">
                            {item.prompt}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Switch
                            checked={item.enabled}
                            onCheckedChange={(v) => void handleToggle(item.id, v)}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isRunning}
                            onClick={() => void handleRunNow(item.id)}
                            className="gap-1.5 text-xs"
                          >
                            {isRunning ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Play className="size-3.5" />
                            )}
                            Run
                          </Button>
                          {onRunPromptInChat && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => onRunPromptInChat(item.prompt)}
                              className="text-xs text-muted-foreground hover:text-foreground"
                            >
                              Chat
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-lg"
                            onClick={() => void handleDelete(item.id)}
                            className="text-muted-foreground hover:text-destructive"
                            title="Delete routine"
                            aria-label={`Delete ${item.name}`}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </div>

                      {item.lastOutput && (
                        <div className="rounded-lg border border-border bg-background px-3.5 py-2.5">
                          <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                            <span className="font-mono uppercase">
                              Last output ({item.lastStatus || "ok"})
                            </span>
                            {item.lastRunAt && (
                              <span className="font-mono">
                                {new Date(item.lastRunAt).toLocaleString()}
                              </span>
                            )}
                          </div>
                          <p className="max-w-[65ch] whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                            {item.lastOutput.slice(0, 700)}
                            {item.lastOutput.length > 700 ? "..." : ""}
                          </p>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </section>

          {/* Auto-Learned Habits & Memory Editor */}
          <section className="space-y-3 border-t border-border pt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Brain className="size-4 text-muted-foreground" />
                <CardSectionHeading>Auto-Learned Habits &amp; Global Memory</CardSectionHeading>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={savingMemory}
                onClick={() => void handleSaveMemory()}
                className="gap-1.5 text-xs"
              >
                {savingMemory ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Save className="size-3.5" />
                )}
                Save Memory
              </Button>
            </div>
            <p className="max-w-[65ch] text-xs text-muted-foreground">
              Saved habits and preferences applied across workspaces.
            </p>
            <textarea
              value={memoryDraft}
              onChange={(e) => setMemoryDraft(e.target.value)}
              rows={6}
              placeholder="Preferences..."
              className="w-full rounded-xl border border-input bg-card px-4 py-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
            />
          </section>
        </div>
      </ScrollArea>
    </div>
  );
}
