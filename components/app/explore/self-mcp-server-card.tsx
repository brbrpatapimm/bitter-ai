"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Activity, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { presets } from "@/lib/motion";
import type { SelfServerClient } from "./types";

interface LiveMcpEvent {
  id: string;
  toolName: string;
  status: "running" | "ok" | "error";
  startedAt: number;
  durationMs: number | null;
  summary: string;
  conversationId: string | null;
  error: string | null;
}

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
  const [showLive, setShowLive] = React.useState(false);
  const [events, setEvents] = React.useState<LiveMcpEvent[]>([]);
  const [connected, setConnected] = React.useState(false);

  React.useEffect(() => {
    if (!showLive) {
      setConnected(false);
      return;
    }
    const es = new EventSource("/api/mcp/events");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("snapshot", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { events?: LiveMcpEvent[] };
        if (Array.isArray(parsed.events)) setEvents(parsed.events);
      } catch {
        // Ignore malformed snapshot
      }
    });
    es.addEventListener("activity", (ev) => {
      try {
        const item = JSON.parse((ev as MessageEvent).data) as LiveMcpEvent;
        setEvents((prev) => {
          const rest = prev.filter((p) => p.id !== item.id);
          return [item, ...rest].slice(0, 40);
        });
      } catch {
        // Ignore malformed event
      }
    });
    return () => es.close();
  }, [showLive]);

  const runningCount = events.filter((e) => e.status === "running").length;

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
          <Button
            type="button"
            variant={showLive ? "secondary" : "outline"}
            size="sm"
            onClick={() => setShowLive((v) => !v)}
            className="h-7 gap-1.5 px-2.5 text-xs"
          >
            <Activity className="size-3" />
            {showLive ? "Hide Live" : "Live Activity"}
            {runningCount > 0 ? ` (${runningCount})` : ""}
          </Button>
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
        {showLive && (
          <motion.div
            {...presets.collapse}
            className="overflow-hidden border-t border-border bg-background/60 px-4 py-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-2">
              <span className="text-[11px] font-medium text-foreground">
                Real-time MCP calls
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <span className={`size-1.5 rounded-full ${connected ? "bg-positive" : "bg-muted-foreground/50"}`} />
                {connected ? "Connected" : "Connecting..."}
              </span>
            </div>
            {events.length === 0 ? (
              <p className="py-2 text-[11px] text-muted-foreground">
                Waiting for MCP calls on {selfServer.endpoint}...
              </p>
            ) : (
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {events.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          ev.status === "running"
                            ? "animate-pulse bg-amber-400"
                            : ev.status === "ok"
                              ? "bg-positive"
                              : "bg-destructive"
                        }`}
                      />
                      <span className="shrink-0 font-semibold text-foreground">{ev.toolName}</span>
                      <span className="truncate text-muted-foreground">{ev.summary}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[10px] text-muted-foreground">
                      {ev.durationMs !== null && <span>{ev.durationMs}ms</span>}
                      <span>{ev.status}</span>
                    </div>
                    {ev.error && (
                      <p className="w-full truncate text-[10px] text-destructive">{ev.error}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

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
              Exposed tools ({selfServer.toolCount}):{" "}
              {(selfServer.toolNames ?? []).join(", ") || "Run tools/list on endpoint"}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
