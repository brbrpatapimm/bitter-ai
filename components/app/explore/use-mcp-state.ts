"use client";

import * as React from "react";
import { toast } from "sonner";
import type {
  DiscoveredMcpClient,
  MarketplaceMcpClient,
  McpApiResponse,
  McpFormDraft,
  McpServerClient,
  McpStatusClient,
  PopularMcpPresetClient,
  SelfServerClient,
} from "./types";
import { formatArgsString, formatKeyValueLines } from "./utils";
import {
  buildPresetUpsertPayload,
  buildUpsertMcpPayload,
  deleteMcpServerApi,
  fetchMcpState,
  patchMcpEnabled,
  postMcpAction,
} from "./mcp-api";

const EMPTY_MCP_DRAFT: McpFormDraft = {
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  envText: "",
  url: "",
  headersText: "",
  desc: "",
};

function buildDraftFromPrefill(
  prefill?: Partial<McpServerClient | MarketplaceMcpClient>
): McpFormDraft {
  if (!prefill) return EMPTY_MCP_DRAFT;
  return {
    name: prefill.name || "",
    transport: prefill.transport || "stdio",
    command: prefill.command || "",
    args: formatArgsString(prefill.args),
    envText: formatKeyValueLines(prefill.env),
    url: prefill.url || "",
    headersText: formatKeyValueLines(prefill.headers),
    desc: prefill.description || "",
  };
}

