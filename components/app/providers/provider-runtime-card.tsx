"use client";

import * as React from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { getRuntimeSubtitle } from "./provider-helpers";
import type { ProviderHubItem, RuntimeNote } from "./types";

interface ProviderRuntimeCardProps {
  provider: ProviderHubItem;
  runtimeNote: RuntimeNote | null;
  busyAction: string | null;
  onInstallCli: (id: string, providerName?: string) => void;
  onCheckUpdates: (id: string) => void;
}

export function ProviderRuntimeCard({
  provider,
  runtimeNote,
  busyAction,
  onInstallCli,
  onCheckUpdates,
}: ProviderRuntimeCardProps) {
  const runtimeSubtitle = getRuntimeSubtitle(provider, runtimeNote);
  const isGeminiMissingAgy = provider.id === "gemini" && !provider.agyInstalled;
  const showInstallButton =
    provider.canInstallCli &&
    (!provider.availableLocally ||
      isGeminiMissingAgy ||
      Boolean(runtimeNote?.updateAvailable));

  const installLabel = isGeminiMissingAgy
    ? "Install Antigravity CLI"
    : runtimeNote?.updateAvailable
      ? "Update"
      : "Install";

  return (
    <section className="space-y-2.5">
      <CardSectionHeading>Runtime</CardSectionHeading>
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Version</CardTitle>
            <CardDescription>{runtimeSubtitle}</CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showInstallButton && (
              <Button
                type="button"
                variant={isGeminiMissingAgy ? "default" : "secondary"}
                disabled={busyAction === "install"}
                onClick={() =>
                  onInstallCli(
                    provider.id,
                    provider.id === "gemini" ? "Antigravity" : provider.name
                  )
                }
                className="text-xs"
              >
                {busyAction === "install" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Download className="size-4" />
                )}
                <span>{installLabel}</span>
              </Button>
            )}

            {provider.authKinds.includes("cli") && (
              <Button
                type="button"
                variant="secondary"
                disabled={busyAction === "updates"}
                onClick={() => onCheckUpdates(provider.id)}
                className="text-xs"
              >
                {busyAction === "updates" && <Loader2 className="size-4 animate-spin" />}
                <span>Check for updates</span>
              </Button>
            )}
          </div>
        </CardRow>
      </Card>
    </section>
  );
}
