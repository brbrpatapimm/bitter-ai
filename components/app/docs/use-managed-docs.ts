"use client";

import * as React from "react";
import type { DocsSnapshot } from "@/lib/session-docs-types";

const EMPTY_DOCS: DocsSnapshot = {
  ok: true,
  sessionDocs: [],
  projectDocs: [],
  globalDocs: [],
  canCreateBitterMd: false,
};

export function useManagedDocs(params: {
  conversationId?: string | null;
  localCwd?: string | null;
  refreshSignal?: string;
}) {
  const { conversationId, localCwd, refreshSignal = "" } = params;
  const [snapshot, setSnapshot] = React.useState<DocsSnapshot>(EMPTY_DOCS);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const requestSeqRef = React.useRef(0);

  const fetchDocs = React.useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const qs = new URLSearchParams();
    if (conversationId) qs.set("conversationId", conversationId);
    if (localCwd) qs.set("cwd", localCwd);

    setLoading(true);
    try {
      const res = await fetch(`/api/docs?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as DocsSnapshot;
      if (seq === requestSeqRef.current && data?.ok) {
        setSnapshot(data);
      }
    } catch {
      // Non-fatal
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [conversationId, localCwd]);

  React.useEffect(() => {
    void fetchDocs();
  }, [fetchDocs, refreshSignal]);

  const saveDoc = React.useCallback(
    async (docId: string, content: string): Promise<{ ok: boolean; error?: string }> => {
      setSaving(true);
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save",
            docId,
            content,
            conversationId: conversationId || undefined,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json()) as DocsSnapshot & { error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error || "Failed to save document." };
        }
        if (data?.ok) setSnapshot(data);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while saving document." };
      } finally {
        setSaving(false);
      }
    },
    [conversationId, localCwd]
  );

  const toggleTask = React.useCallback(
    async (taskIndex: number): Promise<{ ok: boolean; error?: string }> => {
      if (!conversationId) return { ok: false, error: "No active session." };
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_task",
            conversationId,
            taskIndex,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json()) as DocsSnapshot & { error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error || "Failed to update task." };
        }
        if (data?.ok) setSnapshot(data);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while updating task." };
      }
    },
    [conversationId, localCwd]
  );

  const createProjectBitterMd = React.useCallback(async (): Promise<{
    ok: boolean;
    docId?: string;
    error?: string;
  }> => {
    if (!localCwd) return { ok: false, error: "No local workspace selected." };
    setSaving(true);
    try {
      const res = await fetch("/api/docs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_project_bitter_md",
          conversationId: conversationId || undefined,
          cwd: localCwd,
        }),
      });
      const data = (await res.json()) as DocsSnapshot & { createdDocId?: string; error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || "Failed to create BITTER.md." };
      }
      if (data?.ok) setSnapshot(data);
      return { ok: true, docId: data.createdDocId || "project:bitter" };
    } catch {
      return { ok: false, error: "Network error while creating BITTER.md." };
    } finally {
      setSaving(false);
    }
  }, [conversationId, localCwd]);

  return {
    snapshot,
    loading,
    saving,
    refreshDocs: fetchDocs,
    saveDoc,
    toggleTask,
    createProjectBitterMd,
  };
}
