"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Loader2, Plug, Plus, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { springs } from "@/lib/motion";
import type {
  DiscoveredMcpClient,
  McpServerClient,
  McpStatusClient,
  PopularMcpPresetClient,
  SelfServerClient,
} from "./types";
import { SelfMcpServerCard } from "./self-mcp-server-card";
import { McpServerRow } from "./mcp-server-row";
import { McpPresetsSection } from "./mcp-presets-section";
import { DiscoveredMcpSection } from "./discovered-mcp-section";

interface McpTabViewProps {
  query: string;
  servers: McpServerClient[];
  filteredServers: McpServerClient[];
  statuses: Record<string, McpStatusClient>;
  mcpPresets: PopularMcpPresetClient[];
  unimportedDiscovered: DiscoveredMcpClient[];
  selfServer: SelfServerClient | null;
  showSelfConfig: boolean;
  loadingMcp: boolean;
  testingId: string | null;
  installingPresetId: string | null;
  expandedServerIds: Record<string, boolean>;
  onToggleShowSelfConfig: () => void;
  onOpenMarketplaceMcp: () => void;
  onOpenAddMcpDialog: (prefill?: McpServerClient) => void;
  onToggleExpandedServer: (id: string) => void;
  onTestMcp: (server: McpServerClient) => void;
  onDeleteMcp: (server: McpServerClient) => void;
  onToggleMcp: (server: McpServerClient, next: boolean) => void;
  onQuickAddPreset: (preset: PopularMcpPresetClient) => void;
  onImportDiscovered: (ids: string[]) => void;
}

export function McpTabView({
  query,
  servers,
  filteredServers,
  statuses,
  mcpPresets,
  unimportedDiscovered,
  selfServer,
  showSelfConfig,
  loadingMcp,
  testingId,
  installingPresetId,
  expandedServerIds,
  onToggleShowSelfConfig,
  onOpenMarketplaceMcp,
  onOpenAddMcpDialog,
  onToggleExpandedServer,
  onTestMcp,
  onDeleteMcp,
  onToggleMcp,
  onQuickAddPreset,
  onImportDiscovered,
}: McpTabViewProps) {
  return (
    <motion.div
      key="tab-mcp"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="mt-4 space-y-5"
    >
      {selfServer && (
        <SelfMcpServerCard
          selfServer={selfServer}
          showSelfConfig={showSelfConfig}
          onToggleShowSelfConfig={onToggleShowSelfConfig}
        />
      )}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            Connected MCP Servers ({servers.length})
          </h2>
          <span className="text-[11px] text-muted-foreground">
            Enabled servers expose their tools directly to Bitter AI
          </span>
        </div>

        {loadingMcp ? (
          <div className="flex items-center justify-center rounded-xl border border-border bg-card py-12 text-xs text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            Loading MCP servers...
          </div>
        ) : filteredServers.length === 0 ? (
          <div className="rounded-xl border border-border bg-card px-6 py-10 text-center">
            <Plug className="mx-auto size-6 stroke-[1.5] text-muted-foreground" />
            <p className="mt-3 text-sm font-medium text-foreground">
              {query ? "No matching MCP servers" : "No external MCP servers connected yet"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
              Browse the Marketplace, add a custom MCP server, paste `mcpServers` JSON, or import from other agents detected below.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="sm" onClick={onOpenMarketplaceMcp}>
                <Store className="size-3.5" />
                <span>Browse MCP Marketplace</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenAddMcpDialog()}
              >
                <Plus className="size-3.5" />
                <span>Add Custom MCP</span>
              </Button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {filteredServers.map((srv) => (
              <McpServerRow
                key={srv.id}
                server={srv}
                status={statuses[srv.id]}
                isTesting={testingId === srv.id}
                expanded={Boolean(expandedServerIds[srv.id])}
                onToggleExpand={() => onToggleExpandedServer(srv.id)}
                onTest={() => onTestMcp(srv)}
                onEdit={() => onOpenAddMcpDialog(srv)}
                onDelete={() => onDeleteMcp(srv)}
                onToggleEnabled={(next) => onToggleMcp(srv, next)}
              />
            ))}
          </div>
        )}
      </div>

      <McpPresetsSection
        presets={mcpPresets}
        servers={servers}
        installingPresetId={installingPresetId}
        onOpenCustomDialog={() => onOpenAddMcpDialog()}
        onQuickAddPreset={onQuickAddPreset}
      />

      <DiscoveredMcpSection
        unimportedDiscovered={unimportedDiscovered}
        onImportDiscovered={onImportDiscovered}
      />
    </motion.div>
  );
}
