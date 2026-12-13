"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  FolderGit2,
  Globe,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Star,
  Store,
  Terminal as TerminalIcon,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import { BrandAvatar, TablerBlocksIcon } from "@/components/ui/tabler-icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { presets, press, springs } from "@/lib/motion";

interface InstalledSkillClient {
  id: string;
  slug: string;
  name: string;
  description: string;
  sourceKind: "bitter" | "workspace" | "external";
  sourceLabel: string;
  sourceUrl?: string;
  avatarUrl?: string;
  installedAt?: string;
  filePath: string;
  enabled: boolean;
  removable: boolean;
  content: string;
}

interface McpServerClient {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  source: "bitter" | "imported";
  importedFrom?: string;
  description?: string;
  avatarUrl?: string;
}

interface McpToolClient {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface McpStatusClient {
  serverId: string;
  ok: boolean;
  tools: McpToolClient[];
  latencyMs: number;
  error?: string;
}

interface DiscoveredMcpClient {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  hasEnv: boolean;
  hasHeaders: boolean;
  sourceAgent: string;
  sourcePath: string;
  alreadyImported: boolean;
  avatarUrl?: string;
}

interface SelfServerClient {
  name: string;
  endpoint: string;
  toolCount: number;
  configSnippet: string;
}

interface PopularMcpPresetClient {
  id: string;
  name: string;
  category: string;
  description: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  requiresSetupNote?: string;
}

interface MarketplaceSkillClient {
  id: string;
  name: string;
  owner: string;
  repo: string;
  category: string;
  description: string;
  installUrl: string;
  repoUrl: string;
  avatarUrl: string;
  stars?: number;
  featured?: boolean;
}

interface MarketplaceMcpClient {
  id: string;
  name: string;
  owner: string;
  category: string;
  description: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  avatarUrl: string;
  repoUrl?: string;
  stars?: number;
  requiresSetupNote?: string;
  featured?: boolean;
}

interface ExplorePaneProps {
  workspaceName: string;
  localCwd: string;
  userId?: string;
  hasRunningAgents?: boolean;
}

type CustomTab = "skills" | "mcp" | "marketplace";
type MarketplaceKind = "skills" | "mcp";
type SkillSourceFilter = "all" | "builtin" | "bitter" | "workspace" | "external";

// Session-only per-user expand memory: always starts collapsed on fresh page load.
const sessionBundleExpandedByUser = new Map<string, boolean>();

const SKILL_SECONDARY_BUTTON_CLASS =
  "min-h-11 gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground shadow-none transition-colors hover:border-control-border-hover hover:bg-secondary/75 hover:text-foreground active:bg-secondary/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

function isBuiltInSkill(skill: InstalledSkillClient): boolean {
  return skill.sourceLabel === "Bitter Built-in" || skill.id.startsWith("bitter:built-in:");
}

function parseKeyValueLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = trimmed.slice(eqIdx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function formatKeyValueLines(rec?: Record<string, string>): string {
  if (!rec) return "";
  return Object.entries(rec)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function parseArgsString(raw: string): string[] {
  const args: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    args.push(m[1] ?? m[2] ?? m[3]);
  }
  return args;
}

function formatArgsString(args?: string[]): string {
  if (!args || args.length === 0) return "";
  return args
    .map((a) => (/\s/.test(a) ? `"${a}"` : a))
    .join(" ");
}

function formatStars(count?: number): string {
  if (!count || count <= 0) return "";
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`;
  return String(count);
}

function ToggleSwitch({
  checked,
  indeterminate = false,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const handleToggle = () => {
    // Indeterminate (mixed) turns all ON first
    onChange(indeterminate ? true : !checked);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      disabled={disabled}
      onClick={handleToggle}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-1 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:opacity-45"
    >
      <span
        className={cn(
          "relative inline-flex h-5 w-9 items-center rounded-full border transition-colors duration-150",
          indeterminate
            ? "border-foreground/50 bg-secondary"
            : checked
              ? "border-foreground bg-foreground"
              : "border-border bg-secondary"
        )}
      >
        {indeterminate ? (
          <span className="mx-auto block h-0.5 w-3.5 rounded-full bg-foreground" />
        ) : (
          <span
            className={cn(
              "inline-block size-3.5 rounded-full transition-transform duration-150",
              checked
                ? "translate-x-[18px] bg-background"
                : "translate-x-[2px] bg-foreground/70"
            )}
          />
        )}
      </span>
    </button>
  );
}

const SkillCard = React.memo(function SkillCard({
  skill,
  onView,
  onDelete,
  onToggle,
  hideSourceBadge = false,
  hideDelete = false,
}: {
  skill: InstalledSkillClient;
  onView: () => void;
  onDelete: () => void;
  onToggle: (next: boolean) => void;
  hideSourceBadge?: boolean;
  hideDelete?: boolean;
}) {
  const builtIn = isBuiltInSkill(skill);
  const canDelete = skill.removable && !builtIn && !hideDelete;

  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover hover:bg-secondary/20">
      <div className="flex items-start gap-2.5">
        <BrandAvatar src={skill.avatarUrl} name={skill.name} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">
              {skill.name}
            </span>
            <ToggleSwitch
              checked={skill.enabled}
              onChange={onToggle}
              label={`Toggle ${skill.name}`}
            />
          </div>
          <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-foreground/80">
            {skill.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {!hideSourceBadge && (
            <Badge
              variant="outline"
              className="h-5 max-w-[140px] truncate px-1.5 font-mono text-[10px] text-foreground/85"
            >
              {skill.sourceLabel}
            </Badge>
          )}
          {skill.sourceUrl && (
            <a
              href={skill.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-[11px] text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={skill.sourceUrl}
            >
              <ExternalLink className="size-3" />
              <span>GitHub</span>
            </a>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onView}
            className="h-8 min-h-8 gap-1 px-2.5 text-xs text-foreground/85 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BookOpen className="size-3.5" />
            <span>View</span>
          </Button>
          {canDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Delete ${skill.name}`}
              onClick={onDelete}
              className="size-8 min-h-8 text-foreground/75 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});

function ExplorePaneImpl({
  workspaceName,
  localCwd,
  userId,
  hasRunningAgents = false,
}: ExplorePaneProps) {
  const prefersReducedMotion = useReducedMotion();
  const userKey = userId || "default";
  const bundleCardRef = React.useRef<HTMLDivElement | null>(null);
  const bundleRegionId = React.useId();

  const [activeTab, setActiveTab] = React.useState<CustomTab>("skills");
  const [query, setQuery] = React.useState("");
  const [skillFilter, setSkillFilter] = React.useState<SkillSourceFilter>("all");
  const [expandedGroups, setExpandedGroups] = React.useState<Record<string, boolean>>({});
  const [bundleExpanded, setBundleExpanded] = React.useState<boolean>(
    () => sessionBundleExpandedByUser.get(userKey) ?? false
  );
  const [appliesNextRun, setAppliesNextRun] = React.useState(false);
  const pendingToggleIdsRef = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    setBundleExpanded(sessionBundleExpandedByUser.get(userKey) ?? false);
  }, [userKey]);

  const setPerUserBundleExpanded = React.useCallback(
    (next: boolean) => {
      sessionBundleExpandedByUser.set(userKey, next);
      setBundleExpanded(next);
    },
    [userKey]
  );

