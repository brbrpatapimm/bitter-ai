"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { presets } from "@/lib/motion";
import type { SelfServerClient } from "./types";

interface SelfMcpServerCardProps {
  selfServer: SelfServerClient;
  showSelfConfig: boolean;
  onToggleShowSelfConfig: () => void;
}

export function SelfMcpServerCard({
  selfServer,
  showSelfConfig,
  onToggleShowSelfConfig,
}: SelfMcpServerCardProps) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/70">
            <Server className="size-4 stroke-[1.5] text-foreground" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-foreground">
                Bitter AI MCP Server
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-[10px] font-medium text-foreground">
                <span className="size-1.5 rounded-full bg-positive" />
                Active · {selfServer.toolCount} tools
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {selfServer.endpoint}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <CopyButton
            value={selfServer.endpoint}
            variant="outline"
            size="sm"
            copyLabel="Copy endpoint URL"
            copiedLabel="Copied URL"
            successTone="neutral"
            className="h-7 px-2.5 text-xs"
          >
            Copy URL
          </CopyButton>
          <CopyButton
            value={selfServer.configSnippet}
            variant="outline"
            size="sm"
            copyLabel="Copy mcpServers JSON"
            copiedLabel="Copied JSON"
            successTone="neutral"
            className="h-7 px-2.5 text-xs"
          >
            Copy Config
          </CopyButton>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onToggleShowSelfConfig}
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            {showSelfConfig ? "Hide" : "Connect guide"}
          </Button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {showSelfConfig && (
          <motion.div
            {...presets.collapse}
            className="overflow-hidden border-t border-border bg-background/60 px-4 py-3 text-xs"
          >
            <p className="text-text-secondary">
              Connect Claude Desktop, Cursor, Antigravity, or any MCP-compatible agent to Bitter AI using Streamable HTTP:
            </p>
            <pre className="mt-2 overflow-x-auto rounded-lg border border-border bg-card p-3 font-mono text-[11px] leading-relaxed text-foreground">
              {selfServer.configSnippet}
            </pre>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Exposed tools: `bitter_list_files`, `bitter_read_file`, `bitter_write_file`, `bitter_run_command`, `bitter_web_search`, `bitter_scrape_url`, `bitter_list_skills`, `bitter_read_skill`.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
