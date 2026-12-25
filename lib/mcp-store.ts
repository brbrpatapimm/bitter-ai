import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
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

export interface DiscoveredMcpServer {
  id: string;
  name: string;
  transport: McpTransport;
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

export interface PopularMcpPreset {
  id: string;
  name: string;
  category: string;
  description: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  requiresSetupNote?: string;
}

export const POPULAR_MCP_PRESETS: PopularMcpPreset[] = [
  {
    id: "windows-mcp",
    name: "Windows-MCP (Desktop)",
    category: "Desktop",
    description: "Control Windows 10/11 apps, UI Automation trees, clicking, typing, and window workflows via CursorTouch Windows-MCP.",
    transport: "stdio",
    command: "uvx",
    args: ["windows-mcp"],
  },
  {
    id: "serena",
    name: "Serena LSP (Code Intel)",
    category: "Dev",
    description: "IDE-grade Language Server Protocol (LSP) symbol search, definitions, references, and safe multi-file refactoring across 30+ languages.",
    transport: "stdio",
    command: "uvx",
    args: ["--from", "git+https://github.com/oraios/serena", "serena", "start-mcp-server"],
  },
  {
    id: "playwright",
    name: "Playwright Browser",
    category: "Browser",
    description: "Official Microsoft browser automation: navigate, click via accessibility tree, fill forms, screenshot, and test live web apps.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
  },
  {
    id: "context7",
    name: "Context7 Docs",
    category: "Docs",
    description: "Pull up-to-date library & framework documentation directly into prompts.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@upstash/context7-mcp@latest"],
  },
  {
    id: "filesystem",
    name: "Filesystem",
    category: "Core",
    description: "Read, write, search, and manage local files & folders via official MCP Filesystem server.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", os.homedir()],
  },
  {
    id: "fetch",
    name: "Fetch",
    category: "Web",
    description: "Fetch web pages and convert HTML to clean Markdown for AI agents.",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
  },
  {
    id: "github",
    name: "GitHub",
    category: "Dev",
    description: "Manage repos, issues, pull requests, branches, and code search on GitHub.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: "" },
    requiresSetupNote: "Add GITHUB_PERSONAL_ACCESS_TOKEN",
  },
  {
    id: "memory",
    name: "Memory Graph",
    category: "Core",
    description: "Persistent knowledge graph memory across conversations.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    category: "Reasoning",
    description: "Structured step-by-step reasoning and hypothesis verification tool.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
  },
  {
    id: "tabler",
    name: "Tabler Icons & UI",
    category: "UI",
    description: "5,000+ Tabler icons (SVG/React), UI components, page layouts, and official Tabler docs.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "tabler-mcp-server"],
  },
  {
    id: "shadcn",
    name: "shadcn/ui",
    category: "UI",
    description: "Search, inspect, and install shadcn/ui registry components and blocks.",
    transport: "stdio",
    command: "npx",
    args: ["shadcn@latest", "mcp"],
  },
  {
    id: "supabase",
    name: "Supabase",
    category: "Database",
    description: "Query Postgres, manage migrations, edge functions, and Supabase projects.",
    transport: "http",
    url: "https://mcp.supabase.com/mcp",
    requiresSetupNote: "Add Authorization header or OAuth if required",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    category: "Database",
    description: "Read-only schema inspection and SQL querying on any PostgreSQL database.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/mydb"],
    requiresSetupNote: "Replace connection string in args",
  },
  {
    id: "sqlite",
    name: "SQLite",
    category: "Database",
    description: "Query and inspect local SQLite database files.",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "./database.db"],
  },
  {
    id: "brave-search",
    name: "Brave Search",
    category: "Web",
    description: "Web and local search powered by the Brave Search API.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-brave-search"],
    env: { BRAVE_API_KEY: "" },
    requiresSetupNote: "Add BRAVE_API_KEY",
  },
  {
    id: "puppeteer",
    name: "Puppeteer",
    category: "Browser",
    description: "Headless Chrome automation and screenshots via Puppeteer.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-puppeteer"],
  },
  {
    id: "figma",
    name: "Figma",
    category: "Design",
    description: "Inspect Figma designs, variables, screenshots, and Code Connect.",
    transport: "http",
    url: "https://mcp.figma.com/mcp",
    requiresSetupNote: "Requires Figma MCP authentication",
  },
  {
    id: "notion",
    name: "Notion",
    category: "Productivity",
    description: "Search, read, and update Notion pages and databases.",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
  },
  {
    id: "linear",
    name: "Linear",
    category: "Productivity",
    description: "Track and manage Linear issues, projects, and cycles.",
    transport: "http",
    url: "https://mcp.linear.app/mcp",
  },
];