  const noteAppliesNextRun = React.useCallback(() => {
    if (hasRunningAgents) {
      setAppliesNextRun(true);
    }
  }, [hasRunningAgents]);

  React.useEffect(() => {
    if (!hasRunningAgents) {
      setAppliesNextRun(false);
    }
  }, [hasRunningAgents]);

  // Skills state
  const [skills, setSkills] = React.useState<InstalledSkillClient[]>([]);
  const [loadingSkills, setLoadingSkills] = React.useState(true);
  const [viewingSkill, setViewingSkill] = React.useState<InstalledSkillClient | null>(null);
  const [githubDialogOpen, setGithubDialogOpen] = React.useState(false);
  const [githubUrl, setGithubUrl] = React.useState("");
  const [githubScope, setGithubScope] = React.useState<"global" | "workspace">("global");
  const [installingGithub, setInstallingGithub] = React.useState(false);

  const [createSkillOpen, setCreateSkillOpen] = React.useState(false);
  const [newSkillName, setNewSkillName] = React.useState("");
  const [newSkillDesc, setNewSkillDesc] = React.useState("");
  const [newSkillBody, setNewSkillBody] = React.useState("");
  const [newSkillScope, setNewSkillScope] = React.useState<"global" | "workspace">("global");
  const [creatingSkill, setCreatingSkill] = React.useState(false);

  // MCP state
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

  // Marketplace state
  const [marketKind, setMarketKind] = React.useState<MarketplaceKind>("skills");
  const [marketQuery, setMarketQuery] = React.useState("");
  const [marketLoading, setMarketLoading] = React.useState(false);
  const [curatedSkills, setCuratedSkills] = React.useState<MarketplaceSkillClient[]>([]);
  const [trendingSkills, setTrendingSkills] = React.useState<MarketplaceSkillClient[]>([]);
  const [curatedMcps, setCuratedMcps] = React.useState<MarketplaceMcpClient[]>([]);
  const [trendingMcps, setTrendingMcps] = React.useState<MarketplaceMcpClient[]>([]);
  const [installingMarketId, setInstallingMarketId] = React.useState<string | null>(null);

  // Add/Edit MCP Dialog
  const [mcpDialogOpen, setMcpDialogOpen] = React.useState(false);
  const [editingMcpId, setEditingMcpId] = React.useState<string | null>(null);
  const [mcpName, setMcpName] = React.useState("");
  const [mcpTransport, setMcpTransport] = React.useState<"stdio" | "http">("stdio");
  const [mcpCommand, setMcpCommand] = React.useState("");
  const [mcpArgs, setMcpArgs] = React.useState("");
  const [mcpEnvText, setMcpEnvText] = React.useState("");
  const [mcpUrl, setMcpUrl] = React.useState("");
  const [mcpHeadersText, setMcpHeadersText] = React.useState("");
  const [mcpDesc, setMcpDesc] = React.useState("");
  const [savingMcp, setSavingMcp] = React.useState(false);

  // Raw JSON Import Dialog
  const [jsonDialogOpen, setJsonDialogOpen] = React.useState(false);
  const [jsonDraft, setJsonDraft] = React.useState("");
  const [importingJson, setImportingJson] = React.useState(false);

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

  const applyMcpResponse = React.useCallback(
    (data: {
      servers?: McpServerClient[];
      statuses?: Record<string, McpStatusClient>;
      discovered?: DiscoveredMcpClient[];
      presets?: PopularMcpPresetClient[];
      selfServer?: SelfServerClient;
      rawJsonExport?: string;
    }) => {
      if (Array.isArray(data.servers)) setServers(data.servers);
      if (data.statuses) setStatuses(data.statuses);
      if (Array.isArray(data.discovered)) setDiscovered(data.discovered);
      if (Array.isArray(data.presets)) setMcpPresets(data.presets);
      if (data.selfServer) setSelfServer(data.selfServer);
      if (typeof data.rawJsonExport === "string") setRawJsonExport(data.rawJsonExport);
    },
    []
  );