export function useMcpState(localCwd: string) {
  const [servers, setServers] = React.useState<McpServerClient[]>([]);
  const [statuses, setStatuses] = React.useState<Record<string, McpStatusClient>>({});
  const [discovered, setDiscovered] = React.useState<DiscoveredMcpClient[]>([]);
  const [mcpPresets, setMcpPresets] = React.useState<PopularMcpPresetClient[]>([]);
  const [installingPresetId, setInstallingPresetId] = React.useState<string | null>(null);
  const [selfServer, setSelfServer] = React.useState<SelfServerClient | null>(null);
  const [rawJsonExport, setRawJsonExport] = React.useState('{\n  "mcpServers": {}\n}');
  const [loadingMcp, setLoadingMcp] = React.useState(true);
  const [testingId, setTestingId] = React.useState<string | null>(null);
  const [testingAll, setTestingAll] = React.useState(false);
  const [expandedServerIds, setExpandedServerIds] = React.useState<Record<string, boolean>>({});
  const [showSelfConfig, setShowSelfConfig] = React.useState(false);

  const [mcpDialogOpen, setMcpDialogOpen] = React.useState(false);
  const [editingMcpId, setEditingMcpId] = React.useState<string | null>(null);
  const [mcpDraft, setMcpDraft] = React.useState<McpFormDraft>(EMPTY_MCP_DRAFT);
  const [savingMcp, setSavingMcp] = React.useState(false);

  const [jsonDialogOpen, setJsonDialogOpen] = React.useState(false);
  const [jsonDraft, setJsonDraft] = React.useState("");
  const [importingJson, setImportingJson] = React.useState(false);

  const applyMcpResponse = React.useCallback((data: McpApiResponse) => {
    if (Array.isArray(data.servers)) setServers(data.servers);
    if (data.statuses) setStatuses(data.statuses);
    if (Array.isArray(data.discovered)) setDiscovered(data.discovered);
    if (Array.isArray(data.presets)) setMcpPresets(data.presets);
    if (data.selfServer) setSelfServer(data.selfServer);
    if (typeof data.rawJsonExport === "string") setRawJsonExport(data.rawJsonExport);
  }, []);

  const loadMcp = React.useCallback(async () => {
    setLoadingMcp(true);
    try {
      const data = await fetchMcpState(localCwd);
      if (data) applyMcpResponse(data);
    } catch {
      toast.error("Failed to load MCP servers");
    } finally {
      setLoadingMcp(false);
    }
  }, [localCwd, applyMcpResponse]);

  const openAddMcpDialog = React.useCallback(
    (prefill?: Partial<McpServerClient | MarketplaceMcpClient>) => {
      const isEdit = Boolean(prefill && "source" in prefill && prefill.id);
      setEditingMcpId(isEdit ? prefill!.id! : null);
      setMcpDraft(buildDraftFromPrefill(prefill));
      setMcpDialogOpen(true);
    },
    []
  );

  const updateMcpDraft = React.useCallback((patch: Partial<McpFormDraft>) => {
    setMcpDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const toggleExpandedServer = React.useCallback((id: string) => {
    setExpandedServerIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleSaveMcpServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpDraft.name.trim() || savingMcp) return;
    setSavingMcp(true);
    try {
      const payload = buildUpsertMcpPayload(mcpDraft, editingMcpId);
      const { ok, data } = await postMcpAction(payload);
      if (!ok) {
        toast.error(data.error || "Failed to save MCP server");
        return;
      }
      applyMcpResponse(data);
      setMcpDialogOpen(false);
      toast.success(editingMcpId ? "MCP server updated" : "MCP server added");
    } finally {
      setSavingMcp(false);
    }
  };

  const handleToggleMcp = async (server: McpServerClient, nextEnabled: boolean) => {
    setServers((prev) =>
      prev.map((s) => (s.id === server.id ? { ...s, enabled: nextEnabled } : s))
    );
    const data = await patchMcpEnabled(server.id, nextEnabled);
    if (data) applyMcpResponse(data);
    else toast.error("Failed to update MCP server");
  };

  const handleDeleteMcp = async (server: McpServerClient) => {
    const data = await deleteMcpServerApi(server.id);
    if (!data) {
      toast.error("Failed to remove MCP server");
      return;
    }
    applyMcpResponse(data);
    toast.success(`Removed "${server.name}"`);
  };

  const handleTestMcp = async (server: McpServerClient) => {
    setTestingId(server.id);
    try {
      const { data } = await postMcpAction({ action: "test", id: server.id });
      if (data.statuses) setStatuses(data.statuses);
      if (data.result?.ok) {
        setExpandedServerIds((prev) => ({ ...prev, [server.id]: true }));
        const count = data.result.tools.length;
        toast.success(
          `Connected to ${server.name} · ${count} tool${count === 1 ? "" : "s"} (${data.result.latencyMs}ms)`
        );
      } else {
        toast.error(data.result?.error || data.error || "Connection failed");
      }
    } finally {
      setTestingId(null);
    }
  };

  const handleTestAllMcp = async () => {
    setTestingAll(true);
    try {
      const { data } = await postMcpAction({ action: "test_all" });
      if (data.statuses) setStatuses(data.statuses);
      toast.success("MCP server statuses refreshed");
    } finally {
      setTestingAll(false);
    }
  };

  const handleQuickAddPreset = async (preset: PopularMcpPresetClient) => {
    if (preset.requiresSetupNote) {
      openAddMcpDialog({
        name: preset.name,
        transport: preset.transport,
        command: preset.command,
        args: preset.args,
        env: preset.env,
        url: preset.url,
        headers: preset.headers,
        description: preset.description,
      });
      toast.info(`${preset.name}: ${preset.requiresSetupNote}`);
      return;
    }

    setInstallingPresetId(preset.id);
    try {
      const { ok, data } = await postMcpAction(buildPresetUpsertPayload(preset));
      if (!ok) {
        toast.error(data.error || `Failed to add ${preset.name}`);
        return;
      }
      applyMcpResponse(data);
      toast.success(`Added ${preset.name} — testing connection...`);

      const { data: testData } = await postMcpAction({ action: "test", id: preset.id });
      if (testData.statuses) setStatuses(testData.statuses);
      if (testData.result?.ok) {
        setExpandedServerIds((prev) => ({ ...prev, [preset.id]: true }));
        toast.success(
          `${preset.name} connected · ${testData.result.tools.length} tools (${testData.result.latencyMs}ms)`
        );
      }
    } finally {
      setInstallingPresetId(null);
    }
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jsonDraft.trim() || importingJson) return;
    setImportingJson(true);
    try {
      const { ok, data } = await postMcpAction({ action: "import_json", rawJson: jsonDraft });
      if (!ok) {
        toast.error(data.error || "Failed to import JSON");
        return;
      }
      applyMcpResponse(data);
      setJsonDialogOpen(false);
      toast.success(`Imported ${data.importedCount || 1} MCP server(s)`);
    } finally {
      setImportingJson(false);
    }
  };

  const handleImportDiscovered = async (ids: string[]) => {
    const { ok, data } = await postMcpAction({
      action: "import_discovered",
      ids,
      cwd: localCwd || undefined,
    });
    if (!ok) {
      toast.error(data.error || "Failed to import MCP server");
      return;
    }
    applyMcpResponse(data);
    toast.success(`Imported ${data.importedCount} MCP server(s) into Bitter AI`);
  };

  return {
    servers,
    statuses,
    discovered,
    mcpPresets,
    installingPresetId,
    selfServer,
    rawJsonExport,
    loadingMcp,
    testingId,
    testingAll,
    expandedServerIds,
    showSelfConfig,
    setShowSelfConfig,
    mcpDialogOpen,
    setMcpDialogOpen,
    editingMcpId,
    mcpDraft,
    updateMcpDraft,
    savingMcp,
    jsonDialogOpen,
    setJsonDialogOpen,
    jsonDraft,
    setJsonDraft,
    importingJson,
    loadMcp,
    openAddMcpDialog,
    toggleExpandedServer,
    handleSaveMcpServer,
    handleToggleMcp,
    handleDeleteMcp,
    handleTestMcp,
    handleTestAllMcp,
    handleQuickAddPreset,
    handleImportJson,
    handleImportDiscovered,
  };
}
