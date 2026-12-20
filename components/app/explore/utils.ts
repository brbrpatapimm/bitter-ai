import type {
  InstalledSkillClient,
  MarketplaceSkillClient,
  McpServerClient,
  SkillGroup,
  SkillSourceFilter,
} from "./types";

// Session-only per-user expand memory: always starts collapsed on fresh page load.
export const sessionBundleExpandedByUser = new Map<string, boolean>();

export const SKILL_SECONDARY_BUTTON_CLASS =
  "min-h-11 gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium text-foreground shadow-none transition-colors hover:border-control-border-hover hover:bg-secondary/75 hover:text-foreground active:bg-secondary/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export function isBuiltInSkill(skill: InstalledSkillClient): boolean {
  return skill.sourceLabel === "Bitter Built-in" || skill.id.startsWith("bitter:built-in:");
}

export function isWorkspaceMcp(src: string): boolean {
  return src.toLowerCase().includes("workspace");
}

export function parseKeyValueLines(raw: string): Record<string, string> {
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

export function formatKeyValueLines(rec?: Record<string, string>): string {
  if (!rec) return "";
  return Object.entries(rec)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

export function parseArgsString(raw: string): string[] {
  const args: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    args.push(m[1] ?? m[2] ?? m[3]);
  }
  return args;
}

export function formatArgsString(args?: string[]): string {
  if (!args || args.length === 0) return "";
  return args
    .map((a) => (/\s/.test(a) ? `"${a}"` : a))
    .join(" ");
}

export function formatStars(count?: number): string {
  if (!count || count <= 0) return "";
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`;
  return String(count);
}

export function matchesSkillSourceFilter(
  skill: InstalledSkillClient,
  filter: SkillSourceFilter
): boolean {
  const builtIn = isBuiltInSkill(skill);
  if (filter === "builtin") return builtIn;
  if (filter === "bitter") return skill.sourceKind === "bitter" && !builtIn;
  if (filter === "workspace") return skill.sourceKind === "workspace";
  if (filter === "external") return skill.sourceKind === "external";
  return true;
}

export function filterSkillsList(
  skills: InstalledSkillClient[],
  skillFilter: SkillSourceFilter,
  query: string
): InstalledSkillClient[] {
  const q = query.trim().toLowerCase();
  return skills.filter((s) => {
    if (!matchesSkillSourceFilter(s, skillFilter)) return false;
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.sourceLabel.toLowerCase().includes(q)
    );
  });
}

export function groupExternalSkills(filteredSkills: InstalledSkillClient[]): SkillGroup[] {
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
}

export function filterMcpServers(servers: McpServerClient[], query: string): McpServerClient[] {
  const q = query.trim().toLowerCase();
  if (!q) return servers;
  return servers.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      (s.command || "").toLowerCase().includes(q) ||
      (s.url || "").toLowerCase().includes(q)
  );
}

export function isMarketplaceSkillInstalled(
  skills: InstalledSkillClient[],
  item: MarketplaceSkillClient
): boolean {
  const lowerUrl = item.installUrl.toLowerCase();
  const lowerName = item.name.toLowerCase();
  const lowerId = item.id.toLowerCase();
  return skills.some(
    (s) =>
      s.sourceUrl?.toLowerCase() === lowerUrl ||
      s.name.toLowerCase() === lowerName ||
      s.slug.toLowerCase() === lowerId
  );
}

export function deriveSkillsViewModel(
  skills: InstalledSkillClient[],
  builtInAll: InstalledSkillClient[],
  skillFilter: SkillSourceFilter,
  query: string
) {
  const filteredSkills = filterSkillsList(skills, skillFilter, query);
  const builtInFiltered = filteredSkills.filter((s) => isBuiltInSkill(s));
  const userOwnSkills = filteredSkills.filter(
    (s) => !isBuiltInSkill(s) && s.sourceKind !== "external"
  );
  const groupedExternalSkills = groupExternalSkills(filteredSkills);
  const builtInEnabledCount = builtInAll.filter((s) => s.enabled).length;

  return {
    filteredSkills,
    builtInFiltered,
    userOwnSkills,
    groupedExternalSkills,
    masterChecked: builtInAll.length > 0 && builtInEnabledCount === builtInAll.length,
    masterMixed: builtInEnabledCount > 0 && builtInEnabledCount < builtInAll.length,
    enabledSkillsCount: skills.filter((s) => s.enabled).length,
    counts: {
      all: skills.length,
      builtin: builtInAll.length,
      bitter: skills.filter((s) => s.sourceKind === "bitter" && !isBuiltInSkill(s)).length,
      workspace: skills.filter((s) => s.sourceKind === "workspace").length,
      external: skills.filter((s) => s.sourceKind === "external").length,
    },
  };
}