  const loadMcp = React.useCallback(async () => {
    setLoadingMcp(true);
    try {
      const qs = localCwd ? `?cwd=${encodeURIComponent(localCwd)}` : "";
      const res = await fetch(`/api/customizations/mcp${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      applyMcpResponse(await res.json());
    } catch {
      toast.error("Failed to load MCP servers");
    } finally {
      setLoadingMcp(false);
    }
  }, [localCwd, applyMcpResponse]);

  const loadMarketplace = React.useCallback(
    async (kind: MarketplaceKind, q: string) => {
      setMarketLoading(true);
      try {
        const params = new URLSearchParams({ kind });
        if (q.trim()) params.set("q", q.trim());
        const res = await fetch(`/api/customizations/marketplace?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (kind === "skills") {
          setCuratedSkills(Array.isArray(data.curated) ? data.curated : []);
          setTrendingSkills(Array.isArray(data.githubTrending) ? data.githubTrending : []);
        } else {
          setCuratedMcps(Array.isArray(data.curated) ? data.curated : []);
          setTrendingMcps(Array.isArray(data.githubTrending) ? data.githubTrending : []);
        }
      } catch {
        toast.error("Failed to load Marketplace");
      } finally {
        setMarketLoading(false);
      }
    },
    []
  );

  React.useEffect(() => {
    void loadSkills();
    void loadMcp();
  }, [loadSkills, loadMcp]);

  React.useEffect(() => {
    if (activeTab !== "marketplace") return;
    const t = window.setTimeout(() => {
      void loadMarketplace(marketKind, marketQuery);
    }, marketQuery.trim() ? 320 : 0);
    return () => window.clearTimeout(t);
  }, [activeTab, marketKind, marketQuery, loadMarketplace]);

  const applyMergedServerSkills = React.useCallback((serverSkills: InstalledSkillClient[]) => {
    const inFlight = pendingToggleIdsRef.current;
    setSkills((prev) => {
      const prevMap = new Map(prev.map((s) => [s.id, s]));
      return serverSkills.map((s) => {
        if (inFlight.has(s.id)) {
          const cur = prevMap.get(s.id);
          return cur ? { ...s, enabled: cur.enabled } : s;
        }
        return s;
      });
    });
  }, []);

  const handleToggleSkill = React.useCallback(
    async (skill: InstalledSkillClient, nextEnabled: boolean) => {
      pendingToggleIdsRef.current.add(skill.id);
      setSkills((prev) =>
        prev.map((s) => (s.id === skill.id ? { ...s, enabled: nextEnabled } : s))
      );
      noteAppliesNextRun();
      try {
        const res = await fetch("/api/customizations/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: skill.id,
            enabled: nextEnabled,
            cwd: localCwd || undefined,
          }),
        });
        pendingToggleIdsRef.current.delete(skill.id);
        if (!res.ok) {
          await loadSkills();
          toast.error("Failed to update skill");
          return;
        }
        const data = (await res.json()) as { skills?: InstalledSkillClient[] };
        if (Array.isArray(data.skills)) {
          applyMergedServerSkills(data.skills);
        }
      } catch {
        pendingToggleIdsRef.current.delete(skill.id);
        await loadSkills();
        toast.error("Failed to update skill");
      }
    },
    [localCwd, loadSkills, applyMergedServerSkills, noteAppliesNextRun]
  );

  const builtInAll = React.useMemo(
    () => skills.filter((s) => isBuiltInSkill(s)),
    [skills]
  );

  const handleToggleBuiltInBundle = React.useCallback(
    async (nextEnabled: boolean) => {
      if (builtInAll.length === 0) return;
      const updates = builtInAll.map((s) => ({ id: s.id, enabled: nextEnabled }));
      const targetIds = new Set(builtInAll.map((s) => s.id));
      for (const id of targetIds) pendingToggleIdsRef.current.add(id);

      setSkills((prev) =>
        prev.map((s) => (targetIds.has(s.id) ? { ...s, enabled: nextEnabled } : s))
      );
      noteAppliesNextRun();

      try {
        const res = await fetch("/api/customizations/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            updates,
            cwd: localCwd || undefined,
          }),
        });
        for (const id of targetIds) pendingToggleIdsRef.current.delete(id);
        if (!res.ok) {
          await loadSkills();
          toast.error("Failed to update bundle");
          return;
        }
        const data = (await res.json()) as { skills?: InstalledSkillClient[] };
        if (Array.isArray(data.skills)) {
          applyMergedServerSkills(data.skills);
        }
      } catch {
        for (const id of targetIds) pendingToggleIdsRef.current.delete(id);
        await loadSkills();
        toast.error("Failed to update bundle");
      }
    },
    [builtInAll, localCwd, loadSkills, applyMergedServerSkills, noteAppliesNextRun]
  );

  const handleInstallGithubUrlDirect = async (urlToInstall: string, itemId?: string) => {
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
  };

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

  const handleDeleteSkill = async (skill: InstalledSkillClient) => {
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
    if (viewingSkill?.id === skill.id) setViewingSkill(null);
    toast.success(`Removed "${skill.name}"`);
  };

  // MCP Actions
  const openAddMcpDialog = (prefill?: Partial<McpServerClient | MarketplaceMcpClient>) => {
    const isEdit = Boolean(prefill && "source" in prefill && prefill.id);
    setEditingMcpId(isEdit ? prefill!.id! : null);
    setMcpName(prefill?.name || "");
    setMcpTransport(prefill?.transport || "stdio");
    setMcpCommand(prefill?.command || "");
    setMcpArgs(formatArgsString(prefill?.args));
    setMcpEnvText(formatKeyValueLines(prefill?.env));
    setMcpUrl(prefill?.url || "");
    setMcpHeadersText(formatKeyValueLines(prefill?.headers));
    setMcpDesc(prefill?.description || "");
    setMcpDialogOpen(true);
  };

  const handleSaveMcpServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || savingMcp) return;
    setSavingMcp(true);
    try {
      const payload = {
        action: "upsert" as const,
        ...(editingMcpId ? { id: editingMcpId } : {}),
        name: mcpName.trim(),
        transport: mcpTransport,
        ...(mcpTransport === "stdio"
          ? {
              command: mcpCommand.trim(),
              args: parseArgsString(mcpArgs),
              env: parseKeyValueLines(mcpEnvText),
            }
          : {
              url: mcpUrl.trim(),
              headers: parseKeyValueLines(mcpHeadersText),
            }),
        description: mcpDesc.trim() || undefined,
      };
      const res = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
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
    const res = await fetch("/api/customizations/mcp", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: server.id, enabled: nextEnabled }),
    });
    if (res.ok) {
      applyMcpResponse(await res.json());
    } else {
      toast.error("Failed to update MCP server");
    }
  };

  const handleDeleteMcp = async (server: McpServerClient) => {
    const res = await fetch(
      `/api/customizations/mcp?id=${encodeURIComponent(server.id)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      toast.error("Failed to remove MCP server");
      return;
    }
    applyMcpResponse(await res.json());
    toast.success(`Removed "${server.name}"`);
  };

  const handleTestMcp = async (server: McpServerClient) => {
    setTestingId(server.id);
    try {
      const res = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", id: server.id }),
      });
      const data = await res.json();
      if (data.statuses) setStatuses(data.statuses);
      if (data.result?.ok) {
        setExpandedServerIds((prev) => ({ ...prev, [server.id]: true }));
        toast.success(
          `Connected to ${server.name} · ${data.result.tools.length} tool${data.result.tools.length === 1 ? "" : "s"} (${data.result.latencyMs}ms)`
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
      const res = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_all" }),
      });
      const data = await res.json();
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
      const res = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert",
          id: preset.id,
          name: preset.name,
          transport: preset.transport,
          ...(preset.transport === "stdio"
            ? {
                command: preset.command,
                args: preset.args ?? [],
                env: preset.env,
              }
            : {
                url: preset.url,
                headers: preset.headers,
              }),
          description: preset.description,
          enabled: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || `Failed to add ${preset.name}`);
        return;
      }
      applyMcpResponse(data);
      toast.success(`Added ${preset.name} — testing connection...`);

      // Automatically run 1-click connection test so tools & latency show live
      const testRes = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", id: preset.id }),
      });
      const testData = await testRes.json();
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
      const res = await fetch("/api/customizations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import_json", rawJson: jsonDraft }),
      });
      const data = await res.json();
      if (!res.ok) {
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
    const res = await fetch("/api/customizations/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "import_discovered",
        ids,
        cwd: localCwd || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || "Failed to import MCP server");
      return;
    }
    applyMcpResponse(data);
    toast.success(`Imported ${data.importedCount} MCP server(s) into Bitter AI`);
  };

  const filteredSkills = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      const builtIn = isBuiltInSkill(s);
      if (skillFilter === "builtin" && !builtIn) return false;
      if (skillFilter === "bitter" && (s.sourceKind !== "bitter" || builtIn)) return false;
      if (skillFilter === "workspace" && s.sourceKind !== "workspace") return false;
      if (skillFilter === "external" && s.sourceKind !== "external") return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.sourceLabel.toLowerCase().includes(q)
      );
    });
  }, [skills, skillFilter, query]);

  const builtInFiltered = React.useMemo(
    () => filteredSkills.filter((s) => isBuiltInSkill(s)),
    [filteredSkills]
  );

  const userOwnSkills = React.useMemo(
    () => filteredSkills.filter((s) => !isBuiltInSkill(s) && s.sourceKind !== "external"),
    [filteredSkills]
  );

  const groupedExternalSkills = React.useMemo(() => {
    const map = new Map<string, InstalledSkillClient[]>();
    for (const s of filteredSkills) {
      if (s.sourceKind !== "external") continue;
      const list = map.get(s.sourceLabel) ?? [];
      list.push(s);
      map.set(s.sourceLabel, list);
    }
    return Array.from(map.entries()).map(([label, items]) => ({
      label,
      items,
      enabledCount: items.filter((i) => i.enabled).length,
      avatarUrl: items.find((i) => i.avatarUrl)?.avatarUrl,
    }));
  }, [filteredSkills]);

  const builtInEnabledCount = builtInAll.filter((s) => s.enabled).length;
  const masterChecked = builtInAll.length > 0 && builtInEnabledCount === builtInAll.length;
  const masterMixed = builtInEnabledCount > 0 && builtInEnabledCount < builtInAll.length;
  const hasSearchQuery = query.trim().length > 0;
  const effectiveBundleExpanded = hasSearchQuery ? builtInFiltered.length > 0 : bundleExpanded;
  const bitterCustomCount = skills.filter(
    (s) => s.sourceKind === "bitter" && !isBuiltInSkill(s)
  ).length;
  const workspaceSkillsCount = skills.filter((s) => s.sourceKind === "workspace").length;
  const externalSkillsCount = skills.filter((s) => s.sourceKind === "external").length;
  const externalFilteredCount = groupedExternalSkills.reduce((a, g) => a + g.items.length, 0);

  const filteredServers = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.command || "").toLowerCase().includes(q) ||
        (s.url || "").toLowerCase().includes(q)
    );
  }, [servers, query]);

  const unimportedDiscovered = React.useMemo(
    () => discovered.filter((d) => !d.alreadyImported),
    [discovered]
  );

  const enabledSkillsCount = skills.filter((s) => s.enabled).length;
  const enabledMcpCount = servers.filter((s) => s.enabled).length;

  const isSkillInstalled = React.useCallback(
    (item: MarketplaceSkillClient) => {
      const lowerUrl = item.installUrl.toLowerCase();
      const lowerName = item.name.toLowerCase();
      return skills.some(
        (s) =>
          s.sourceUrl?.toLowerCase() === lowerUrl ||
          s.name.toLowerCase() === lowerName ||
          s.slug.toLowerCase() === item.id.toLowerCase()
      );
    },
    [skills]
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <SmoothScrollArea className="flex-1">
        <div className="mx-auto w-full max-w-[960px] px-6 py-8 md:px-10">
          {/* Header Row */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-card">
                <TablerBlocksIcon className="size-4 text-foreground" />
              </div>
              <div>
                <h1 className="text-[18px] font-medium tracking-[-0.01em] text-foreground">
                  Extensions
                </h1>
                <p className="text-xs text-muted-foreground">
                  Skills, MCP servers &amp; Marketplace · {workspaceName}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
                {(
                  [
                    {
                      id: "skills",
                      label: "Skills",
                      count: enabledSkillsCount,
                      icon: Sparkles,
                    },
                    {
                      id: "mcp",
                      label: "MCP",
                      count: enabledMcpCount,
                      icon: Plug,
                    },
                    {
                      id: "marketplace",
                      label: "Marketplace",
                      count: null,
                      icon: Store,
                    },
                  ] as const
                ).map((tab) => {
                  const active = activeTab === tab.id;
                  const Icon = tab.icon;
                  return (
                    <motion.button
                      key={tab.id}
                      type="button"
                      {...press}
                      onClick={() => setActiveTab(tab.id)}
                      className={cn(
                        "relative inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors duration-150",
                        active
                          ? "font-medium text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="custom-tab-pill"
                          transition={springs.snappy}
                          className="surface-active absolute inset-0 rounded-md"
                        />
                      )}
                      <Icon className="relative z-10 size-3.5 stroke-[1.5]" />
                      <span className="relative z-10">{tab.label}</span>
                      {tab.count !== null && (
                        <span className="relative z-10 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {tab.count}
                        </span>
                      )}
                    </motion.button>
                  );
                })}
              </div>

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => {
                  void loadSkills();
                  void loadMcp();
                  if (activeTab === "marketplace") {
                    void loadMarketplace(marketKind, marketQuery);
                  }
                }}
              >
                <RefreshCw
                  className={cn(
                    "size-3.5",
                    (loadingSkills || loadingMcp || marketLoading) && "animate-spin"
                  )}
                />
              </Button>
            </div>
          </div>

          {/* Search Bar + Context Actions */}
          {activeTab !== "marketplace" && (
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <div className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 transition-colors focus-within:border-foreground/28">
                <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
                <input
                  data-bare-focus="true"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    activeTab === "skills"
                      ? "Search skills..."
                      : "Search MCP servers..."
                  }
                  className="h-full w-full bg-transparent text-xs text-foreground placeholder:text-foreground/60"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                    className="inline-flex min-h-8 min-w-8 items-center justify-center rounded text-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {activeTab === "skills" ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setMarketKind("skills");
                      setActiveTab("marketplace");
                    }}
                    className={SKILL_SECONDARY_BUTTON_CLASS}
                  >
                    <Store className="size-3.5" />
                    <span>Marketplace</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setGithubDialogOpen(true)}
                    className={SKILL_SECONDARY_BUTTON_CLASS}
                  >
                    <FolderGit2 className="size-3.5" />
                    <span>Install GitHub URL</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setCreateSkillOpen(true)}
                    className={SKILL_SECONDARY_BUTTON_CLASS}
                  >
                    <Plus className="size-3.5" />
                    <span>New Skill</span>
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => openAddMcpDialog()}
                    className="h-9 gap-1.5 rounded-lg px-3 text-xs"
                  >
                    <Plus className="size-3.5" />
                    <span>Add MCP</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setMarketKind("mcp");
                      setActiveTab("marketplace");
                    }}
                    className="h-9 gap-1.5 rounded-lg px-3 text-xs"
                  >
                    <Store className="size-3.5" />
                    <span>Marketplace</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setJsonDraft(rawJsonExport);
                      setJsonDialogOpen(true);
                    }}
                    className="h-9 gap-1.5 rounded-lg px-3 text-xs"
                  >
                    <Code2 className="size-3.5" />
                    <span>JSON</span>
                  </Button>
                  {servers.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={testingAll}
                      onClick={handleTestAllMcp}
                      className="h-9 gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {testingAll ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="size-3.5" />
                      )}
                      <span>Test all</span>
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          <AnimatePresence mode="wait" initial={false}>
            {activeTab === "skills" ? (
              <motion.div
                key="tab-skills"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="mt-4 space-y-5"
              >
                {/* Source Filter Pills */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "all", label: `All (${skills.length})` },
                        { id: "builtin", label: `Built-in (${builtInAll.length})` },
                        { id: "bitter", label: `Bitter AI (${bitterCustomCount})` },
                        { id: "workspace", label: `Workspace (${workspaceSkillsCount})` },
                        { id: "external", label: `Detected on PC (${externalSkillsCount})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setSkillFilter(f.id)}
                        className={cn(
                          "min-h-8 rounded-lg border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                          skillFilter === f.id
                            ? "border-foreground/35 bg-secondary font-medium text-foreground"
                            : "border-border bg-card text-foreground/80 hover:text-foreground"
                        )}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  {appliesNextRun && (
                    <span
                      role="status"
                      className="rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground/90"
                    >
                      Applies to next run
                    </span>
                  )}
                </div>

                {loadingSkills ? (
                  <div className="flex items-center justify-center rounded-xl border border-border bg-card py-14 text-xs text-foreground/80">
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Scanning skills...
                  </div>
                ) : filteredSkills.length === 0 ? (
                  <div className="rounded-xl border border-border bg-card px-6 py-12 text-center">
                    <Sparkles className="mx-auto size-6 stroke-[1.5] text-foreground/75" />
                    <p className="mt-3 text-sm font-medium text-foreground">
                      {hasSearchQuery ? "No matching skills" : "No skills yet"}
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setMarketKind("skills");
                          setActiveTab("marketplace");
                        }}
                        className={SKILL_SECONDARY_BUTTON_CLASS}
                      >
                        <Store className="size-3.5" />
                        <span>Marketplace</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setGithubDialogOpen(true)}
                        className={SKILL_SECONDARY_BUTTON_CLASS}
                      >
                        <FolderGit2 className="size-3.5" />
                        <span>Install GitHub URL</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Bitter Built-in Collapsible Bundle Card */}
                    {builtInFiltered.length > 0 && (
                      <div
                        ref={bundleCardRef}
                        className="overflow-hidden rounded-xl border border-border bg-card"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <button
                            type="button"
                            aria-expanded={effectiveBundleExpanded}
                            aria-controls={bundleRegionId}
                            onClick={() => {
                              if (hasSearchQuery) return;
                              setPerUserBundleExpanded(!bundleExpanded);
                            }}
                            className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 text-left transition-colors hover:bg-secondary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                          >
                            {effectiveBundleExpanded ? (
                              <ChevronDown className="size-4 shrink-0 text-foreground/80" />
                            ) : (
                              <ChevronRight className="size-4 shrink-0 text-foreground/80" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-[13px] font-medium text-foreground">
                                  Bitter Built-in
                                </span>
                                <span className="rounded-md border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-foreground/90">
                                  {builtInFiltered.length}{" "}
                                  {builtInFiltered.length === 1 ? "skill" : "skills"}
                                </span>
                              </div>
                              <div className="truncate text-[11.5px] text-foreground/80">
                                Included with Bitter AI
                              </div>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-2">
                            {!effectiveBundleExpanded && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPerUserBundleExpanded(true);
                                  bundleCardRef.current?.scrollIntoView({
                                    behavior: prefersReducedMotion ? "auto" : "smooth",
                                    block: "nearest",
                                  });
                                }}
                                className="inline-flex min-h-8 items-center rounded-lg px-2.5 text-xs font-medium text-foreground/85 transition-colors hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                See all
                              </button>
                            )}
                            <ToggleSwitch
                              checked={masterChecked}
                              indeterminate={masterMixed}
                              onChange={(next) => void handleToggleBuiltInBundle(next)}
                              label="Toggle Bitter Built-in skills"
                            />
                          </div>
                        </div>

                        {!effectiveBundleExpanded && (
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-border bg-background/35 px-4 py-2.5">
                            {builtInFiltered.slice(0, 3).map((skill) => (
                              <span
                                key={skill.id}
                                className="rounded-md border border-border bg-secondary/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90"
                              >
                                {skill.name}
                              </span>
                            ))}
                            {builtInFiltered.length > 3 && (
                              <span className="px-1 text-[11px] font-medium text-foreground/80">
                                +{builtInFiltered.length - 3} more
                              </span>
                            )}
                          </div>
                        )}

                        <AnimatePresence initial={false}>
                          {effectiveBundleExpanded && (
                            <motion.div
                              id={bundleRegionId}
                              initial={
                                prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }
                              }
                              animate={
                                prefersReducedMotion
                                  ? { opacity: 1 }
                                  : { opacity: 1, height: "auto" }
                              }
                              exit={
                                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }
                              }
                              transition={{
                                duration: prefersReducedMotion ? 0 : 0.18,
                                ease: "easeOut",
                              }}
                              className="overflow-hidden border-t border-border bg-background/40 p-3"
                            >
                              <div className="grid gap-2.5 sm:grid-cols-2">
                                {builtInFiltered.map((skill) => (
                                  <SkillCard
                                    key={skill.id}
                                    skill={skill}
                                    hideSourceBadge
                                    hideDelete
                                    onView={() => setViewingSkill(skill)}
                                    onDelete={() => {}}
                                    onToggle={(next) => void handleToggleSkill(skill, next)}
                                  />
                                ))}
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    )}

                    {/* User-installed Bitter AI & Workspace Skills */}
                    {userOwnSkills.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h2 className="text-xs font-medium text-foreground/80">
                            Installed ({userOwnSkills.length})
                          </h2>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {userOwnSkills.map((skill) => (
                            <SkillCard
                              key={skill.id}
                              skill={skill}
                              onView={() => setViewingSkill(skill)}
                              onDelete={() => void handleDeleteSkill(skill)}
                              onToggle={(next) => void handleToggleSkill(skill, next)}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Detected on PC */}
                    {groupedExternalSkills.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h2 className="text-xs font-medium text-foreground/80">
                            Detected on PC ({externalFilteredCount})
                          </h2>
                          <button
                            type="button"
                            onClick={() => {
                              const allOpen = groupedExternalSkills.every(
                                (g) => expandedGroups[g.label]
                              );
                              const next: Record<string, boolean> = {};
                              for (const g of groupedExternalSkills) {
                                next[g.label] = !allOpen;
                              }
                              setExpandedGroups(next);
                            }}
                            className="min-h-8 rounded px-2 text-xs text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {groupedExternalSkills.every((g) => expandedGroups[g.label])
                              ? "Collapse all"
                              : "Expand all"}
                          </button>
                        </div>

                        <div className="space-y-2">
                          {groupedExternalSkills.map((group) => {
                            const isOpen = hasSearchQuery || Boolean(expandedGroups[group.label]);
                            return (
                              <div
                                key={group.label}
                                className="overflow-hidden rounded-xl border border-border bg-card"
                              >
                                <button
                                  type="button"
                                  aria-expanded={isOpen}
                                  onClick={() =>
                                    setExpandedGroups((prev) => ({
                                      ...prev,
                                      [group.label]: !Boolean(expandedGroups[group.label]),
                                    }))
                                  }
                                  className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-secondary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    {isOpen ? (
                                      <ChevronDown className="size-3.5 shrink-0 text-foreground/75" />
                                    ) : (
                                      <ChevronRight className="size-3.5 shrink-0 text-foreground/75" />
                                    )}
                                    <BrandAvatar
                                      src={group.avatarUrl}
                                      name={group.label}
                                      size="sm"
                                    />
                                    <span className="truncate text-[13px] font-medium text-foreground">
                                      {group.label}
                                    </span>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-2">
                                    <span className="font-mono text-[11px] tabular-nums text-foreground/80">
                                      {group.enabledCount}/{group.items.length} active
                                    </span>
                                  </div>
                                </button>

                                <AnimatePresence initial={false}>
                                  {isOpen && (
                                    <motion.div
                                      initial={
                                        prefersReducedMotion
                                          ? { opacity: 1 }
                                          : { opacity: 0, height: 0 }
                                      }
                                      animate={
                                        prefersReducedMotion
                                          ? { opacity: 1 }
                                          : { opacity: 1, height: "auto" }
                                      }
                                      exit={
                                        prefersReducedMotion
                                          ? { opacity: 0 }
                                          : { opacity: 0, height: 0 }
                                      }
                                      transition={{
                                        duration: prefersReducedMotion ? 0 : 0.18,
                                        ease: "easeOut",
                                      }}
                                      className="overflow-hidden border-t border-border bg-background/40 p-3"
                                    >
                                      <div className="grid gap-2.5 sm:grid-cols-2">
                                        {group.items.map((skill) => (
                                          <SkillCard
                                            key={skill.id}
                                            skill={skill}
                                            onView={() => setViewingSkill(skill)}
                                            onDelete={() => void handleDeleteSkill(skill)}
                                            onToggle={(next) =>
                                              void handleToggleSkill(skill, next)
                                            }
                                          />
                                        ))}
                                      </div>
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            ) : activeTab === "mcp" ? (
              <motion.div
                key="tab-mcp"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="mt-4 space-y-5"
              >
                {/* Bitter AI's Own Built-in MCP Server Card */}
                {selfServer && (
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
                          onClick={() => setShowSelfConfig((v) => !v)}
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
                )}

                {/* Connected & Configured MCP Servers */}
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
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            setMarketKind("mcp");
                            setActiveTab("marketplace");
                          }}
                        >
                          <Store className="size-3.5" />
                          <span>Browse MCP Marketplace</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openAddMcpDialog()}
                        >
                          <Plus className="size-3.5" />
                          <span>Add Custom MCP</span>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
                      {filteredServers.map((srv) => {
                        const st = statuses[srv.id];
                        const isTesting = testingId === srv.id;
                        const expanded = Boolean(expandedServerIds[srv.id]);
                        const targetText =
                          srv.transport === "http"
                            ? srv.url || ""
                            : [srv.command, ...(srv.args || [])].filter(Boolean).join(" ");

                        return (
                          <div key={srv.id} className="transition-colors hover:bg-secondary/20">
                            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                <BrandAvatar src={srv.avatarUrl} name={srv.name} size="md" />
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedServerIds((prev) => ({
                                          ...prev,
                                          [srv.id]: !prev[srv.id],
                                        }))
                                      }
                                      className="inline-flex items-center gap-1 text-left"
                                    >
                                      {expanded ? (
                                        <ChevronDown className="size-3.5 text-muted-foreground" />
                                      ) : (
                                        <ChevronRight className="size-3.5 text-muted-foreground" />
                                      )}
                                      <span className="text-[13px] font-medium text-foreground">
                                        {srv.name}
                                      </span>
                                    </button>

                                    <Badge
                                      variant="outline"
                                      className="h-5 gap-1 px-1.5 font-mono text-[10px] uppercase"
                                    >
                                      {srv.transport === "http" ? (
                                        <Globe className="size-2.5" />
                                      ) : (
                                        <TerminalIcon className="size-2.5" />
                                      )}
                                      {srv.transport}
                                    </Badge>

                                    {st ? (
                                      st.ok ? (
                                        <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[10px] text-foreground">
                                          <span className="size-1.5 rounded-full bg-positive" />
                                          {st.tools.length} tool{st.tools.length === 1 ? "" : "s"} · {st.latencyMs}ms
                                        </span>
                                      ) : (
                                        <span
                                          title={st.error}
                                          className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive"
                                        >
                                          Error
                                        </span>
                                      )
                                    ) : (
                                      <span className="text-[11px] text-muted-foreground">
                                        {srv.enabled ? "Ready · click Test" : "Disabled"}
                                      </span>
                                    )}
                                  </div>

                                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                                    {targetText}
                                  </p>

                                  {st && !st.ok && st.error && (
                                    <p className="text-[11px] text-destructive">{st.error}</p>
                                  )}
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  disabled={isTesting}
                                  onClick={() => handleTestMcp(srv)}
                                  className="h-7 gap-1 px-2 text-xs"
                                >
                                  {isTesting ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Wrench className="size-3" />
                                  )}
                                  <span>Test</span>
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Edit ${srv.name}`}
                                  onClick={() => openAddMcpDialog(srv)}
                                  className="text-muted-foreground hover:text-foreground"
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Delete ${srv.name}`}
                                  onClick={() => handleDeleteMcp(srv)}
                                  className="text-muted-foreground hover:text-destructive"
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                                <ToggleSwitch
                                  checked={srv.enabled}
                                  onChange={(next) => handleToggleMcp(srv, next)}
                                  label={`Toggle ${srv.name}`}
                                />
                              </div>
                            </div>

                            <AnimatePresence initial={false}>
                              {expanded && (
                                <motion.div
                                  {...presets.collapse}
                                  className="overflow-hidden border-t border-border bg-background/50 px-4 py-3"
                                >
                                  {st?.ok && st.tools.length > 0 ? (
                                    <div className="space-y-2">
                                      <div className="text-[11px] font-medium text-muted-foreground">
                                        Available MCP Tools ({st.tools.length})
                                      </div>
                                      <div className="grid gap-1.5 sm:grid-cols-2">
                                        {st.tools.map((tool) => (
                                          <div
                                            key={tool.name}
                                            className="rounded-lg border border-border bg-card px-2.5 py-2"
                                          >
                                            <div className="truncate font-mono text-[11px] font-medium text-foreground">
                                              {tool.name}
                                            </div>
                                            <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                                              {tool.description}
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ) : (
                                    <p className="text-xs text-muted-foreground">
                                      Click <strong>Test</strong> to connect and list tools exposed by this MCP server.
                                    </p>
                                  )}
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Quick-Add Popular MCP Server Presets */}
                {mcpPresets.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-medium text-muted-foreground">
                        Quick-Add Popular MCP Presets
                      </h2>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => openAddMcpDialog()}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        <Plus className="size-3" />
                        <span>Custom HTTP / Stdio</span>
                      </Button>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {mcpPresets.slice(0, 12).map((preset) => {
                        const alreadyAdded = servers.some(
                          (s) =>
                            s.id === preset.id ||
                            s.name.toLowerCase() === preset.name.toLowerCase()
                        );
                        const isAdding = installingPresetId === preset.id;
                        return (
                          <div
                            key={preset.id}
                            className="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3 transition-colors hover:border-control-border-hover hover:bg-secondary/20"
                          >
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-[13px] font-medium text-foreground">
                                  {preset.name}
                                </span>
                                <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[9.5px]">
                                  {preset.category}
                                </Badge>
                              </div>
                              <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                                {preset.description}
                              </p>
                              {preset.requiresSetupNote && (
                                <p className="font-mono text-[10px] text-text-secondary">
                                  Setup: {preset.requiresSetupNote}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-between border-t border-border pt-2">
                              <span className="font-mono text-[10px] uppercase text-muted-foreground">
                                {preset.transport}
                              </span>
                              {alreadyAdded ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-positive">
                                  <Check className="size-3" />
                                  <span>Added</span>
                                </span>
                              ) : (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="secondary"
                                  disabled={isAdding}
                                  onClick={() => void handleQuickAddPreset(preset)}
                                  className="h-6 gap-1 px-2 text-[11px]"
                                >
                                  {isAdding ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Plus className="size-3" />
                                  )}
                                  <span>{preset.requiresSetupNote ? "Configure" : "Add & Test"}</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Auto-Detected MCP Servers from Other Agents on this PC */}
                {unimportedDiscovered.length > 0 && (() => {
                  const isWorkspaceMcp = (src: string) => src.toLowerCase().includes("workspace");
                  const trustedLocalDiscovered = unimportedDiscovered.filter(
                    (d) => !isWorkspaceMcp(d.sourceAgent)
                  );
                  return (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Detected from Other Agents on this PC ({unimportedDiscovered.length})
                        </h2>
                        {trustedLocalDiscovered.length > 0 && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() =>
                              handleImportDiscovered(trustedLocalDiscovered.map((d) => d.id))
                            }
                            className="h-7 gap-1 px-2.5 text-xs"
                          >
                            <Download className="size-3" />
                            <span>Import local ({trustedLocalDiscovered.length})</span>
                          </Button>
                        )}
                      </div>

                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {unimportedDiscovered.map((d) => {
                          const fromWorkspace = isWorkspaceMcp(d.sourceAgent);
                          return (
                            <div
                              key={`${d.sourceAgent}-${d.id}`}
                              className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-control-border-hover hover:bg-secondary/20"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                <BrandAvatar src={d.avatarUrl} name={d.name} size="md" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-[13px] font-medium text-foreground">
                                      {d.name}
                                    </span>
                                    <Badge variant="outline" className="h-4 px-1.5 text-[9.5px]">
                                      {d.sourceAgent}
                                    </Badge>
                                    {fromWorkspace && (
                                      <Badge
                                        variant="outline"
                                        className="h-4 border-amber-500/40 px-1.5 text-[9.5px] text-amber-500"
                                      >
                                        Review command
                                      </Badge>
                                    )}
                                  </div>
                                  <p className="mt-1 break-all font-mono text-[10.5px] text-muted-foreground">
                                    {d.transport === "http"
                                      ? d.url
                                      : [d.command, ...(d.args || [])].filter(Boolean).join(" ")}
                                  </p>
                                </div>
                              </div>

                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => handleImportDiscovered([d.id])}
                                className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                              >
                                <Download className="size-3" />
                                <span>Import</span>
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </motion.div>
            ) : (
              /* MARKETPLACE TAB (Hybrid Curated DevTools + Live GitHub Trending for Skills & MCP) */
              <motion.div
                key="tab-marketplace"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springs.smooth}
                className="mt-5 space-y-5"
              >
                {/* Marketplace Sub-Header: Kind Switcher + Live GitHub Search */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
                    {(
                      [
                        { id: "skills", label: "Skills", icon: Sparkles },
                        { id: "mcp", label: "MCP Servers", icon: Plug },
                      ] as const
                    ).map((k) => {
                      const active = marketKind === k.id;
                      const Icon = k.icon;
                      return (
                        <button
                          key={k.id}
                          type="button"
                          onClick={() => setMarketKind(k.id)}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                            active
                              ? "bg-secondary font-medium text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <Icon className="size-3.5" />
                          <span>{k.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 transition-colors focus-within:border-foreground/28">
                    <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
                    <input
                      data-bare-focus="true"
                      value={marketQuery}
                      onChange={(e) => setMarketQuery(e.target.value)}
                      placeholder={
                        marketKind === "skills"
                          ? "Search DevTools skills or trending GitHub SKILL.md repos..."
                          : "Search DevTools MCP servers or trending GitHub MCP repos..."
                      }
                      className="h-full w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground"
                    />
                    {marketQuery && (
                      <button
                        type="button"
                        onClick={() => setMarketQuery("")}
                        className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {marketKind === "skills" ? (
                  <div className="space-y-6">
                    {/* Curated DevTools Skills */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Featured DevTools Skills ({curatedSkills.length})
                        </h2>
                        <span className="text-[11px] text-muted-foreground">
                          Verified 1-click install from official GitHub repositories
                        </span>
                      </div>

                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {curatedSkills.map((item) => {
                          const installed = isSkillInstalled(item);
                          const isInstalling = installingMarketId === item.id;
                          return (
                            <div
                              key={item.id}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover"
                            >
                              <div className="flex items-start gap-2.5">
                                <BrandAvatar src={item.avatarUrl} name={item.owner} size="md" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-[13px] font-medium text-foreground">
                                      {item.name}
                                    </span>
                                    <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
                                      {item.category}
                                    </Badge>
                                  </div>
                                  <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                                    {item.repo}
                                  </p>
                                  <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
                                    {item.description}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                                <a
                                  href={item.repoUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                                >
                                  <ExternalLink className="size-3" />
                                  <span>GitHub</span>
                                </a>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={installed ? "secondary" : "default"}
                                  disabled={isInstalling}
                                  onClick={() =>
                                    void handleInstallGithubUrlDirect(item.installUrl, item.id)
                                  }
                                  className="h-7 gap-1 px-2.5 text-xs"
                                >
                                  {isInstalling ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : installed ? (
                                    <Check className="size-3" />
                                  ) : (
                                    <Download className="size-3" />
                                  )}
                                  <span>{installed ? "Reinstall" : "Install"}</span>
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Live Trending Skills on GitHub */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Trending Skills on GitHub
                        </h2>
                        {marketLoading && (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Loader2 className="size-3 animate-spin" />
                            Searching GitHub...
                          </span>
                        )}
                      </div>

                      {!marketLoading && trendingSkills.length === 0 ? (
                        <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-xs text-muted-foreground">
                          No GitHub trending skills matched your search right now.
                        </div>
                      ) : (
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {trendingSkills.map((item) => {
                            const isInstalling = installingMarketId === item.id;
                            return (
                              <div
                                key={item.id}
                                className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover"
                              >
                                <div className="flex items-start gap-2.5">
                                  <BrandAvatar src={item.avatarUrl} name={item.owner} size="md" />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="truncate text-[13px] font-medium text-foreground">
                                        {item.name}
                                      </span>
                                      {item.stars ? (
                                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] text-muted-foreground">
                                          <Star className="size-3" />
                                          {formatStars(item.stars)}
                                        </span>
                                      ) : null}
                                    </div>
                                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                                      {item.repo}
                                    </p>
                                    <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
                                      {item.description}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                                  <a
                                    href={item.repoUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                                  >
                                    <ExternalLink className="size-3" />
                                    <span>View repo</span>
                                  </a>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    disabled={isInstalling}
                                    onClick={() =>
                                      void handleInstallGithubUrlDirect(item.installUrl, item.id)
                                    }
                                    className="h-7 gap-1 px-2.5 text-xs"
                                  >
                                    {isInstalling ? (
                                      <Loader2 className="size-3 animate-spin" />
                                    ) : (
                                      <Download className="size-3" />
                                    )}
                                    <span>Install</span>
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* MARKETPLACE MCP SERVERS */
                  <div className="space-y-6">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Featured DevTools MCP Servers ({curatedMcps.length})
                        </h2>
                        <span className="text-[11px] text-muted-foreground">
                          Standard MCP servers ready to connect in 1 click
                        </span>
                      </div>

                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {curatedMcps.map((preset) => {
                          const alreadyAdded = servers.some((s) => s.id === preset.id);
                          return (
                            <div
                              key={preset.id}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover"
                            >
                              <div className="flex items-start gap-2.5">
                                <BrandAvatar src={preset.avatarUrl} name={preset.name} size="md" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-[13px] font-medium text-foreground">
                                      {preset.name}
                                    </span>
                                    <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
                                      {preset.category}
                                    </Badge>
                                  </div>
                                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
                                    {preset.description}
                                  </p>
                                  {preset.requiresSetupNote && (
                                    <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                                      {preset.requiresSetupNote}
                                    </p>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                                <span className="font-mono text-[10px] uppercase text-muted-foreground">
                                  {preset.transport}
                                </span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={alreadyAdded ? "secondary" : "default"}
                                  onClick={() => openAddMcpDialog(preset)}
                                  className="h-7 gap-1 px-2.5 text-xs"
                                >
                                  {alreadyAdded ? (
                                    <>
                                      <Check className="size-3" />
                                      <span>Connected</span>
                                    </>
                                  ) : (
                                    <>
                                      <Plus className="size-3" />
                                      <span>Connect</span>
                                    </>
                                  )}
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Live Trending MCP Servers on GitHub */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Trending MCP Servers on GitHub
                        </h2>
                        {marketLoading && (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Loader2 className="size-3 animate-spin" />
                            Searching GitHub...
                          </span>
                        )}
                      </div>

                      {!marketLoading && trendingMcps.length === 0 ? (
                        <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-xs text-muted-foreground">
                          No trending GitHub MCP servers matched your search right now.
                        </div>
                      ) : (
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {trendingMcps.map((item) => (
                            <div
                              key={`${item.owner}-${item.id}`}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover"
                            >
                              <div className="flex items-start gap-2.5">
                                <BrandAvatar src={item.avatarUrl} name={item.owner} size="md" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-[13px] font-medium text-foreground">
                                      {item.name}
                                    </span>
                                    {item.stars ? (
                                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] text-muted-foreground">
                                        <Star className="size-3" />
                                        {formatStars(item.stars)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                                    {item.owner}/{item.name}
                                  </p>
                                  <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
                                    {item.description}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                                {item.repoUrl ? (
                                  <a
                                    href={item.repoUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                                  >
                                    <ExternalLink className="size-3" />
                                    <span>View repo</span>
                                  </a>
                                ) : (
                                  <span />
                                )}
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => openAddMcpDialog(item)}
                                  className="h-7 gap-1 px-2.5 text-xs"
                                >
                                  <Plus className="size-3" />
                                  <span>Configure</span>
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </SmoothScrollArea>

      {/* Dialog: Install Skill from GitHub */}
      <Dialog open={githubDialogOpen} onOpenChange={setGithubDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Install Skill from GitHub</DialogTitle>
            <DialogDescription>
              Paste a GitHub repository URL, subfolder URL, raw SKILL.md URL, or owner/repo shorthand.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleInstallGithub} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="gh-skill-url" className="text-xs">
                GitHub URL or owner/repo
              </Label>
              <Input
                id="gh-skill-url"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="GitHub or SKILL.md URL"
                autoFocus
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Install location</Label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: "global", title: "Global", desc: "~/.bitter-ai/skills" },
                    { id: "workspace", title: "Workspace", desc: ".bitter/skills" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setGithubScope(opt.id)}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors",
                      githubScope === opt.id
                        ? "border-foreground/40 bg-secondary"
                        : "border-border bg-card hover:bg-secondary/40"
                    )}
                  >
                    <div className="text-xs font-medium text-foreground">{opt.title}</div>
                    <div className="font-mono text-[10px] text-muted-foreground">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setGithubDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!githubUrl.trim() || installingGithub}>
                {installingGithub && <Loader2 className="size-3.5 animate-spin" />}
                <span>Install skill</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: Create Manual Skill */}
      <Dialog open={createSkillOpen} onOpenChange={setCreateSkillOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Custom Skill</DialogTitle>
            <DialogDescription>
              Define reusable instructions (`SKILL.md`) that Bitter AI will follow automatically.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSkill} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="skill-name" className="text-xs">
                Skill name
              </Label>
              <Input
                id="skill-name"
                value={newSkillName}
                onChange={(e) => setNewSkillName(e.target.value)}
                placeholder="Name"
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="skill-desc" className="text-xs">
                Description
              </Label>
              <Input
                id="skill-desc"
                value={newSkillDesc}
                onChange={(e) => setNewSkillDesc(e.target.value)}
                placeholder="Description"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="skill-body" className="text-xs">
                Instructions
              </Label>
              <textarea
                id="skill-body"
                rows={7}
                value={newSkillBody}
                onChange={(e) => setNewSkillBody(e.target.value)}
                placeholder="Instructions..."
                className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2">
              <Label className="text-xs text-muted-foreground">Scope:</Label>
              {(["global", "workspace"] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setNewSkillScope(sc)}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-xs capitalize",
                    newSkillScope === sc
                      ? "border-foreground/40 bg-secondary text-foreground"
                      : "border-border text-muted-foreground"
                  )}
                >
                  {sc}
                </button>
              ))}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateSkillOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!newSkillName.trim() || !newSkillBody.trim() || creatingSkill}
              >
                {creatingSkill && <Loader2 className="size-3.5 animate-spin" />}
                <span>Save skill</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: View Skill SKILL.md */}
      <Dialog
        open={Boolean(viewingSkill)}
        onOpenChange={(open) => {
          if (!open) setViewingSkill(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5">
              {viewingSkill && (
                <BrandAvatar
                  src={viewingSkill.avatarUrl}
                  name={viewingSkill.name}
                  size="sm"
                />
              )}
              <span>{viewingSkill?.name}</span>
              {viewingSkill && (
                <Badge variant="outline" className="font-mono text-[10px]">
                  {viewingSkill.sourceLabel}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="truncate font-mono text-[11px]">
              {viewingSkill?.filePath}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[420px] overflow-auto rounded-xl border border-border bg-background/70 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
            {viewingSkill?.content}
          </pre>
          <DialogFooter>
            {viewingSkill && (
              <CopyButton
                value={viewingSkill.content}
                variant="outline"
                size="sm"
                copyLabel="Copy SKILL.md"
                copiedLabel="Copied"
                successTone="neutral"
              >
                Copy SKILL.md
              </CopyButton>
            )}
            <Button type="button" onClick={() => setViewingSkill(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Add / Edit MCP Server */}
      <Dialog open={mcpDialogOpen} onOpenChange={setMcpDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingMcpId ? "Edit MCP Server" : "Add MCP Server"}
            </DialogTitle>
            <DialogDescription>
              Connect a local stdio MCP command or a remote Streamable HTTP / SSE MCP endpoint.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveMcpServer} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="mcp-name" className="text-xs">
                Server name
              </Label>
              <Input
                id="mcp-name"
                value={mcpName}
                onChange={(e) => setMcpName(e.target.value)}
                placeholder="Server name"
                autoFocus
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Transport</Label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: "stdio", label: "Command (stdio)", icon: TerminalIcon },
                    { id: "http", label: "Remote URL (HTTP/SSE)", icon: Globe },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setMcpTransport(t.id)}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors",
                        mcpTransport === t.id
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

            {mcpTransport === "stdio" ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-cmd" className="text-xs">
                    Command
                  </Label>
                  <Input
                    id="mcp-cmd"
                    value={mcpCommand}
                    onChange={(e) => setMcpCommand(e.target.value)}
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
                    value={mcpArgs}
                    onChange={(e) => setMcpArgs(e.target.value)}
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
                    value={mcpEnvText}
                    onChange={(e) => setMcpEnvText(e.target.value)}
                    placeholder="KEY=value"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-url" className="text-xs">
                    Endpoint URL
                  </Label>
                  <Input
                    id="mcp-url"
                    value={mcpUrl}
                    onChange={(e) => setMcpUrl(e.target.value)}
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
                    value={mcpHeadersText}
                    onChange={(e) => setMcpHeadersText(e.target.value)}
                    placeholder="Header=Value"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
                  />
                </div>
              </>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setMcpDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!mcpName.trim() || savingMcp}>
                {savingMcp && <Loader2 className="size-3.5 animate-spin" />}
                <span>{editingMcpId ? "Save changes" : "Add server"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: Import Raw mcpServers JSON */}
      <Dialog open={jsonDialogOpen} onOpenChange={setJsonDialogOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Import mcpServers JSON</DialogTitle>
            <DialogDescription>
              Paste standard Claude Desktop, Cursor, or Antigravity `mcpServers` JSON configuration.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleImportJson} className="space-y-3">
            <textarea
              rows={12}
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              placeholder={'{"mcpServers": {}}'}
              className="w-full rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-control-border-hover focus:outline-none"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setJsonDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!jsonDraft.trim() || importingJson}>
                {importingJson && <Loader2 className="size-3.5 animate-spin" />}
                <span>Import servers</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const ExplorePane = React.memo(ExplorePaneImpl);
