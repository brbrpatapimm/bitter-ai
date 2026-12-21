"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActiveWorkspaceRef, EpisodicMemoryItem } from "./settings-types";
import { DEFAULT_DELETION_NOTICE } from "./episodic-memory-section";

interface ScopedPageState {
  items: EpisodicMemoryItem[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number | null;
  nextCursor: string | null;
  loadingMore: boolean;
  loadError: string | null;
}

const EMPTY_SCOPE_STATE: ScopedPageState = {
  items: [],
  totalCount: 0,
  hasMore: false,
  nextOffset: null,
  nextCursor: null,
  loadingMore: false,
  loadError: null,
};

export function mergeUniqueEpisodicItems(
  existing: EpisodicMemoryItem[],
  incoming: EpisodicMemoryItem[]
): EpisodicMemoryItem[] {
  const byId = new Map<number, EpisodicMemoryItem>();
  const order: number[] = [];
  for (const item of existing) {
    if (!byId.has(item.id)) order.push(item.id);
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (!byId.has(item.id)) order.push(item.id);
    byId.set(item.id, item);
  }
  return order.map((id) => byId.get(id)!);
}

export function useEpisodicMemoryControls(activeWorkspace?: ActiveWorkspaceRef | null) {
  const [scopeType, setScopeType] = React.useState<"global" | "workspace">(
    activeWorkspace?.id ? "workspace" : "global"
  );
  const [workspaceState, setWorkspaceState] = React.useState<ScopedPageState>(EMPTY_SCOPE_STATE);
  const [globalState, setGlobalState] = React.useState<ScopedPageState>(EMPTY_SCOPE_STATE);
  const [deletionNotice, setDeletionNotice] = React.useState<string>(DEFAULT_DELETION_NOTICE);
  const [saving, setSaving] = React.useState(false);

  const activeWorkspaceIdRef = React.useRef<string | undefined>(activeWorkspace?.id);
  const workspaceEpochRef = React.useRef<number>(0);
  const workspaceAbortRef = React.useRef<AbortController | null>(null);
  const globalEpochRef = React.useRef<number>(0);
  const globalAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    activeWorkspaceIdRef.current = activeWorkspace?.id;
    workspaceEpochRef.current += 1;
    workspaceAbortRef.current?.abort();
    workspaceAbortRef.current = null;
    setWorkspaceState(EMPTY_SCOPE_STATE);
    setScopeType(activeWorkspace?.id ? "workspace" : "global");
  }, [activeWorkspace?.id]);

  React.useEffect(() => {
    return () => {
      workspaceAbortRef.current?.abort();
      globalAbortRef.current?.abort();
    };
  }, []);

  const hydrateFromMemoryResponse = React.useCallback((d: Record<string, unknown>) => {
    if (Array.isArray(d.episodicMemories)) {
      const wsList = mergeUniqueEpisodicItems([], d.episodicMemories as EpisodicMemoryItem[]);
      const total = typeof d.episodicTotalCount === "number" ? d.episodicTotalCount : wsList.length;
      const hasMore =
        typeof d.episodicHasMore === "boolean" ? d.episodicHasMore : wsList.length < total;
      const nextOffset =
        typeof d.episodicNextOffset === "number"
          ? d.episodicNextOffset
          : hasMore
            ? wsList.length
            : null;
      const nextCursor = typeof d.episodicNextCursor === "string" ? d.episodicNextCursor : null;
      setWorkspaceState({
        items: wsList,
        totalCount: total,
        hasMore,
        nextOffset,
        nextCursor,
        loadingMore: false,
        loadError: null,
      });
    }
    if (Array.isArray(d.globalEpisodicMemories)) {
      const gList = mergeUniqueEpisodicItems([], d.globalEpisodicMemories as EpisodicMemoryItem[]);
      const total =
        typeof d.globalEpisodicTotalCount === "number" ? d.globalEpisodicTotalCount : gList.length;
      const hasMore =
        typeof d.globalEpisodicHasMore === "boolean" ? d.globalEpisodicHasMore : gList.length < total;
      const nextOffset =
        typeof d.globalEpisodicNextOffset === "number"
          ? d.globalEpisodicNextOffset
          : hasMore
            ? gList.length
            : null;
      const nextCursor =
        typeof d.globalEpisodicNextCursor === "string" ? d.globalEpisodicNextCursor : null;
      setGlobalState({
        items: gList,
        totalCount: total,
        hasMore,
        nextOffset,
        nextCursor,
        loadingMore: false,
        loadError: null,
      });
    }
    if (typeof d.deletionNotice === "string" && d.deletionNotice.trim()) {
      setDeletionNotice(d.deletionNotice);
    }
  }, []);

  const applyScopedPage = React.useCallback(
    (
      targetScope: "global" | "workspace",
      data: {
        items: EpisodicMemoryItem[];
        totalCount?: number;
        hasMore?: boolean;
        nextOffset?: number | null;
        nextCursor?: string | null;
      },
      mode: "replace" | "append" = "replace"
    ) => {
      const setter = targetScope === "workspace" ? setWorkspaceState : setGlobalState;
      setter((prev) => {
        const merged =
          mode === "append"
            ? mergeUniqueEpisodicItems(prev.items, data.items)
            : mergeUniqueEpisodicItems([], data.items);
        const totalCount = typeof data.totalCount === "number" ? data.totalCount : merged.length;
        const hasMore =
          typeof data.hasMore === "boolean" ? data.hasMore : merged.length < totalCount;
        const nextOffset =
          typeof data.nextOffset === "number"
            ? data.nextOffset
            : hasMore
              ? merged.length
              : null;
        const nextCursor = typeof data.nextCursor === "string" ? data.nextCursor : null;
        return {
          items: merged,
          totalCount,
          hasMore,
          nextOffset,
          nextCursor,
          loadingMore: false,
          loadError: null,
        };
      });
    },
    []
  );

  const handleLoadMore = React.useCallback(
    async (targetScope: "global" | "workspace"): Promise<void> => {
      const current = targetScope === "workspace" ? workspaceState : globalState;
      if (current.loadingMore || !current.hasMore) return;
      const wsId = targetScope === "workspace" ? activeWorkspace?.id : undefined;
      if (targetScope === "workspace" && !wsId) return;

      const epochRef = targetScope === "workspace" ? workspaceEpochRef : globalEpochRef;
      const abortRef = targetScope === "workspace" ? workspaceAbortRef : globalAbortRef;
      const setter = targetScope === "workspace" ? setWorkspaceState : setGlobalState;

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const requestEpoch = epochRef.current;

      setter((prev) => ({ ...prev, loadingMore: true, loadError: null }));
      try {
        const offset = current.nextOffset ?? current.items.length;
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            action: "episodic_list",
            scopeType: targetScope,
            workspaceId: wsId,
            offset,
            limit: 100,
            ...(current.nextCursor ? { cursor: current.nextCursor } : {}),
          }),
        });
        const data = await res.json().catch(() => null);
        // Ignore stale responses after workspace switch or superseded page request
        if (
          requestEpoch !== epochRef.current ||
          (targetScope === "workspace" && wsId !== activeWorkspaceIdRef.current)
        ) {
          return;
        }
        if (!res.ok || !data?.ok || !Array.isArray(data.items)) {
          const msg = data?.error || "Failed to load more memories";
          setter((prev) => ({ ...prev, loadingMore: false, loadError: msg }));
          return;
        }
        applyScopedPage(
          targetScope,
          {
            items: data.items as EpisodicMemoryItem[],
            totalCount: data.totalCount,
            hasMore: data.hasMore,
            nextOffset: data.nextOffset,
            nextCursor: data.nextCursor,
          },
          "append"
        );
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (
          requestEpoch !== epochRef.current ||
          (targetScope === "workspace" && wsId !== activeWorkspaceIdRef.current)
        ) {
          return;
        }
        setter((prev) => ({
          ...prev,
          loadingMore: false,
          loadError: "Network error while loading more memories.",
        }));
      }
    },
    [activeWorkspace?.id, applyScopedPage, globalState, workspaceState]
  );

  const handleAdd = React.useCallback(
    async (input: {
      scopeType: "global" | "workspace";
      category: "preference" | "fact" | "episode";
      memoryKind: "preference" | "fact" | "hypothesis";
      title: string;
      content: string;
    }): Promise<boolean> => {
      const wsId = input.scopeType === "workspace" ? activeWorkspace?.id : undefined;
      const epoch = input.scopeType === "workspace" ? workspaceEpochRef.current : globalEpochRef.current;
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_add",
            scopeType: input.scopeType,
            workspaceId: wsId,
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
        const stillSameScope =
          input.scopeType === "global"
            ? epoch === globalEpochRef.current
            : epoch === workspaceEpochRef.current && wsId === activeWorkspaceIdRef.current;
        if (stillSameScope && Array.isArray(data.items)) {
          applyScopedPage(input.scopeType, data, "replace");
        }
        toast.success("Memory saved");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedPage]
  );

  const handleCorrect = React.useCallback(
    async (input: {
      scopeType: "global" | "workspace";
      id: number;
      newContent: string;
      newTitle?: string;
    }): Promise<boolean> => {
      const wsId = input.scopeType === "workspace" ? activeWorkspace?.id : undefined;
      const epoch = input.scopeType === "workspace" ? workspaceEpochRef.current : globalEpochRef.current;
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_correct",
            scopeType: input.scopeType,
            workspaceId: wsId,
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
        const stillSameScope =
          input.scopeType === "global"
            ? epoch === globalEpochRef.current
            : epoch === workspaceEpochRef.current && wsId === activeWorkspaceIdRef.current;
        if (stillSameScope && Array.isArray(data.items)) {
          applyScopedPage(input.scopeType, data, "replace");
        }
        toast.success("Memory corrected");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedPage]
  );

  const handleDelete = React.useCallback(
    async (input: { scopeType: "global" | "workspace"; id: number }): Promise<boolean> => {
      const wsId = input.scopeType === "workspace" ? activeWorkspace?.id : undefined;
      const epoch = input.scopeType === "workspace" ? workspaceEpochRef.current : globalEpochRef.current;
      setSaving(true);
      try {
        const res = await fetch("/api/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "episodic_delete",
            scopeType: input.scopeType,
            workspaceId: wsId,
            id: input.id,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          toast.error(data?.error || "Failed to delete memory");
          return false;
        }
        const stillSameScope =
          input.scopeType === "global"
            ? epoch === globalEpochRef.current
            : epoch === workspaceEpochRef.current && wsId === activeWorkspaceIdRef.current;
        if (stillSameScope && Array.isArray(data.items)) {
          applyScopedPage(input.scopeType, data, "replace");
        }
        if (typeof data.deletionNotice === "string") setDeletionNotice(data.deletionNotice);
        toast.success("Memory forgotten");
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id, applyScopedPage]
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
            setWorkspaceState((prev) => ({ ...prev, totalCount: data.actualCount }));
          }
          toast.error(data?.error || "Failed to clear workspace memories");
          return false;
        }
        setWorkspaceState(EMPTY_SCOPE_STATE);
        if (typeof data.deletionNotice === "string") setDeletionNotice(data.deletionNotice);
        toast.success(`Cleared ${Number(data.deletedCount ?? 0)} workspace memories`);
        return true;
      } finally {
        setSaving(false);
      }
    },
    [activeWorkspace?.id]
  );

  const activeState = scopeType === "workspace" ? workspaceState : globalState;

  return {
    scopeType,
    setScopeType,
    items: activeState.items,
    totalCount: activeState.totalCount,
    hasMore: activeState.hasMore,
    loadingMore: activeState.loadingMore,
    loadError: activeState.loadError,
    deletionNotice,
    saving,
    hydrateFromMemoryResponse,
    handleLoadMore,
    handleAdd,
    handleCorrect,
    handleDelete,
    handleExport,
    handleWipeWorkspace,
  };
}
