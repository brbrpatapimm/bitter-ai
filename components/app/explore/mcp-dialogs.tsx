"use client";

import * as React from "react";
import { Globe, Loader2, Terminal as TerminalIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { McpFormDraft } from "./types";

interface McpServerDialogProps {
  open: boolean;
  editingMcpId: string | null;
  draft: McpFormDraft;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onDraftChange: (patch: Partial<McpFormDraft>) => void;
  onSubmit: (e: React.FormEvent) => void;
}

const TRANSPORT_OPTIONS = [
  { id: "stdio", label: "Command (stdio)", icon: TerminalIcon },
  { id: "http", label: "Remote URL (HTTP/SSE)", icon: Globe },
] as const;

function StdioFields({
  draft,
  onDraftChange,
}: {
  draft: McpFormDraft;
  onDraftChange: (patch: Partial<McpFormDraft>) => void;
}) {
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-cmd" className="text-xs">
          Command
        </Label>
        <Input
          id="mcp-cmd"
          value={draft.command}
          onChange={(e) => onDraftChange({ command: e.target.value })}
          placeholder="Command"
          className="font-mono text-xs"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-args" className="text-xs">
          Arguments
        </Label>
        <Input
          id="mcp-args"
          value={draft.args}
          onChange={(e) => onDraftChange({ args: e.target.value })}
          placeholder="Arguments"
          className="font-mono text-xs"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-env" className="text-xs">
          Environment variables
        </Label>
        <textarea
          id="mcp-env"
          rows={3}
          value={draft.envText}
          onChange={(e) => onDraftChange({ envText: e.target.value })}
          placeholder="KEY=value"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
        />
      </div>
    </>
  );
}

function HttpFields({
  draft,
  onDraftChange,
}: {
  draft: McpFormDraft;
  onDraftChange: (patch: Partial<McpFormDraft>) => void;
}) {
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-url" className="text-xs">
          Endpoint URL
        </Label>
        <Input
          id="mcp-url"
          value={draft.url}
          onChange={(e) => onDraftChange({ url: e.target.value })}
          placeholder="Server URL"
          className="font-mono text-xs"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-headers" className="text-xs">
          Headers
        </Label>
        <textarea
          id="mcp-headers"
          rows={3}
          value={draft.headersText}
          onChange={(e) => onDraftChange({ headersText: e.target.value })}
          placeholder="Header=Value"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
        />
      </div>
    </>
  );
}

export function McpServerDialog({
  open,
  editingMcpId,
  draft,
  saving,
  onOpenChange,
  onDraftChange,
  onSubmit,
}: McpServerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editingMcpId ? "Edit MCP Server" : "Add MCP Server"}</DialogTitle>
          <DialogDescription>
            Connect a local stdio MCP command or a remote Streamable HTTP / SSE MCP endpoint.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="mcp-name" className="text-xs">
              Server name
            </Label>
            <Input
              id="mcp-name"
              value={draft.name}
              onChange={(e) => onDraftChange({ name: e.target.value })}
              placeholder="Server name"
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Transport</Label>
            <div className="grid grid-cols-2 gap-2">
              {TRANSPORT_OPTIONS.map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onDraftChange({ transport: t.id })}
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors",
                      draft.transport === t.id
                        ? "border-foreground/40 bg-secondary font-medium text-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon className="size-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {draft.transport === "stdio" ? (
            <StdioFields draft={draft} onDraftChange={onDraftChange} />
          ) : (
            <HttpFields draft={draft} onDraftChange={onDraftChange} />
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!draft.name.trim() || saving}>
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              <span>{editingMcpId ? "Save changes" : "Add server"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ImportMcpJsonDialogProps {
  open: boolean;
  jsonDraft: string;
  importing: boolean;
  onOpenChange: (open: boolean) => void;
  onDraftChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function ImportMcpJsonDialog({
  open,
  jsonDraft,
  importing,
  onOpenChange,
  onDraftChange,
  onSubmit,
}: ImportMcpJsonDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Import mcpServers JSON</DialogTitle>
          <DialogDescription>
            Paste standard Claude Desktop, Cursor, or Antigravity `mcpServers` JSON configuration.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <textarea
            rows={12}
            value={jsonDraft}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder={'{"mcpServers": {}}'}
            className="w-full rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!jsonDraft.trim() || importing}>
              {importing && <Loader2 className="size-3.5 animate-spin" />}
              <span>Import servers</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
