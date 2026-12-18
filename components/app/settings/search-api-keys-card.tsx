"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { SearchKeyProvider, SearchKeyStatus } from "./settings-types";

const SEARCH_KEY_PROVIDERS: ReadonlyArray<{
  provider: SearchKeyProvider;
  label: string;
  desc: string;
  placeholder: string;
}> = [
  {
    provider: "tavily",
    label: "Tavily Search API",
    desc: "High-precision web & news results fused into Deep Research.",
    placeholder: "tvly-...",
  },
  {
    provider: "brave",
    label: "Brave Search API",
    desc: "Independent global & regional web/news index with direct URLs.",
    placeholder: "BSA...",
  },
  {
    provider: "serpapi",
    label: "Google Lens (SerpAPI)",
    desc: "Public reverse image search for articles, objects, and origins.",
    placeholder: "SerpAPI key...",
  },
  {
    provider: "tineye",
    label: "TinEye API",
    desc: "Exact & cropped image match (supports URLs and local uploads).",
    placeholder: "TinEye API key...",
  },
];

interface SearchApiKeysCardProps {
  searchKeys: SearchKeyStatus[];
  searchKeyDrafts: Record<string, string>;
  savingSearchKey: string | null;
  onDraftChange: (provider: SearchKeyProvider, value: string) => void;
  onSaveKey: (provider: SearchKeyProvider, apiKey: string) => void;
}

export function SearchApiKeysCard({
  searchKeys,
  searchKeyDrafts,
  savingSearchKey,
  onDraftChange,
  onSaveKey,
}: SearchApiKeysCardProps) {
  return (
    <Card className="divide-y divide-border/70 p-0">
      <div className="space-y-1 p-4">
        <CardTitle>Search &amp; Visual APIs</CardTitle>
        <CardDescription>
          Optional official API keys to boost Deep Research accuracy and enable Reverse Image Search. Keys stay stored locally in ~/.bitter-ai.
        </CardDescription>
      </div>
      {SEARCH_KEY_PROVIDERS.map((item) => {
        const status = searchKeys.find((k) => k.provider === item.provider);
        const draft = searchKeyDrafts[item.provider] ?? "";
        const isSaving = savingSearchKey === item.provider;
        return (
          <div key={item.provider} className="space-y-2 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-foreground">{item.label}</span>
                  {status?.configured ? (
                    <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-[10px] text-foreground/80">
                      {status.source === "env" ? "Env" : "Active"} · {status.masked}
                    </span>
                  ) : (
                    <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                      Optional
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">{item.desc}</p>
              </div>
              {status?.configured && status.source === "settings" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isSaving}
                  onClick={() => onSaveKey(item.provider, "")}
                  className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Clear
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={draft}
                onChange={(e) => onDraftChange(item.provider, e.target.value)}
                placeholder={status?.configured ? "Paste new key to replace..." : item.placeholder}
                className="h-8 flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving || !draft.trim()}
                onClick={() => onSaveKey(item.provider, draft)}
                className="h-8 px-3 text-xs"
              >
                {isSaving && <Loader2 className="mr-1 size-3 animate-spin" />}
                Save
              </Button>
            </div>
          </div>
        );
      })}
    </Card>
  );
}
