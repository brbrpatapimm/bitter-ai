"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActiveWorkspaceRef, EpisodicMemoryItem } from "./settings-types";
import { DEFAULT_DELETION_NOTICE } from "./episodic-memory-section";

export function useEpisodicMemoryControls(activeWorkspace?: ActiveWorkspaceRef | null) {
  const [scopeType, setScopeType] = React.useState<"global" | "workspace">(
    activeWorkspace?.id ? "workspace" : "global"
  );
  const [workspaceItems, setWorkspaceItems] = React.useState<EpisodicMemoryItem[]>([]);
  const [workspaceTotalCount, setWorkspaceTotalCount] = React.useState<number>(0);
  const [globalItems, setGlobalItems] = React.useState<EpisodicMemoryItem[]>([]);
  const [globalTotalCount, setGlobalTotalCount] = React.useState<number>(0);
  const [deletionNotice, setDeletionNotice] = React.useState<string>(DEFAULT_DELETION_NOTICE);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setScopeType(activeWorkspace?.id ? "workspace" : "global");
  }, [activeWorkspace?.id]);

  const hydrateFromMemoryResponse = React.useCallback((d: Record<string, unknown>) => {
    if (Array.isArray(d.episodicMemories)) {
      const wsList = d.episodicMemories as EpisodicMemoryItem[];
      setWorkspaceItems(wsList);
      setWorkspaceTotalCount(
        typeof d.episodicTotalCount === "number" ? d.episodicTotalCount : wsList.length
      );
    }
    if (Array.isArray(d.globalEpisodicMemories)) {
      const gList = d.globalEpisodicMemories as EpisodicMemoryItem[];
      setGlobalItems(gList);
      setGlobalTotalCount(
        typeof d.globalEpisodicTotalCount === "number" ? d.globalEpisodicTotalCount : gList.length
      );
    }
    if (typeof d.deletionNotice === "string" && d.deletionNotice.trim()) {
      setDeletionNotice(d.deletionNotice);
    }
  }, []);

  const applyScopedItems = React.useCallback(
    (targetScope: "global" | "workspace", items: EpisodicMemoryItem[], totalCount?: number) => {
      const nextTotal = typeof totalCount === "number" ? totalCount : items.length;
      if (targetScope === "workspace") {
        setWorkspaceItems(items);
        setWorkspaceTotalCount(nextTotal);
      } else {
        setGlobalItems(items);
        setGlobalTotalCount(nextTotal);
      }
    },
    []
  );

  const handleAdd = React.useCallback(
    async (input: {
      scopeType: "global" | "workspace";
      category: "preference" | "fact" | "episode";
      memoryKind: "preference" | "fact" | "hypothesis";
      title: string;
      content: string;
    }): Promise<boolean> => {
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_add",
            scopeType: input.scopeType,
            workspaceId: input.scopeType === "workspace" ? activeWorkspace?.id : undefined,
            category: input.category,
            memoryKind: input.memoryKind,
            title: input.title,
            content: input.content,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          toast.error(data?.error || "Failed to save memory");
          return false;
        }
        if (Array.isArray(data.items)) {
          applyScopedItems(input.scopeType, data.items, data.totalCount);
        }
        toast.success("Memory saved");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedItems]
  );

  const handleCorrect = React.useCallback(
    async (input: {
      scopeType: "global" | "workspace";
      id: number;
      newContent: string;
      newTitle?: string;
    }): Promise<boolean> => {
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_correct",
            scopeType: input.scopeType,
            workspaceId: input.scopeType === "workspace" ? activeWorkspace?.id : undefined,
            id: input.id,
            newContent: input.newContent,
            newTitle: input.newTitle,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          toast.error(data?.error || "Failed to update memory");
          return false;
        }
        if (Array.isArray(data.items)) {
          applyScopedItems(input.scopeType, data.items, data.totalCount);
        }
        toast.success("Memory corrected");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedItems]
  );

  const handleDelete = React.useCallback(
    async (input: { scopeType: "global" | "workspace"; id: number }): Promise<boolean> => {
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_delete",
            scopeType: input.scopeType,
            workspaceId: input.scopeType === "workspace" ? activeWorkspace?.id : undefined,
            id: input.id,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          toast.error(data?.error || "Failed to delete memory");
          return false;
        }
        if (Array.isArray(data.items)) {
          applyScopedItems(input.scopeType, data.items, data.totalCount);
        }
        if (typeof data.deletionNotice === "string") setDeletionNotice(data.deletionNotice);
        toast.success("Memory forgotten");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedItems]
  );

  const handleExport = React.useCallback(
    async (targetScope: "global" | "workspace"): Promise<void> => {
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_export",
            scopeType: targetScope,
            workspaceId: targetScope === "workspace" ? activeWorkspace?.id : undefined,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          toast.error(data?.error || "Failed to export memories");
          return;
        }
        const json = JSON.stringify(data, null, 2);
        if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") {
          const blob = new Blob([json], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `bitter-memories-${targetScope}.json`;
          a.click();
          URL.revokeObjectURL(url);
        }
        toast.success(`Exported ${Number(data.count ?? 0)} memories`);
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id]
  );

  const handleWipeWorkspace = React.useCallback(
    async (input: { confirmWorkspaceName: string; expectedCount: number }): Promise<boolean> => {
      if (!activeWorkspace?.id) return false;
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_wipe_workspace",
            workspaceId: activeWorkspace.id,
            confirmWorkspaceName: input.confirmWorkspaceName,
            expectedCount: input.expectedCount,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          if (typeof data?.actualCount === "number") {
            setWorkspaceTotalCount(data.actualCount);
          }
          toast.error(data?.error || "Failed to clear workspace memories");
          return false;
        }
        setWorkspaceItems([]);
        setWorkspaceTotalCount(0);
        if (typeof data.deletionNotice === "string") setDeletionNotice(data.deletionNotice);
        toast.success(`Cleared ${Number(data.deletedCount ?? 0)} workspace memories`);
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id]
  );

  const items = scopeType === "workspace" ? workspaceItems : globalItems;
  const totalCount = scopeType === "workspace" ? workspaceTotalCount : globalTotalCount;

  return {
    scopeType,
    setScopeType,
    items,
    totalCount,
    deletionNotice,
    saving,
    hydrateFromMemoryResponse,
    handleAdd,
    handleCorrect,
    handleDelete,
    handleExport,
    handleWipeWorkspace,
  };
}
