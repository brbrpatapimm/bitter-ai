import "server-only";
import { POPULAR_MCP_PRESETS, type PopularMcpPreset } from "@/lib/mcp-store";

export interface MarketplaceSkillItem {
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

export interface MarketplaceMcpItem extends PopularMcpPreset {
  owner: string;
  avatarUrl: string;
  repoUrl?: string;
  stars?: number;
  featured?: boolean;
}

const KNOWN_VENDOR_GITHUB_ORG: Array<[RegExp, string]> = [
  [/vercel/i, "vercel"],
  [/supabase/i, "supabase"],
  [/figma/i, "figma"],
  [/auth0/i, "auth0"],
  [/android|kotlin|compose/i, "android"],
  [/gemini|gcalendar|gdrive|gsheets|google/i, "google"],
  [/anthropic|claude/i, "anthropics"],
  [/openai|gpt/i, "openai"],
  [/shadcn/i, "shadcn-ui"],
  [/playwright|vscode|microsoft/i, "microsoft"],
  [/upstash|context7/i, "upstash"],
  [/modelcontextprotocol|filesystem|memory|sequential-thinking|postgres|sqlite|fetch/i, "modelcontextprotocol"],
  [/github/i, "github"],
  [/notion/i, "makenotion"],
  [/linear/i, "linear"],
  [/brave/i, "brave"],
  [/puppeteer/i, "puppeteer"],
  [/slack/i, "slackapi"],
  [/stripe/i, "stripe"],
  [/cloudflare/i, "cloudflare"],
  [/docker/i, "docker"],
  [/sentry/i, "getsentry"],
  [/tailwind/i, "tailwindlabs"],
  [/nextjs|next\.js/i, "vercel"],
  [/wingo/i, "wingo-ui"],
  [/tabler/i, "tabler"],
  [/mobbin/i, "mobbin"],
  [/rtk/i, "rtk-ai"],
  [/firecrawl/i, "firecrawl"],
  [/prisma/i, "prisma"],
  [/expo/i, "expo"],
  [/graphify/i, "graphify"],
  [/hallmark/i, "hallmark"],
  [/cli-anything|cli-hub|hkuds/i, "HKUDS"],
];

/**
 * Extracts a GitHub avatar URL (`https://github.com/<owner>.png?size=64`)
 * from a GitHub URL, npm package arg, server URL, or known vendor keyword.
 */
export function resolveGitHubAvatarUrl(hints: Array<string | undefined | null>): string | undefined {
  const joined = hints.filter(Boolean).join(" ");

  // 1. Direct GitHub URL or raw.githubusercontent.com URL
  const ghMatch =
    /github\.com\/([a-zA-Z0-9_.-]+)\//i.exec(joined) ||
    /raw\.githubusercontent\.com\/([a-zA-Z0-9_.-]+)\//i.exec(joined);
  if (ghMatch && ghMatch[1] && !["topics", "search", "marketplace"].includes(ghMatch[1].toLowerCase())) {
    return `https://github.com/${ghMatch[1]}.png?size=64`;
  }

  // 2. Scoped npm package (@org/pkg)
  const npmMatch = /@([a-zA-Z0-9_-]+)\/[a-zA-Z0-9_.-]+/.exec(joined);
  if (npmMatch && npmMatch[1]) {
    const scope = npmMatch[1].toLowerCase();
    const mappedScope =
      scope === "playwright" ? "microsoft" : scope === "shadcn" ? "shadcn-ui" : scope;
    return `https://github.com/${mappedScope}.png?size=64`;
  }

  // 3. Known DevTools vendor/plugin mapping
  for (const [re, org] of KNOWN_VENDOR_GITHUB_ORG) {
    if (re.test(joined)) {
      return `https://github.com/${org}.png?size=64`;
    }
  }

  return undefined;
}

export const CURATED_MARKETPLACE_SKILLS: MarketplaceSkillItem[] = [
  {
    id: "vercel-react-best-practices",
    name: "React & Next.js Best Practices",
    owner: "vercel-labs",
    repo: "vercel-labs/agent-skills",
    category: "Frontend",
    description:
      "Vercel's official React and Next.js performance rules — eliminating waterfalls, bundle optimization, RSC, and caching.",
    installUrl:
      "https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices",
    repoUrl: "https://github.com/vercel-labs/agent-skills",
    avatarUrl: "https://github.com/vercel-labs.png?size=64",
    featured: true,
  },
  {
    id: "vercel-web-design-guidelines",
    name: "Web Design Guidelines",
    owner: "vercel-labs",
    repo: "vercel-labs/agent-skills",
    category: "Design",
    description:
      "Audit and polish web interfaces against Vercel's production UX, accessibility, layout, and typography standards.",
    installUrl:
      "https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines",
    repoUrl: "https://github.com/vercel-labs/agent-skills",
    avatarUrl: "https://github.com/vercel-labs.png?size=64",
    featured: true,
  },
  {
    id: "anthropic-frontend-design",
    name: "Frontend Design",
    owner: "anthropics",
    repo: "anthropics/skills",
    category: "Design",
    description:
      "Craft distinctive, production-grade frontend interfaces with deliberate typography, motion, and visual craft.",
    installUrl:
      "https://github.com/anthropics/skills/tree/main/skills/frontend-design",
    repoUrl: "https://github.com/anthropics/skills",
    avatarUrl: "https://github.com/anthropics.png?size=64",
    featured: true,
  },
  {
    id: "supabase-postgres-best-practices",
    name: "Supabase Postgres Best Practices",
    owner: "supabase",
    repo: "supabase/agent-skills",
    category: "Database",
    description:
      "Official Postgres schema design, RLS security policies, indexing, migrations, and query performance rules.",
    installUrl:
      "https://github.com/supabase/agent-skills/tree/main/skills/supabase-postgres-best-practices",
    repoUrl: "https://github.com/supabase/agent-skills",
    avatarUrl: "https://github.com/supabase.png?size=64",
    featured: true,
  },
  {
    id: "anthropic-mcp-builder",
    name: "MCP Server Builder",
    owner: "anthropics",
    repo: "anthropics/skills",
    category: "DevTools",
    description:
      "Guide for designing, implementing, and evaluating high-quality Model Context Protocol (MCP) servers.",
    installUrl:
      "https://github.com/anthropics/skills/tree/main/skills/mcp-builder",
    repoUrl: "https://github.com/anthropics/skills",
    avatarUrl: "https://github.com/anthropics.png?size=64",
    featured: true,
  },
  {
    id: "anthropic-webapp-testing",
    name: "Webapp Testing (Playwright)",
    owner: "anthropics",
    repo: "anthropics/skills",
    category: "Testing",
    description:
      "Automated end-to-end testing and visual verification workflows for local web applications using Playwright.",
    installUrl:
      "https://github.com/anthropics/skills/tree/main/skills/webapp-testing",
    repoUrl: "https://github.com/anthropics/skills",
    avatarUrl: "https://github.com/anthropics.png?size=64",
    featured: true,
  },
  {
    id: "anthropic-skill-creator",
    name: "Skill Creator",
    owner: "anthropics",
    repo: "anthropics/skills",
    category: "DevTools",
    description:
      "Author well-structured SKILL.md instruction packages with crisp triggers, references, and workflows.",
    installUrl:
      "https://github.com/anthropics/skills/tree/main/skills/skill-creator",
    repoUrl: "https://github.com/anthropics/skills",
    avatarUrl: "https://github.com/anthropics.png?size=64",
    featured: true,
  },
  {
    id: "bitter-cli-hub",
    name: "Bitter CLI Hub",
    owner: "HKUDS",
    repo: "HKUDS/CLI-Anything",
    category: "Automation",
    description:
      "Bitter CLI Hub — Discover & install JSON-enabled agent-native CLIs for GIMP, Blender, OBS, LibreOffice, Draw.io, Obsidian, Audacity, and more.",
    installUrl:
      "https://github.com/HKUDS/CLI-Anything/tree/main/cli-hub-meta-skill",
    repoUrl: "https://github.com/HKUDS/CLI-Anything",
    avatarUrl: "https://github.com/HKUDS.png?size=64",
    featured: true,
  },
  {
    id: "anthropic-pdf",
    name: "PDF Toolkit",
    owner: "anthropics",
    repo: "anthropics/skills",
    category: "Documents",
    description:
      "Extract text/tables, merge, split, annotate, and generate clean PDF documents programmatically.",
    installUrl: "https://github.com/anthropics/skills/tree/main/skills/pdf",
    repoUrl: "https://github.com/anthropics/skills",
    avatarUrl: "https://github.com/anthropics.png?size=64",
    featured: true,
  },
];

export function getCuratedMarketplaceMcps(): MarketplaceMcpItem[] {
  return POPULAR_MCP_PRESETS.map((p) => {
    const avatarUrl =
      resolveGitHubAvatarUrl([p.id, p.name, p.url, p.command, ...(p.args ?? [])]) ||
      "https://github.com/modelcontextprotocol.png?size=64";
    const ownerMatch = /github\.com\/([^/.]+)\.png/i.exec(avatarUrl);
    return {
      ...p,
      owner: ownerMatch?.[1] || "modelcontextprotocol",
      avatarUrl,
      featured: true,
    };
  });
}

// 5-minute in-memory cache for GitHub Search API calls
interface CacheBox<T> {
  data: T;
  fetchedAt: number;
}
const ghSearchCache = new Map<string, CacheBox<unknown>>();
const GH_CACHE_TTL = 5 * 60_000;

interface GhRepoItem {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  language: string | null;
  owner: {
    login: string;
    avatar_url: string;
  };
}

export async function searchGitHubTrendingSkills(
  query?: string
): Promise<MarketplaceSkillItem[]> {
  const cleanQ = (query || "").trim();
  const cacheKey = `skills:${cleanQ.toLowerCase()}`;
  const hit = ghSearchCache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < GH_CACHE_TTL) {
    return hit.data as MarketplaceSkillItem[];
  }

