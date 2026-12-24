export interface InstalledSkillClient {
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

export interface McpServerClient {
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

export interface McpToolClient {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpStatusClient {
  serverId: string;
  ok: boolean;
  tools: McpToolClient[];
  latencyMs: number;
  error?: string;
}

export interface DiscoveredMcpClient {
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

export interface SelfServerClient {
  name: string;
  endpoint: string;
  toolCount: number;
  toolNames?: string[];
  configSnippet: string;
}

export interface PopularMcpPresetClient {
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

export interface MarketplaceSkillClient {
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

export interface MarketplaceMcpClient {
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

export interface McpApiResponse {
  servers?: McpServerClient[];
  statuses?: Record<string, McpStatusClient>;
  discovered?: DiscoveredMcpClient[];
  presets?: PopularMcpPresetClient[];
  selfServer?: SelfServerClient;
  rawJsonExport?: string;
  importedCount?: number;
  error?: string;
  result?: {
    ok?: boolean;
    tools: McpToolClient[];
    latencyMs: number;
    error?: string;
  };
}

export interface McpFormDraft {
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string;
  envText: string;
  url: string;
  headersText: string;
  desc: string;
}

export interface SkillGroup {
  label: string;
  items: InstalledSkillClient[];
  enabledCount: number;
  avatarUrl?: string;
}

export interface ExplorePaneProps {
  workspaceName: string;
  localCwd: string;
  userId?: string;
  hasRunningAgents?: boolean;
}

export type CustomTab = "skills" | "mcp" | "marketplace";
export type MarketplaceKind = "skills" | "mcp";
export type SkillSourceFilter = "all" | "builtin" | "bitter" | "workspace" | "external";
export type InstallScope = "global" | "workspace";
