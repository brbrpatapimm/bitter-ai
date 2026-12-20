"use client";

import * as React from "react";
import { toast } from "sonner";
import type { InstallScope, InstalledSkillClient } from "./types";
import { isBuiltInSkill } from "./utils";

interface UseSkillsStateArgs {
  localCwd: string;
  noteAppliesNextRun: () => void;
  setInstallingMarketId: React.Dispatch<React.SetStateAction<string | null>>;
}

function clearPendingIds(ref: React.MutableRefObject<Set<string>>, ids: Iterable<string>) {
  for (const id of ids) ref.current.delete(id);
}

export function useSkillsState({
  localCwd,
  noteAppliesNextRun,
  setInstallingMarketId,
}: UseSkillsStateArgs) {
  const pendingToggleIdsRef = React.useRef<Set<string>>(new Set());

  const [skills, setSkills] = React.useState<InstalledSkillClient[]>([]);
  const [loadingSkills, setLoadingSkills] = React.useState(true);
  const [viewingSkill, setViewingSkill] = React.useState<InstalledSkillClient | null>(null);

  const [githubDialogOpen, setGithubDialogOpen] = React.useState(false);
  const [githubUrl, setGithubUrl] = React.useState("");
  const [githubScope, setGithubScope] = React.useState<InstallScope>("global");
  const [installingGithub, setInstallingGithub] = React.useState(false);

  const [createSkillOpen, setCreateSkillOpen] = React.useState(false);
  const [newSkillName, setNewSkillName] = React.useState("");
  const [newSkillDesc, setNewSkillDesc] = React.useState("");
  const [newSkillBody, setNewSkillBody] = React.useState("");
  const [newSkillScope, setNewSkillScope] = React.useState<InstallScope>("global");
  const [creatingSkill, setCreatingSkill] = React.useState(false);

  const loadSkills = React.useCallback(async () => {
    setLoadingSkills(true);
    try {
      const qs = localCwd ? `?cwd=${encodeURIComponent(localCwd)}` : "";
      const res = await fetch(`/api/customizations/skills${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { skills?: InstalledSkillClient[] };
      if (Array.isArray(data.skills)) setSkills(data.skills);
    } catch {
      toast.error("Failed to load installed skills");
    } finally {
      setLoadingSkills(false);
    }
  }, [localCwd]);

  const applyMergedServerSkills = React.useCallback((serverSkills: InstalledSkillClient[]) => {
    const inFlight = pendingToggleIdsRef.current;
    setSkills((prev) => {
      const prevMap = new Map(prev.map((s) => [s.id, s]));
      return serverSkills.map((s) => {
        if (!inFlight.has(s.id)) return s;
        const cur = prevMap.get(s.id);
        return cur ? { ...s, enabled: cur.enabled } : s;
      });
    });
  }, []);

  const patchSkillToggles = React.useCallback(
    async (
      targetIds: Set<string>,
      nextEnabled: boolean,
      body: Record<string, unknown>,
      errorMessage: string
    ) => {
      for (const id of targetIds) pendingToggleIdsRef.current.add(id);
      setSkills((prev) =>
        prev.map((s) => (targetIds.has(s.id) ? { ...s, enabled: nextEnabled } : s))
      );
      noteAppliesNextRun();
      try {
        const res = await fetch("/api/customizations/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        clearPendingIds(pendingToggleIdsRef, targetIds);
        if (!res.ok) {
          await loadSkills();
          toast.error(errorMessage);
          return;
        }
        const data = (await res.json()) as { skills?: InstalledSkillClient[] };
        if (Array.isArray(data.skills)) applyMergedServerSkills(data.skills);
      } catch {
        clearPendingIds(pendingToggleIdsRef, targetIds);
        await loadSkills();
        toast.error(errorMessage);
      }
    },
    [loadSkills, applyMergedServerSkills, noteAppliesNextRun]
  );

  const handleToggleSkill = React.useCallback(
    async (skill: InstalledSkillClient, nextEnabled: boolean) => {
      await patchSkillToggles(
        new Set([skill.id]),
        nextEnabled,
        { id: skill.id, enabled: nextEnabled, cwd: localCwd || undefined },
        "Failed to update skill"
      );
    },
    [localCwd, patchSkillToggles]
  );

  const builtInAll = React.useMemo(() => skills.filter((s) => isBuiltInSkill(s)), [skills]);

  const handleToggleBuiltInBundle = React.useCallback(
    async (nextEnabled: boolean) => {
      if (builtInAll.length === 0) return;
      const updates = builtInAll.map((s) => ({ id: s.id, enabled: nextEnabled }));
      const targetIds = new Set(builtInAll.map((s) => s.id));
      await patchSkillToggles(
        targetIds,
        nextEnabled,
        { updates, cwd: localCwd || undefined },
        "Failed to update bundle"
      );
    },
    [builtInAll, localCwd, patchSkillToggles]
  );

  const handleInstallGithubUrlDirect = React.useCallback(
    async (urlToInstall: string, itemId?: string) => {
      if (itemId) setInstallingMarketId(itemId);
      else setInstallingGithub(true);
      try {
        const res = await fetch("/api/customizations/skills", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "install_github",
            url: urlToInstall,
            scope: githubScope,
            cwd: localCwd || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data.error || "Failed to install skill from GitHub");
          return false;
        }
        if (Array.isArray(data.skills)) setSkills(data.skills);
        noteAppliesNextRun();
        const count = Array.isArray(data.installed) ? data.installed.length : 1;
        toast.success(
          count === 1
            ? `Installed "${data.installed[0]?.name || "skill"}"`
            : `Installed ${count} skills from GitHub`
        );
        return true;
      } finally {
        if (itemId) setInstallingMarketId(null);
        else setInstallingGithub(false);
      }
    },
    [githubScope, localCwd, noteAppliesNextRun, setInstallingMarketId]
  );

  const handleInstallGithub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!githubUrl.trim() || installingGithub) return;
    const ok = await handleInstallGithubUrlDirect(githubUrl.trim());
    if (ok) {
      setGithubUrl("");
      setGithubDialogOpen(false);
    }
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSkillName.trim() || !newSkillBody.trim() || creatingSkill) return;
    setCreatingSkill(true);
    try {
      const res = await fetch("/api/customizations/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: newSkillName.trim(),
          description: newSkillDesc.trim(),
          instructions: newSkillBody.trim(),
          scope: newSkillScope,
          cwd: localCwd || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to create skill");
        return;
      }
      if (Array.isArray(data.skills)) setSkills(data.skills);
      noteAppliesNextRun();
      toast.success(`Skill "${newSkillName.trim()}" created`);
      setNewSkillName("");
      setNewSkillDesc("");
      setNewSkillBody("");
      setCreateSkillOpen(false);
    } finally {
      setCreatingSkill(false);
    }
  };

  const handleDeleteSkill = React.useCallback(
    async (skill: InstalledSkillClient) => {
      const qs = new URLSearchParams({ id: skill.id });
      if (localCwd) qs.set("cwd", localCwd);
      const res = await fetch(`/api/customizations/skills?${qs.toString()}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        toast.error("Failed to remove skill");
        return;
      }
      const data = await res.json();
      if (Array.isArray(data.skills)) setSkills(data.skills);
      noteAppliesNextRun();
      setViewingSkill((prev) => (prev?.id === skill.id ? null : prev));
      toast.success(`Removed "${skill.name}"`);
    },
    [localCwd, noteAppliesNextRun]
  );

  return {
    skills,
    builtInAll,
    loadingSkills,
    viewingSkill,
    setViewingSkill,
    githubDialogOpen,
    setGithubDialogOpen,
    githubUrl,
    setGithubUrl,
    githubScope,
    setGithubScope,
    installingGithub,
    createSkillOpen,
    setCreateSkillOpen,
    newSkillName,
    setNewSkillName,
    newSkillDesc,
    setNewSkillDesc,
    newSkillBody,
    setNewSkillBody,
    newSkillScope,
    setNewSkillScope,
    creatingSkill,
    loadSkills,
    handleToggleSkill,
    handleToggleBuiltInBundle,
    handleInstallGithubUrlDirect,
    handleInstallGithub,
    handleCreateSkill,
    handleDeleteSkill,
  };
}
