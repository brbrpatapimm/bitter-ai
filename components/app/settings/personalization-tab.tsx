"use client";

import * as React from "react";
import { motion } from "motion/react";
import {
  Activity,
  AlignLeft,
  Check,
  FileText,
  Globe,
  Loader2,
  MessageSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { springs } from "@/lib/motion";
import {
  PERSONALIZATION_PRESETS,
  PERSONALIZATION_TRAITS,
  applyPersonalizationPreset,
  detectMatchingPresetId,
} from "@/lib/personalization";
import type {
  LiveUpdateVerbosity,
  PersonalizationConfig,
  PersonalizationTraitId,
  ResponseLanguage,
  ResponseLength,
} from "@/lib/types";

interface PersonalizationTabProps {
  personalization: PersonalizationConfig;
  savingPersonalization: boolean;
  onCommitPersonalization: (next: PersonalizationConfig, opts?: { silent?: boolean }) => void;
  onToggleTrait: (traitId: PersonalizationTraitId) => void;
  onChangeCustomInstructions: (value: string) => void;
  onSaveCustomInstructions: () => void;
}

const RESPONSE_LENGTH_OPTIONS: ReadonlyArray<{ id: ResponseLength; label: string }> = [
  { id: "short", label: "Short" },
  { id: "balanced", label: "Balanced" },
  { id: "detailed", label: "Detailed" },
];

const LIVE_UPDATE_OPTIONS: ReadonlyArray<{ id: LiveUpdateVerbosity; label: string }> = [
  { id: "off", label: "Off" },
  { id: "brief", label: "Brief" },
  { id: "detailed", label: "Detailed" },
];

export function PersonalizationTab({
  personalization,
  savingPersonalization,
  onCommitPersonalization,
  onToggleTrait,
  onChangeCustomInstructions,
  onSaveCustomInstructions,
}: PersonalizationTabProps) {
  return (
    <motion.div
      key="personalization"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-6"
    >
      {/* Communication Swatch Cards */}
      <div className="space-y-3">
        <CardSectionHeading>Communication</CardSectionHeading>

        <Card>
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="space-y-0.5">
                  <CardTitle>Communication style</CardTitle>
                  <CardDescription>
                    Select two or more traits to combine Bitter AI&apos;s voice and formatting.
                  </CardDescription>
                </div>
              </div>

              <div className="inline-flex rounded-lg border border-input bg-background p-1">
                {PERSONALIZATION_PRESETS.map((preset) => {
                  const isActivePreset = detectMatchingPresetId(personalization) === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onCommitPersonalization(
                          applyPersonalizationPreset(personalization, preset.id),
                          { silent: true }
                        )
                      }
                      className={cn(
                        "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors duration-150",
                        isActivePreset
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3-Column Style Swatch Grid */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {PERSONALIZATION_TRAITS.map((trait) => {
                const isSelected = personalization.traits.includes(trait.id);
                return (
                  <button
                    key={trait.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onToggleTrait(trait.id)}
                    className={cn(
                      "flex flex-col justify-between gap-2 rounded-xl border p-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "border-foreground bg-secondary/50 ring-1 ring-foreground/25"
                        : "border-border bg-background hover:border-control-border-hover hover:bg-secondary/35"
                    )}
                  >
                    <div className="flex h-7 w-full flex-col justify-center gap-1 rounded-md border border-border bg-card px-2">
                      {trait.wireWidths.map((w, idx) => (
                        <span
                          key={`${trait.id}-wire-${idx}`}
                          style={{ width: `${w}%` }}
                          className={cn(
                            "block h-[3px] rounded-full",
                            idx === 0 ? "bg-foreground/35" : "bg-foreground/15"
                          )}
                        />
                      ))}
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {trait.label}
                        </span>
                        {isSelected && (
                          <Check className="size-3.5 shrink-0 text-foreground" />
                        )}
                      </div>
                      <p className="text-[11.5px] leading-snug text-muted-foreground">
                        {trait.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </Card>
      </div>

      {/* Output & Delivery */}
      <div className="space-y-3">
        <CardSectionHeading>Output &amp; Delivery</CardSectionHeading>

        <Card className="divide-y divide-border">
          <CardRow className="flex-wrap">
            <div className="flex items-start gap-3">
              <AlignLeft className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="space-y-0.5">
                <CardTitle>Response length</CardTitle>
                <CardDescription>
                  Control how concise or thorough explanations are outside code blocks.
                </CardDescription>
              </div>
            </div>
            <div className="inline-flex rounded-lg border border-input bg-background p-1">
              {RESPONSE_LENGTH_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onCommitPersonalization(
                      { ...personalization, responseLength: opt.id },
                      { silent: true }
                    )
                  }
                  className={cn(
                    "min-h-8 rounded-md px-3 text-xs font-medium transition-colors duration-150",
                    personalization.responseLength === opt.id
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </CardRow>

          <CardRow className="flex-wrap">
            <div className="flex items-start gap-3">
              <Globe className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="space-y-0.5">
                <CardTitle>Language</CardTitle>
                <CardDescription>
                  Default reply language when you do not request a specific one.
                </CardDescription>
              </div>
            </div>
            <Select
              value={personalization.language}
              onValueChange={(val) =>
                onCommitPersonalization(
                  { ...personalization, language: val as ResponseLanguage },
                  { silent: true }
                )
              }
            >
              <SelectTrigger className="w-[168px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="auto">Match prompt</SelectItem>
                <SelectItem value="indotech">Indo-Tech</SelectItem>
                <SelectItem value="id">Indonesian</SelectItem>
                <SelectItem value="en">English</SelectItem>
              </SelectContent>
            </Select>
          </CardRow>

          <CardRow className="flex-wrap">
            <div className="flex items-start gap-3">
              <Activity className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="space-y-0.5">
                <CardTitle>Live updates</CardTitle>
                <CardDescription>
                  Short progress notes shown above agent steps during multi-step work.
                </CardDescription>
              </div>
            </div>
            <div className="inline-flex rounded-lg border border-input bg-background p-1">
              {LIVE_UPDATE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onCommitPersonalization(
                      { ...personalization, liveUpdate: opt.id },
                      { silent: true }
                    )
                  }
                  className={cn(
                    "min-h-8 rounded-md px-3 text-xs font-medium transition-colors duration-150",
                    personalization.liveUpdate === opt.id
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </CardRow>

          <div className="space-y-3 p-4">
            <div className="flex items-start gap-3">
              <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="space-y-0.5">
                <CardTitle>Custom style instruction</CardTitle>
                <CardDescription>
                  Optional guidance always combined with your selected traits.
                </CardDescription>
              </div>
            </div>
            <textarea
              rows={3}
              value={personalization.customInstructions}
              onChange={(e) => onChangeCustomInstructions(e.target.value)}
              placeholder="Add custom communication rules (optional)..."
              className="w-full rounded-lg border border-input bg-background px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground transition-colors hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
            />
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={savingPersonalization}
                onClick={onSaveCustomInstructions}
                className="text-xs"
              >
                {savingPersonalization && <Loader2 className="size-3.5 animate-spin" />}
                <span>Save</span>
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </motion.div>
  );
}