export function getBitterDataDir(): string {
  const override = process.env.BITTER_DATA_DIR?.trim();
  const dir = override ? path.resolve(override) : path.join(os.homedir(), ".bitter-ai");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getMcpStorePath(): string {
  return path.join(getBitterDataDir(), "mcp-servers.json");
}

export function slugifyMcpId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || `mcp-${Date.now()}`;
}

export function readMcpServers(): McpServerConfig[] {
  const filePath = getMcpStorePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = readJsonFileSync<{ servers?: McpServerConfig[] }>(filePath);
    return Array.isArray(raw.servers) ? raw.servers : [];
  } catch {
    return [];
  }
}

export function writeMcpServers(servers: McpServerConfig[]): void {
  writeFileAtomicSync(getMcpStorePath(), JSON.stringify({ version: 1, servers }, null, 2));
}

export function upsertMcpServer(server: McpServerConfig): McpServerConfig[] {
  const list = readMcpServers();
  const idx = list.findIndex((s) => s.id === server.id);
  if (idx >= 0) {
    list[idx] = server;
  } else {
    list.push(server);
  }
  writeMcpServers(list);
  return list;
}

export function toggleMcpServer(id: string, enabled: boolean): McpServerConfig[] {
  const list = readMcpServers();
  const next = list.map((s) => (s.id === id ? { ...s, enabled } : s));
  writeMcpServers(next);
  return next;
}

export function deleteMcpServer(id: string): McpServerConfig[] {
  const next = readMcpServers().filter((s) => s.id !== id);
  writeMcpServers(next);
  return next;
}

