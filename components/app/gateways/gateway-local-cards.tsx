"use client";

import * as React from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { TablerAlertCircleFilledIcon, TablerCircleCheckFilledIcon } from "@/components/ui/tabler-icons";
import type { useGatewaysState } from "./use-gateways-state";

type GatewaysState = ReturnType<typeof useGatewaysState>;

export function Router9DetectCard({ state }: { state: GatewaysState }) {
  const { router9Status, savingForm, handleSaveForm, run9RouterDetect } = state;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-2">
        {router9Status.checking ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : router9Status.reachable ? (
          <TablerCircleCheckFilledIcon className="text-positive" />
        ) : (
          <TablerAlertCircleFilledIcon className="text-muted-foreground" />
        )}
        <span className="text-xs font-medium text-foreground">
          {router9Status.checking ? "Checking local" : router9Status.reachable ? "Detected" : "Not running"}
        </span>
      </div>
      <div className="flex items-center gap-2">
        {router9Status.reachable ? (
          <Button type="button" disabled={savingForm} onClick={() => void handleSaveForm()} className="text-xs">
            {savingForm && <Loader2 className="size-3.5 animate-spin" />}
            <span>Connect</span>
          </Button>
        ) : (
          <>
            <a
              href="https://github.com/decolua/9router"
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground hover:border-control-border-hover hover:bg-secondary"
            >
              <span>9Router</span>
              <ExternalLink className="size-3.5" />
            </a>
            <Button
              type="button"
              variant="outline"
              disabled={router9Status.checking}
              onClick={() => void run9RouterDetect()}
              className="text-xs"
            >
              Retry
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function OllamaBackendSelector({ state }: { state: GatewaysState }) {
  const {
    providerById, localBackendChoice, setLocalBackendChoice, setUrlDraft, setNameDraft,
    setFetchedModels, setSelectedModels, setFetchResult, fetchingModels, handleFetchModels,
  } = state;
  return (
    <div className="space-y-2">
      <Label className="text-xs font-medium text-foreground">Local runtime</Label>
      <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-input bg-card p-1">
        {(
          [
            { id: "ollama", label: "Ollama", url: "http://localhost:11434/v1" },
            { id: "lmstudio", label: "LM Studio", url: "http://localhost:1234/v1" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              const saved = providerById.get(item.id);
              setLocalBackendChoice(item.id);
              setUrlDraft(saved?.baseUrl || item.url);
              setNameDraft(item.label);
              const modelsList = saved?.availableModels ?? [];
              setFetchedModels(modelsList);
              setSelectedModels(saved?.selectedModels?.length ? saved.selectedModels : modelsList);
              setFetchResult(null);
            }}
            className={cn(
              "min-h-10 rounded-md px-3 text-xs font-medium transition-colors duration-150 ease-out motion-reduce:transition-none",
              localBackendChoice === item.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={fetchingModels}
        onClick={() => void handleFetchModels()}
        className="w-full text-xs"
      >
        {fetchingModels && <Loader2 className="size-3.5 animate-spin" />}
        <span>Connect</span>
      </Button>
    </div>
  );
}
