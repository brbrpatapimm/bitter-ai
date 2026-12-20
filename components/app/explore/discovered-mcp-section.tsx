"use client";

import * as React from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import type { DiscoveredMcpClient } from "./types";
import { isWorkspaceMcp } from "./utils";

interface DiscoveredMcpSectionProps {
  unimportedDiscovered: DiscoveredMcpClient[];
  onImportDiscovered: (ids: string[]) => void;
}

export function DiscoveredMcpSection({
  unimportedDiscovered,
  onImportDiscovered,
}: DiscoveredMcpSectionProps) {
  if (unimportedDiscovered.length === 0) return null;

  const trustedLocalDiscovered = unimportedDiscovered.filter(
    (d) => !isWorkspaceMcp(d.sourceAgent)
  );

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">
          Detected from Other Agents on this PC ({unimportedDiscovered.length})
        </h2>
        {trustedLocalDiscovered.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => onImportDiscovered(trustedLocalDiscovered.map((d) => d.id))}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <Download className="size-3" />
            <span>Import local ({trustedLocalDiscovered.length})</span>
          </Button>
        )}
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        {unimportedDiscovered.map((d) => {
          const fromWorkspace = isWorkspaceMcp(d.sourceAgent);
          return (
            <div
              key={`${d.sourceAgent}-${d.id}`}
              className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-control-border-hover hover:bg-secondary/20"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <BrandAvatar src={d.avatarUrl} name={d.name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {d.name}
                    </span>
                    <Badge variant="outline" className="h-4 px-1.5 text-[9.5px]">
                      {d.sourceAgent}
                    </Badge>
                    {fromWorkspace && (
                      <Badge
                        variant="outline"
                        className="h-4 border-amber-500/40 px-1.5 text-[9.5px] text-amber-500"
                      >
                        Review command
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 break-all font-mono text-[10.5px] text-muted-foreground">
                    {d.transport === "http"
                      ? d.url
                      : [d.command, ...(d.args || [])].filter(Boolean).join(" ")}
                  </p>
                </div>
              </div>

              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onImportDiscovered([d.id])}
                className="h-7 shrink-0 gap-1 px-2.5 text-xs"
              >
                <Download className="size-3" />
                <span>Import</span>
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
