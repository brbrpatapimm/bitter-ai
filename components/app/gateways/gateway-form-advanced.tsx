"use client";

import * as React from "react";
import { ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface GatewayFormModelsAndAdvancedProps {
  fetchedModels: string[];
  selectedModels: string[];
  setSelectedModels: React.Dispatch<React.SetStateAction<string[]>>;
  showModelSearch: boolean;
  setShowModelSearch: React.Dispatch<React.SetStateAction<boolean>>;
  modelSearchQuery: string;
  setModelSearchQuery: (q: string) => void;
  showAdvanced: boolean;
  setShowAdvanced: React.Dispatch<React.SetStateAction<boolean>>;
  isCustomMode: boolean;
  isPaidForm: boolean;
  urlDraft: string;
  setUrlDraft: (v: string) => void;
  protocolDraft: "openai" | "anthropic";
  setProtocolDraft: (p: "openai" | "anthropic") => void;
  concurrencyDraft: number;
  setConcurrencyDraft: (n: number) => void;
  autoModeDraft: boolean;
  setAutoModeDraft: React.Dispatch<React.SetStateAction<boolean>>;
  headersDraft: string;
  setHeadersDraft: (v: string) => void;
}

export function GatewayFormModelsAndAdvanced(props: GatewayFormModelsAndAdvancedProps) {
  const {
    fetchedModels, selectedModels, setSelectedModels, showModelSearch, setShowModelSearch,
    modelSearchQuery, setModelSearchQuery, showAdvanced, setShowAdvanced,
    isCustomMode, isPaidForm, urlDraft, setUrlDraft, protocolDraft, setProtocolDraft,
    concurrencyDraft, setConcurrencyDraft, autoModeDraft, setAutoModeDraft, headersDraft, setHeadersDraft,
  } = props;

  const filteredModels = React.useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    return q ? fetchedModels.filter((id) => id.toLowerCase().includes(q)) : fetchedModels;
  }, [fetchedModels, modelSearchQuery]);

  const toggleModelSelection = (modelId: string) => {
    setSelectedModels((prev) =>
      prev.includes(modelId) ? prev.filter((id) => id !== modelId) : [...prev, modelId]
    );
  };

  return (
    <>
      {fetchedModels.length > 0 && (
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              Models ({selectedModels.length}/{fetchedModels.length})
            </span>
            <div className="flex items-center gap-1.5">
              {fetchedModels.length > 6 && (
                <Button
                  type="button"
                  size="sm"
                  variant={showModelSearch ? "secondary" : "ghost"}
                  onClick={() => {
                    setShowModelSearch((v) => !v);
                    if (showModelSearch) setModelSearchQuery("");
                  }}
                  className="gap-1.5 text-xs"
                >
                  <Search className="size-3.5" />
                  <span>Search</span>
                </Button>
              )}
              <button
                type="button"
                onClick={() => setSelectedModels(fetchedModels)}
                className="min-h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setSelectedModels([])}
                className="min-h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                None
              </button>
            </div>
          </div>

          {showModelSearch && fetchedModels.length > 6 && (
            <Input
              value={modelSearchQuery}
              onChange={(e) => setModelSearchQuery(e.target.value)}
              placeholder="Search models"
              className="font-mono text-xs"
            />
          )}

          <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
            {filteredModels.map((modelId) => (
              <label
                key={modelId}
                className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-xs hover:bg-secondary/60"
              >
                <input
                  type="checkbox"
                  checked={selectedModels.includes(modelId)}
                  onChange={() => toggleModelSelection(modelId)}
                  className="size-4 accent-foreground"
                />
                <span className="truncate font-mono text-foreground">{modelId}</span>
              </label>
            ))}
            {filteredModels.length === 0 && (
              <div className="py-2 text-center text-xs text-muted-foreground">No match</div>
            )}
          </div>
        </div>
      )}

      <div className="border-t border-border pt-2">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>Advanced</span>
          <ChevronDown
            className={cn(
              "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
              showAdvanced && "rotate-180"
            )}
          />
        </button>

        {showAdvanced && (
          <div className="mt-2 space-y-3 rounded-lg border border-border bg-card p-3">
            {!isCustomMode && (
              <div className="space-y-1.5">
                <Label htmlFor="gw-adv-url" className="text-xs font-medium text-foreground">
                  Base URL
                </Label>
                <Input
                  id="gw-adv-url"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  placeholder="Endpoint URL"
                  className="font-mono text-xs"
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">API format</Label>
                <div className="grid grid-cols-2 rounded-lg border border-input bg-background p-1">
                  {(["openai", "anthropic"] as const).map((proto) => (
                    <button
                      key={proto}
                      type="button"
                      onClick={() => setProtocolDraft(proto)}
                      className={cn(
                        "min-h-9 rounded-md px-2 text-xs font-medium transition-colors duration-150",
                        protocolDraft === proto
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {proto === "openai" ? "OpenAI" : "Anthropic"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gw-adv-cap" className="text-xs font-medium text-foreground">
                  Concurrency
                </Label>
                <Input
                  id="gw-adv-cap"
                  type="number"
                  min={1}
                  max={16}
                  value={concurrencyDraft}
                  onChange={(e) => setConcurrencyDraft(Math.max(1, Math.min(16, Number(e.target.value) || 2)))}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex min-h-12 items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
              <span className="text-xs font-medium text-foreground">Auto mode</span>
              <button
                type="button"
                role="switch"
                aria-label="Auto mode"
                aria-checked={isPaidForm ? false : autoModeDraft}
                disabled={isPaidForm}
                onClick={() => setAutoModeDraft((v) => !v)}
                className="inline-flex min-h-11 min-w-11 items-center justify-end rounded-lg disabled:opacity-45"
              >
                <span
                  className={cn(
                    "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150",
                    (isPaidForm ? false : autoModeDraft)
                      ? "border-foreground bg-foreground"
                      : "border-input bg-secondary hover:border-control-border-hover"
                  )}
                >
                  <span
                    className={cn(
                      "inline-block size-4.5 rounded-full transition-transform duration-150",
                      (isPaidForm ? false : autoModeDraft)
                        ? "translate-x-5.5 bg-background"
                        : "translate-x-0.5 bg-muted-foreground"
                    )}
                  />
                </span>
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="gw-adv-headers" className="text-xs font-medium text-foreground">
                  Headers
                </Label>
                <span className="text-xs text-muted-foreground">Optional</span>
              </div>
              <textarea
                id="gw-adv-headers"
                rows={2}
                value={headersDraft}
                onChange={(e) => setHeadersDraft(e.target.value)}
                placeholder="Header: Value"
                className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
