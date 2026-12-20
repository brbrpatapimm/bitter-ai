"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronDown,
  ChevronRight,
  Globe,
  Loader2,
  Pencil,
  Terminal as TerminalIcon,
  Trash2,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import { presets } from "@/lib/motion";
import type { McpServerClient, McpStatusClient } from "./types";
import { ToggleSwitch } from "./toggle-switch";

interface McpServerRowProps {
  server: McpServerClient;
  status?: McpStatusClient;
  isTesting: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleEnabled: (next: boolean) => void;
}

function ServerStatusBadge({
  status,
  enabled,
}: {
  status?: McpStatusClient;
  enabled: boolean;
}) {
  if (!status) {
    return (
      <span className="text-[11px] text-muted-foreground">
        {enabled ? "Ready · click Test" : "Disabled"}
      </span>
    );
  }
  if (status.ok) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[10px] text-foreground">
        <span className="size-1.5 rounded-full bg-positive" />
        {status.tools.length} tool{status.tools.length === 1 ? "" : "s"} · {status.latencyMs}ms
      </span>
    );
  }
  return (
    <span
      title={status.error}
      className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive"
    >
      Error
    </span>
  );
}

export function McpServerRow({
  server,
  status,
  isTesting,
  expanded,
  onToggleExpand,
  onTest,
  onEdit,
  onDelete,
  onToggleEnabled,
}: McpServerRowProps) {
  const targetText =
    server.transport === "http"
      ? server.url || ""
      : [server.command, ...(server.args || [])].filter(Boolean).join(" ");

  return (
    <div className="transition-colors hover:bg-secondary/20">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <BrandAvatar src={server.avatarUrl} name={server.name} size="md" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleExpand}
                className="inline-flex items-center gap-1 text-left"
              >
                {expanded ? (
                  <ChevronDown className="size-3.5 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 text-muted-foreground" />
                )}
                <span className="text-[13px] font-medium text-foreground">
                  {server.name}
                </span>
              </button>

              <Badge
                variant="outline"
                className="h-5 gap-1 px-1.5 font-mono text-[10px] uppercase"
              >
                {server.transport === "http" ? (
                  <Globe className="size-2.5" />
                ) : (
                  <TerminalIcon className="size-2.5" />
                )}
                {server.transport}
              </Badge>

              <ServerStatusBadge status={status} enabled={server.enabled} />
            </div>

            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {targetText}
            </p>

            {status && !status.ok && status.error && (
              <p className="text-[11px] text-destructive">{status.error}</p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isTesting}
            onClick={onTest}
            className="h-7 gap-1 px-2 text-xs"
          >
            {isTesting ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Wrench className="size-3" />
            )}
            <span>Test</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Edit ${server.name}`}
            onClick={onEdit}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Delete ${server.name}`}
            onClick={onDelete}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
          <ToggleSwitch
            checked={server.enabled}
            onChange={onToggleEnabled}
            label={`Toggle ${server.name}`}
          />
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            {...presets.collapse}
            className="overflow-hidden border-t border-border bg-background/50 px-4 py-3"
          >
            {status?.ok && status.tools.length > 0 ? (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-muted-foreground">
                  Available MCP Tools ({status.tools.length})
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {status.tools.map((tool) => (
                    <div
                      key={tool.name}
                      className="rounded-lg border border-border bg-card px-2.5 py-2"
                    >
                      <div className="truncate font-mono text-[11px] font-medium text-foreground">
                        {tool.name}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                        {tool.description}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Click <strong>Test</strong> to connect and list tools exposed by this MCP server.
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