function normalizeRawServerEntry(
  rawId: string,
  entry: unknown,
  source: "bitter" | "imported",
  importedFrom?: string
): McpServerConfig | null {
  if (!entry || typeof entry !== "object") return null;
  const rec = entry as Record<string, unknown>;
  const id = slugifyMcpId(rawId);
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : rawId;
  const urlVal =
    typeof rec.url === "string"
      ? rec.url.trim()
      : typeof rec.serverUrl === "string"
      ? rec.serverUrl.trim()
      : typeof rec.httpUrl === "string"
      ? rec.httpUrl.trim()
      : "";
  const commandVal = typeof rec.command === "string" ? rec.command.trim() : "";

  if (!urlVal && !commandVal) return null;

  const args = Array.isArray(rec.args)
    ? rec.args.map((a) => String(a))
    : undefined;

  const env: Record<string, string> | undefined =
    rec.env && typeof rec.env === "object"
      ? Object.fromEntries(
          Object.entries(rec.env as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")])
        )
      : undefined;

  const headers: Record<string, string> | undefined =
    rec.headers && typeof rec.headers === "object"
      ? Object.fromEntries(
          Object.entries(rec.headers as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")])
        )
      : undefined;

  const enabled =
    typeof rec.disabled === "boolean"
      ? !rec.disabled
      : typeof rec.enabled === "boolean"
      ? rec.enabled
      : true;

  return {
    id,
    name,
    transport: urlVal && !commandVal ? "http" : "stdio",
    ...(commandVal ? { command: commandVal } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    ...(urlVal ? { url: urlVal } : {}),
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
    enabled,
    source,
    ...(importedFrom ? { importedFrom } : {}),
    ...(typeof rec.description === "string" ? { description: rec.description } : {}),
  };
}

/**
 * Parses standard Claude/Cursor/Antigravity `mcpServers` JSON format.
 */
export function parseMcpServersJson(
  rawText: string,
  importedFrom?: string
): McpServerConfig[] {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const mapObj =
    (parsed.mcpServers && typeof parsed.mcpServers === "object"
      ? (parsed.mcpServers as Record<string, unknown>)
      : null) ||
    (parsed.servers && typeof parsed.servers === "object"
      ? (parsed.servers as Record<string, unknown>)
      : null) ||
    parsed;

  const results: McpServerConfig[] = [];
  for (const [key, value] of Object.entries(mapObj)) {
    const normalized = normalizeRawServerEntry(
      key,
      value,
      importedFrom ? "imported" : "bitter",
      importedFrom
    );
    if (normalized) results.push(normalized);
  }
  return results;
}

export function exportMcpServersAsJson(servers: McpServerConfig[]): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const s of servers) {
    if (s.transport === "http") {
      mcpServers[s.id] = {
        url: s.url || "",
        ...(s.headers && Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}),
        ...(s.enabled ? {} : { disabled: true }),
      };
    } else {
      mcpServers[s.id] = {
        command: s.command || "",
        ...(s.args && s.args.length > 0 ? { args: s.args } : {}),
        ...(s.env && Object.keys(s.env).length > 0 ? { env: s.env } : {}),
        ...(s.enabled ? {} : { disabled: true }),
      };
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

function getExternalMcpConfigCandidates(workspaceCwd?: string): Array<{
  agent: string;
  filePath: string;
}> {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const candidates: Array<{ agent: string; filePath: string }> = [
    { agent: "Antigravity / Gemini", filePath: path.join(home, ".gemini", "config", "mcp_config.json") },
    { agent: "Antigravity", filePath: path.join(home, ".gemini", "antigravity", "mcp_config.json") },
    { agent: "Gemini CLI", filePath: path.join(home, ".gemini", "settings.json") },
    { agent: "Claude Code", filePath: path.join(home, ".claude.json") },
    { agent: "Claude Code", filePath: path.join(home, ".claude", "settings.json") },
    { agent: "Claude Desktop", filePath: path.join(appData, "Claude", "claude_desktop_config.json") },
    { agent: "Cursor", filePath: path.join(home, ".cursor", "mcp.json") },
    { agent: "Windsurf", filePath: path.join(home, ".codeium", "windsurf", "mcp_config.json") },
  ];

  if (workspaceCwd && fs.existsSync(workspaceCwd)) {
    candidates.push(
      { agent: "Workspace (.mcp.json)", filePath: path.join(workspaceCwd, ".mcp.json") },
      { agent: "Workspace (.cursor)", filePath: path.join(workspaceCwd, ".cursor", "mcp.json") }
    );
  }

  return candidates;
}

export function discoverExternalMcpServers(workspaceCwd?: string): {
  discovered: DiscoveredMcpServer[];
  fullConfigs: Map<string, McpServerConfig>;
} {
  const existingIds = new Set(readMcpServers().map((s) => s.id));
  const discovered: DiscoveredMcpServer[] = [];
  const fullConfigs = new Map<string, McpServerConfig>();
  const seenKey = new Set<string>();

  for (const cand of getExternalMcpConfigCandidates(workspaceCwd)) {
    if (!fs.existsSync(cand.filePath)) continue;
    try {
      const rawText = fs.readFileSync(cand.filePath, "utf8");
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const serversObj =
        (parsed.mcpServers && typeof parsed.mcpServers === "object"
          ? (parsed.mcpServers as Record<string, unknown>)
          : null) ||
        (parsed.servers && typeof parsed.servers === "object"
          ? (parsed.servers as Record<string, unknown>)
          : null);
      if (!serversObj) continue;

      for (const [name, entry] of Object.entries(serversObj)) {
        const cfg = normalizeRawServerEntry(name, entry, "imported", cand.agent);
        if (!cfg) continue;
        // Skip Bitter AI self-entry if user already connected another agent to Bitter AI
        if (cfg.id === "bitter-ai" || cfg.url?.includes("/api/mcp")) continue;
        const dedupeKey = `${cfg.id}::${cand.agent}`;
        if (seenKey.has(dedupeKey)) continue;
        seenKey.add(dedupeKey);

        fullConfigs.set(cfg.id, cfg);
        discovered.push({
          id: cfg.id,
          name: cfg.name,
          transport: cfg.transport,
          command: cfg.command,
          args: cfg.args,
          url: cfg.url,
          hasEnv: Boolean(cfg.env && Object.keys(cfg.env).length > 0),
          hasHeaders: Boolean(cfg.headers && Object.keys(cfg.headers).length > 0),
          sourceAgent: cand.agent,
          sourcePath: cand.filePath,
          alreadyImported: existingIds.has(cfg.id),
        });
      }
    } catch {
      // Ignore unreadable external configs
    }
  }

  return { discovered, fullConfigs };
}

/**
 * Redacts env/header secret values for safe UI display while preserving keys.
 */
export function redactServerForClient(server: McpServerConfig): McpServerConfig {
  return {
    ...server,
    ...(server.env
      ? {
          env: Object.fromEntries(
            Object.entries(server.env).map(([k, v]) => [
              k,
              v.length > 6 ? `${v.slice(0, 3)}••••${v.slice(-2)}` : v ? "••••" : "",
            ])
          ),
        }
      : {}),
    ...(server.headers
      ? {
          headers: Object.fromEntries(
            Object.entries(server.headers).map(([k, v]) => [
              k,
              /auth|key|token|secret/i.test(k) && v.length > 8
                ? `${v.slice(0, 6)}••••`
                : v,
            ])
          ),
        }
      : {}),
  };
}
