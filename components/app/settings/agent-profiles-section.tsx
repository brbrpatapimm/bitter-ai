"use client";

import * as React from "react";
import { Archive, Download, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActiveWorkspaceRef } from "./settings-types";

type ProfilePreset = "reviewer" | "coder" | "researcher" | "planner" | "verifier" | "custom";

interface ProfileItem {
  agentId: string;
  displayName: string;
  preset: ProfilePreset;
  personaVersion: number;
  state: "active" | "archived" | "deleted";
  revision: number;
  autoMemoryEnabled: boolean;
}

interface ProfileMemoryItem {
  memoryId: string;
  agentId: string;
  kind: "project_rule" | "confirmed_preference" | "inferred_note" | "file_fact";
  source: "manual" | "auto_learning" | "summary";
  topicKey: string;
  content: string;
  filePath: string | null;
  confirmed: boolean;
}

export interface AgentProfilesSectionProps {
  activeWorkspace?: ActiveWorkspaceRef | null;
}

const PRESET_OPTIONS: ProfilePreset[] = [
  "reviewer",
  "coder",
  "researcher",
  "planner",
  "verifier",
  "custom",
];

export function AgentProfilesSection({ activeWorkspace }: AgentProfilesSectionProps) {
  const workspaceRoot =
    activeWorkspace?.localPath?.trim() || (activeWorkspace?.id ? `workspace-${activeWorkspace.id}` : "");
  const [profiles, setProfiles] = React.useState<ProfileItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string>("");
  const [memories, setMemories] = React.useState<ProfileMemoryItem[]>([]);
  const [showArchived, setShowArchived] = React.useState(true);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string>("");
  const [error, setError] = React.useState<string>("");

  const [newName, setNewName] = React.useState("");
  const [newPreset, setNewPreset] = React.useState<ProfilePreset>("reviewer");
  const [memTopic, setMemTopic] = React.useState("language");
  const [memContent, setMemContent] = React.useState("");

  const loadProfiles = React.useCallback(
    async (focusAgentId?: string) => {
      if (!workspaceRoot) return;
      setLoading(true);
      setError("");
      try {
        const qs = new URLSearchParams({
          workspaceRoot,
          includeArchived: showArchived ? "1" : "0",
        });
        const targetId = focusAgentId ?? selectedId;
        if (targetId) qs.set("agentId", targetId);
        const res = await fetch(`/api/workforce/profiles?${qs.toString()}`);
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          setError(data.error || `Failed to load profiles (${res.status})`);
          return;
        }
        const data = (await res.json()) as {
          profiles?: ProfileItem[];
          memories?: ProfileMemoryItem[];
        };
        const nextProfiles = Array.isArray(data.profiles) ? data.profiles : [];
        setProfiles(nextProfiles);
        const resolvedId =
          targetId && nextProfiles.some((p) => p.agentId === targetId)
            ? targetId
            : nextProfiles[0]?.agentId ?? "";
        setSelectedId(resolvedId);
        if (resolvedId && resolvedId !== targetId) {
          const qs2 = new URLSearchParams({
            workspaceRoot,
            includeArchived: showArchived ? "1" : "0",
            agentId: resolvedId,
          });
          const res2 = await fetch(`/api/workforce/profiles?${qs2.toString()}`);
          if (res2.ok) {
            const d2 = (await res2.json()) as { memories?: ProfileMemoryItem[] };
            setMemories(Array.isArray(d2.memories) ? d2.memories : []);
          }
        } else {
          setMemories(Array.isArray(data.memories) ? data.memories : []);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Network error");
      } finally {
        setLoading(false);
      }
    },
    [workspaceRoot, showArchived, selectedId]
  );

  React.useEffect(() => {
    if (!workspaceRoot) return;
    void loadProfiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot, showArchived]);

  const mutate = async (payload: Record<string, unknown>, successMsg: string) => {
    if (!workspaceRoot) return null;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/workforce/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceRoot, ...payload }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setError(String(data.error || `Action failed (${res.status})`));
        return null;
      }
      setNotice(successMsg);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const selectedProfile = profiles.find((p) => p.agentId === selectedId) ?? null;

  if (!workspaceRoot) {
    return (
      <div
        className="rounded-lg border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground"
        data-testid="agent-profiles-empty-workspace"
      >
        Open a local project workspace to create persistent project-scoped agent profiles.
      </div>
    );
  }

  return (
    <div
      className="space-y-3 rounded-lg border border-border/80 bg-background/60 p-3"
      data-testid="agent-profiles-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-semibold text-foreground">Persistent Agent Profiles</h4>
          <p className="text-[11px] text-muted-foreground">
            Scoped strictly to this workspace. Ephemeral sub-agents remain available for one-off tasks.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            className="h-7 text-[11px]"
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? "Hide archived" : "Show archived"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            className="h-7 text-[11px]"
            onClick={async () => {
              const qs = new URLSearchParams({ workspaceRoot, action: "export" });
              const res = await fetch(`/api/workforce/profiles?${qs.toString()}`);
              if (res.ok) {
                const payload = await res.json();
                setNotice(
                  `Exported ${payload.profiles?.length ?? 0} profiles and ${payload.memories?.length ?? 0} memories for this workspace.`
                );
              }
            }}
          >
            <Download className="mr-1 size-3" />
            Export
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          aria-label="New agent display name"
          placeholder="Agent name (e.g. Reviewer R)"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className="h-8 min-w-[160px] flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
        />
        <select
          aria-label="New agent preset"
          value={newPreset}
          onChange={(e) => setNewPreset(e.target.value as ProfilePreset)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
        >
          {PRESET_OPTIONS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          disabled={busy || !newName.trim()}
          className="h-8 text-xs"
          onClick={async () => {
            const res = await mutate(
              { action: "create", displayName: newName.trim(), preset: newPreset },
              `Created agent profile "${newName.trim()}".`
            );
            const created = res?.profile as ProfileItem | undefined;
            if (created) {
              setNewName("");
              await loadProfiles(created.agentId);
            }
          }}
        >
          {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Plus className="mr-1 size-3" />}
          Create profile
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Loading agent profiles...
        </div>
      ) : profiles.length === 0 ? (
        <p className="text-xs text-muted-foreground">No persistent agent profiles in this workspace yet.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5" role="list" aria-label="Agent profiles">
            {profiles.map((p) => (
              <button
                key={p.agentId}
                type="button"
                onClick={() => {
                  setSelectedId(p.agentId);
                  void loadProfiles(p.agentId);
                }}
                className={`rounded-md border px-2.5 py-1 text-left text-xs transition-colors ${
                  p.agentId === selectedId
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                <span className="font-medium">{p.displayName}</span>
                <span className="ml-1.5 text-[10px] uppercase opacity-75">
                  {p.preset} · {p.state}
                </span>
              </button>
            ))}
          </div>

          {selectedProfile && (
            <div className="space-y-2.5 rounded-md border border-border/80 bg-muted/15 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs">
                  <span className="font-semibold text-foreground">{selectedProfile.displayName}</span>{" "}
                  <span className="text-muted-foreground">
                    ({selectedProfile.preset} · rev {selectedProfile.revision} ·{" "}
                    {selectedProfile.autoMemoryEnabled ? "auto-memory on" : "auto-memory off"})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 text-[11px]"
                    onClick={async () => {
                      const ok = await mutate(
                        {
                          action: "update",
                          agentId: selectedProfile.agentId,
                          expectedRevision: selectedProfile.revision,
                          autoMemoryEnabled: !selectedProfile.autoMemoryEnabled,
                        },
                        `Updated auto-memory for ${selectedProfile.displayName}.`
                      );
                      if (ok) await loadProfiles(selectedProfile.agentId);
                    }}
                  >
                    {selectedProfile.autoMemoryEnabled ? "Disable auto-memory" : "Enable auto-memory"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 text-[11px]"
                    onClick={async () => {
                      const ok = await mutate(
                        { action: "reset_chat", agentId: selectedProfile.agentId },
                        "Chat history reset; confirmed agent memories preserved."
                      );
                      if (ok) await loadProfiles(selectedProfile.agentId);
                    }}
                  >
                    Reset chat
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 text-[11px]"
                    onClick={async () => {
                      const ok = await mutate(
                        { action: "wipe_memory", agentId: selectedProfile.agentId },
                        "Wiped agent memories for this workspace profile."
                      );
                      if (ok) await loadProfiles(selectedProfile.agentId);
                    }}
                  >
                    Wipe memory
                  </Button>
                  {selectedProfile.state === "active" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      className="h-7 text-[11px]"
                      onClick={async () => {
                        const ok = await mutate(
                          { action: "archive", agentId: selectedProfile.agentId },
                          `Archived ${selectedProfile.displayName}; dispatch halted.`
                        );
                        if (ok) await loadProfiles(selectedProfile.agentId);
                      }}
                    >
                      <Archive className="mr-1 size-3" />
                      Archive
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      className="h-7 text-[11px]"
                      onClick={async () => {
                        const ok = await mutate(
                          { action: "restore", agentId: selectedProfile.agentId },
                          `Restored ${selectedProfile.displayName}.`
                        );
                        if (ok) await loadProfiles(selectedProfile.agentId);
                      }}
                    >
                      <RotateCcw className="mr-1 size-3" />
                      Restore
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 text-[11px] text-destructive"
                    onClick={async () => {
                      const ok = await mutate(
                        { action: "delete", agentId: selectedProfile.agentId },
                        `Deleted ${selectedProfile.displayName} and scoped records.`
                      );
                      if (ok) await loadProfiles("");
                    }}
                  >
                    <Trash2 className="mr-1 size-3" />
                    Delete
                  </Button>
                </div>
              </div>

              {selectedProfile.state === "active" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    aria-label="Memory topic"
                    value={memTopic}
                    onChange={(e) => setMemTopic(e.target.value)}
                    placeholder="Topic"
                    className="h-7 w-28 rounded-md border border-input bg-background px-2 text-xs"
                  />
                  <input
                    type="text"
                    aria-label="Confirmed preference content"
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                    placeholder="Confirmed preference or project rule..."
                    className="h-7 min-w-[160px] flex-1 rounded-md border border-input bg-background px-2 text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || !memContent.trim()}
                    className="h-7 text-[11px]"
                    onClick={async () => {
                      const ok = await mutate(
                        {
                          action: "save_memory",
                          agentId: selectedProfile.agentId,
                          kind: "confirmed_preference",
                          source: "manual",
                          topicKey: memTopic.trim() || "preference",
                          content: memContent.trim(),
                          confirmed: true,
                        },
                        "Saved confirmed preference."
                      );
                      if (ok) {
                        setMemContent("");
                        await loadProfiles(selectedProfile.agentId);
                      }
                    }}
                  >
                    Save preference
                  </Button>
                </div>
              )}

              <div className="space-y-1">
                {memories.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">No active memories for this profile.</p>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.memoryId}
                      className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background px-2 py-1 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">{m.content}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {m.topicKey} · {m.kind} · source: {m.source}
                          {m.filePath ? ` · file: ${m.filePath}` : ""}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={`Delete memory ${m.topicKey}`}
                        className="h-6 px-1.5 text-[11px] text-destructive"
                        onClick={async () => {
                          const ok = await mutate(
                            {
                              action: "delete_memory",
                              agentId: selectedProfile.agentId,
                              memoryId: m.memoryId,
                            },
                            "Deleted memory record."
                          );
                          if (ok) await loadProfiles(selectedProfile.agentId);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