  const ghQuery = cleanQ
    ? `${cleanQ} agent skills OR SKILL.md in:name,description,readme`
    : `agent skills SKILL.md in:name,description,readme`;

  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(ghQuery)}&sort=stars&order=desc&per_page=10`,
      {
        headers: {
          "User-Agent": "BitterAI-Marketplace/1.0",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(7_000),
        cache: "no-store",
      }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { items?: GhRepoItem[] };
    const items = (json.items ?? []).map((repo) => ({
      id: `gh-skill-${repo.full_name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      name: repo.name,
      owner: repo.owner.login,
      repo: repo.full_name,
      category: repo.language || "GitHub",
      description: repo.description || `GitHub agent skill repository by ${repo.owner.login}`,
      installUrl: repo.html_url,
      repoUrl: repo.html_url,
      avatarUrl: `${repo.owner.avatar_url}&s=64`,
      stars: repo.stargazers_count,
      featured: false,
    }));
    ghSearchCache.set(cacheKey, { data: items, fetchedAt: Date.now() });
    return items;
  } catch {
    return [];
  }
}

export async function searchGitHubTrendingMcps(
  query?: string
): Promise<MarketplaceMcpItem[]> {
  const cleanQ = (query || "").trim();
  const cacheKey = `mcp:${cleanQ.toLowerCase()}`;
  const hit = ghSearchCache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < GH_CACHE_TTL) {
    return hit.data as MarketplaceMcpItem[];
  }

  const ghQuery = cleanQ
    ? `${cleanQ} mcp server modelcontextprotocol in:name,description`
    : `mcp server modelcontextprotocol in:name,description`;

  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(ghQuery)}&sort=stars&order=desc&per_page=10`,
      {
        headers: {
          "User-Agent": "BitterAI-Marketplace/1.0",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(7_000),
        cache: "no-store",
      }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { items?: GhRepoItem[] };
    const items: MarketplaceMcpItem[] = (json.items ?? []).map((repo) => ({
      id: repo.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
      name: repo.name,
      owner: repo.owner.login,
      category: repo.language || "GitHub",
      description: repo.description || `MCP server repository by ${repo.owner.login}`,
      transport: "stdio",
      command: "npx",
      args: ["-y", repo.full_name],
      avatarUrl: `${repo.owner.avatar_url}&s=64`,
      repoUrl: repo.html_url,
      stars: repo.stargazers_count,
      requiresSetupNote: `Check ${repo.full_name} README for exact command/env`,
      featured: false,
    }));
    ghSearchCache.set(cacheKey, { data: items, fetchedAt: Date.now() });
    return items;
  } catch {
    return [];
  }
}
