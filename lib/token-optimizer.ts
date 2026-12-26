import type OpenAI from "openai";

export type AgentToolProfile = "desktop" | "casual" | "research" | "coding" | "full";

export interface ToolProfileInput {
  message: string;
  recentContext?: string;
  isDesktopControlTurn: boolean;
  isActiveDesktopContext: boolean;
  isPlanMode: boolean;
  isDeepCoding: boolean;
  autoDeepResearch: boolean;
  hasAttachments: boolean;
  hasImageAttachments: boolean;
  hasDirectSkill: boolean;
  hasRelevantMcp: boolean;
}

const SHORT_FOLLOWUP_RE =
  /^(?:(?:oke|ok|ya|iya|gas|sip|tolong|coba|silakan|please|yes|sure|go\s+ahead)\s+)*(?:lanjut(?:kan|in)?|teruskan|continue|resume|proceed|jalankan|run|execute|coba(?:\s+lagi|\s+jalankan)?|try\s+again|ulang(?:i)?|selesaikan|finish|do\s+it|bikin|buat|kerjakan|eksekusi|run\s+it|fix\s+it|tes|test|cek\s+lagi|check\s+again|sama|itu|yang\s+tadi|seperti\s+tadi)?[\s.!?]*$/i;

const STANDALONE_DEFINITION_OR_INFO_RE =
  /^\s*(?:(?:halo|hai|hi|hey|bro|min)[,!\s]+)?(?:apa\s+itu|siapa\s+itu|what\s+is|who\s+is|define|pengertian|arti\s+dari|jelaskan\s+(?:apa\s+itu|pengertian|bedanya|perbedaan))\b/i;

const CODING_SIGNAL_RE =
  /\b(fix|bug|error|type\s*error|code|kode|script|lua|luau|execute|execute_file|live_reload|file|folder|directory|direktori|edit|refactor|build|compile|test|lint|typecheck|tsc|eslint|git|commit|push|pull|branch|merge|diff|npm|pnpm|yarn|cargo|pip|python|rust|typescript|javascript|next\.?js|react|tauri|api|route|database|db|sql|supabase|schema|component|komponen|function|fungsi|class|hook|css|tailwind|ui|ux|gui|mockup|wireframe|tampilan|design|desain|layout|page|halaman|endpoint|server|deploy|vercel|docker|skill|mcp|workspace|repo|repository|project|proyek|aplikasi|website|web\s+app|fitur|feature|mod|plugin|tombol|button|dashboard|package\.json|perbaiki|benerin|audit|review|diagnosa|cek\s+kode|install|instal|upgrade|optimasi|hemat\s+token|boros\s+token|last\s+conversation)\b|mcp__[a-z0-9_]+|(?:^|[\s`"'(])[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|lua|luau|json|css|scss|html|md|sql|toml|yaml|yml|env|sh|ps1)\b|[\\/](?:app|lib|src|components|scripts|packages)[\\/]/i;

const DESKTOP_SIGNAL_RE =
  /\b(control[-_ ]?device|buka\s+(?:app|aplikasi|brave|chrome|edge|firefox|discord|spotify|youtube|whatsapp|wa|roblox|matlab|notepad|vlc|vscode|explorer|obs|blender|gimp|steam|telegram|slack)|tutup\s+(?:app|aplikasi|brave|chrome|discord|spotify|roblox|matlab|notepad|vlc|steam|telegram|slack)|close\s+(?:app|brave|chrome|discord|spotify|roblox|matlab|notepad|vlc|steam)|open\s+(?:brave|chrome|discord|spotify|youtube|whatsapp|roblox|matlab|notepad|vlc)|klik\s+(?:tombol|icon|ikon|menu|tab|di\s+layar)|click\s+(?:on|at|the\s+(?:button|icon|tab|screen))|ketik(?:kan)?\s+|type\s+(?:text|into|in\s+the|["'])|scroll\s+(?:down|up|ke\s+(?:atas|bawah)|layar|screen)|drag\s+(?:and\s+drop|ke\s+)|ambil\s+screenshot|capture\s+screenshot|screenshot\s+(?:layar|screen|desktop|app|window)|layar\s+monitor|monitor\s+utama|antivirus|windows\s+defender|kirim\s+(?:pesan|chat|wa|whatsapp)|putar\s+lagu|play\s+(?:song|music|lagu)|jadwalkan\s+automasi|schedule\s+automation)\b/i;

const RESEARCH_SIGNAL_RE =
  /\b(deep\s+research|riset|research|cari(?:kan)?|search|find|look\s+up|telusuri|investigasi|scrape|scraping|berita|news|artikel|article|link|url|sumber|source|tautan|referensi|bandingkan|compare|comparison|vs\.?|versus|tren|trend|terbaru|latest|harga|price|cuaca|weather|kurs|saham|crypto|siapa\s+(?:itu\s+)?|who\s+is|profil|profile|sosmed|media\s+sosial|social\s+media|reddit|bluesky|tiktok|instagram|twitter|facebook|youtube|linkedin|foto|photo|gambar|image|reverse\s+image|mirip\s+dengan\s+ini|asal\s+(?:foto|gambar)|cekin|cek\s+(?:berita|fakta|info|informasi))\b|https?:\/\//i;

const MCP_TOOL_INTENT_RE =
  /\b(mcp|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure|fire[-_ ]?remote|find[-_ ]?remote|gc[-_ ]?scan|script[-_ ]?grep|dump[-_ ]?anticheat|get[-_ ]?app[-_ ]?log|execute[-_ ]?file|live[-_ ]?reload|luau|lua|decompile|inject|hook|closure|namecall)\b|mcp__[a-z0-9_]+/i;

const DESKTOP_TOOL_WHITELIST = new Set([
  "control_app",
  "inspect_app_ui",
  "capture_screenshot",
  "get_screen_activity",
  "ask_user",
  "web_search",
  "scrape_url",
  "run_command",
  "read_skill",
]);

const CASUAL_TOOL_WHITELIST = new Set([
  "web_search",
  "scrape_url",
  "ask_user",
  "present_plan",
  "present_ui_references",
  "session_search",
  "save_memory",
  "manage_habits",
]);

const RESEARCH_TOOL_WHITELIST = new Set([
  "web_search",
  "scrape_url",
  "deep_research",
  "reverse_image_search",
  "inspect_image",
  "inspect_video",
  "update_plan",
  "present_plan",
  "ask_user",
  "present_ui_references",
  "session_search",
  "save_memory",
  "manage_memory",
  "manage_habits",
  "read_project_doc",
]);

const CODING_EXCLUDED_TOOLS = new Set([
  "control_app",
  "inspect_app_ui",
  "get_screen_activity",
  "capture_screenshot",
  "schedule_automation",
  "reverse_image_search",
]);

/**
 * Classifies the user's turn into the leanest safe tool profile so Bitter AI
 * avoids sending 32+ heavy tool schemas (like `control_app` or `git_action`)
 * on turns that don't need them — saving 40–85% of per-request input tokens.
 */
export function classifyToolProfile(input: ToolProfileInput): AgentToolProfile {
  const msg = (input.message || "").trim();
  const isSlashCommand = msg.startsWith("/");
  const recentCtx = (input.recentContext || "").trim();
  const isStandaloneInfoQuestion = STANDALONE_DEFINITION_OR_INFO_RE.test(msg);
  const isShortFollowUp =
    !isStandaloneInfoQuestion &&
    msg.length <= 48 &&
    Boolean(recentCtx) &&
    (SHORT_FOLLOWUP_RE.test(msg) || /\b(itu|tadi|tersebut|di atas|above|that|it|this)\b/i.test(msg));
  // Use the full bounded recentContext (~1.4KB) rather than only the last 600 chars so
  // filenames / mcp__* tool names near the top of the prior assistant turn are never lost.
  const signalText = isShortFollowUp ? `${msg}\n${recentCtx.slice(0, 1400)}` : msg;

  const hasMcpIntent = input.hasRelevantMcp && MCP_TOOL_INTENT_RE.test(signalText);
  if (input.isDesktopControlTurn) return hasMcpIntent ? "full" : "desktop";

  const signalWithoutUrls = signalText.replace(/https?:\/\/\S+/gi, " ");
  const hasCoding =
    input.isPlanMode ||
    input.isDeepCoding ||
    input.hasDirectSkill ||
    hasMcpIntent ||
    CODING_SIGNAL_RE.test(signalWithoutUrls);
  // On a short follow-up inside a coding/MCP thread (e.g. "oke lanjut" after a UI script guide that
  // mentions "klik tombol" or "drag panel"), do NOT let incidental UI verbs from recentContext flip
  // desktop mode on unless the user's own message explicitly asks for desktop control.
  const msgHasDesktop = DESKTOP_SIGNAL_RE.test(msg);
  const ctxHasPureDesktop =
    isShortFollowUp && !hasCoding && DESKTOP_SIGNAL_RE.test(recentCtx.slice(0, 1400));
  const hasDesktop = input.isActiveDesktopContext || msgHasDesktop || ctxHasPureDesktop;
  const hasResearch =
    input.autoDeepResearch ||
    input.hasImageAttachments ||
    RESEARCH_SIGNAL_RE.test(signalText);

  // Mixed coding/MCP + desktop control or explicit slash command with MCP -> keep full capabilities
  if (hasCoding && hasDesktop) return "full";
  if (isSlashCommand && !hasResearch) return hasDesktop ? "full" : "coding";
  if (hasDesktop) return "desktop";
  if (hasCoding || (input.hasAttachments && !input.hasImageAttachments)) return "coding";
  if (hasResearch) return "research";

  // Pure conversational / general Q&A (e.g. "halo", "apa itu DNS?", "bikin puisi", "jelaskan bedanya X dan Y")
  // Never force casual prompts into `coding` just because an MCP server is connected.
  return "casual";
}

export type ToolCatalogStrategy = "static-kv-cache" | "pruned-stateless";

const KV_CACHED_PROVIDER_RE =
  /^(?:antigravity::|anthropic::|openai::|google::|gemini::|deepseek::|claude-|gpt-|o[134](?:-|$)|gemini-)/i;

/**
 * Hybrid pruning strategy:
 * - Providers with prefix KV/prompt caching (Antigravity ACP, Anthropic, OpenAI, Gemini, DeepSeek)
 *   keep a static compacted catalog + Lazy MCP so prefix cache hits stay high across topic switches.
 * - Stateless / free-pool / local providers (OpenRouter, Groq, Cerebras, NVIDIA, Ollama, etc.)
 *   actively prune tool schemas per `AgentToolProfile` to realize 50–85% input token savings.
 */
export function selectToolCatalogStrategy(primaryModelId: string | undefined): ToolCatalogStrategy {
  const id = (primaryModelId || "").trim();
  if (!id || KV_CACHED_PROVIDER_RE.test(id)) {
    return "static-kv-cache";
  }
  return "pruned-stateless";
}

/**
 * Deterministic serialized schema size counter for real production token-savings telemetry.
 */
export function measureToolCatalogChars(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[]
): number {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  try {
    return JSON.stringify(tools).length;
  } catch {
    return 0;
  }
}

/**
 * Filters the authorized tool array according to the selected intent profile.
 * Always keeps MCP tools on `coding` and `full` profiles (and drops them on `casual`/`research`).
 */
export function pruneToolsForProfile(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[],
  profile: AgentToolProfile
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  if (profile === "full") return tools;

  return tools.filter((t) => {
    if (t.type !== "function") return true;
    const name = t.function.name;
    if (profile === "desktop") return DESKTOP_TOOL_WHITELIST.has(name);
    if (profile === "casual") return CASUAL_TOOL_WHITELIST.has(name);
    if (profile === "research") return RESEARCH_TOOL_WHITELIST.has(name);
    if (profile === "coding") return !CODING_EXCLUDED_TOOLS.has(name);
    return true;
  });
}

function trimDescription(text: string | undefined, maxLen: number): string | undefined {
  if (!text) return text;
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  const sliced = normalized.slice(0, maxLen);
  const sentenceBreak = Math.max(sliced.lastIndexOf(". "), sliced.lastIndexOf("; "));
  if (sentenceBreak >= Math.floor(maxLen * 0.55)) {
    return sliced.slice(0, sentenceBreak + 1).trim();
  }
  const wordBreak = sliced.lastIndexOf(" ");
  return `${(wordBreak >= Math.floor(maxLen * 0.65) ? sliced.slice(0, wordBreak) : sliced).trim()}…`;
}

function compactSchemaNode(
  node: unknown,
  depth = 0,
  opts?: { dense?: boolean; inPropertiesMap?: boolean }
): unknown {
  if (depth > 6 || !node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((v) => compactSchemaNode(v, depth + 1, { dense: opts?.dense }));

  const dense = Boolean(opts?.dense);
  const inPropertiesMap = Boolean(opts?.inPropertiesMap);
  const rec = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (
      dense &&
      !inPropertiesMap &&
      (key === "$schema" ||
        (key === "title" && typeof value === "string") ||
        (key === "additionalProperties" && value === false))
    ) {
      continue;
    }
    if (!inPropertiesMap && key === "description" && typeof value === "string") {
      const limit = dense ? (depth <= 1 ? 56 : 44) : depth <= 1 ? 120 : 96;
      out[key] = trimDescription(value, limit);
    } else {
      out[key] = compactSchemaNode(value, depth + 1, {
        dense,
        inPropertiesMap: !inPropertiesMap && key === "properties",
      });
    }
  }
  return out;
}

/**
 * Compacts verbose tool and parameter descriptions while preserving every
 * tool name, parameter key, type, enum, and required constraint intact.
 * Automatically switches to denser compression when large MCP servers (35+ tools)
 * are attached, cutting per-step schema input tokens by 35–45%.
 */
export function compactToolSchemas(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[]
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const dense = tools.length >= 35;
  const fnDescLimit = dense ? 92 : 175;
  return tools.map((tool) => {
    if (tool.type !== "function") return tool;
    const fn = tool.function;
    return {
      ...tool,
      function: {
        ...fn,
        description: trimDescription(fn.description, fnDescLimit),
        parameters: fn.parameters
          ? (compactSchemaNode(fn.parameters, 0, { dense }) as OpenAI.FunctionParameters)
          : fn.parameters,
      },
    };
  });
}

/**
 * Estimates JSON payload character count & approximate token footprint for a tool list.
 */
export function estimateToolsTokenFootprint(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[]
): { toolCount: number; chars: number; approxTokens: number } {
  const chars = JSON.stringify(tools).length;
  return {
    toolCount: tools.length,
    chars,
    approxTokens: Math.ceil(chars / 4),
  };
}

const CLI_BRIDGE_MODEL_RE = /^(?:antigravity|gemini-cli|claude-cli|codex-cli)::/i;

export const PRIVACY_BLOCKED_WEB_TOOLS = new Set([
  "web_search",
  "scrape_url",
  "deep_research",
  "reverse_image_search",
  "generate_image",
]);

/**
 * Builds Bitter AI's Unified Static Tool Catalog (Claude Code / Antigravity architecture):
 *  - Language-agnostic: NEVER hides core or user-enabled MCP tools based on keyword regex guesses.
 *  - Deterministic static ordering (sorted core tools, then sorted MCP tools) so provider and
 *    ACP prompt-prefix KV caches hit cleanly across every turn (75-90% input savings).
 *  - Applies schema compaction and optional local-only privacy filtering in one place.
 */
export function buildUnifiedStaticToolCatalog(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[],
  options?: { localOnlyPrivacyMode?: boolean }
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const filtered = options?.localOnlyPrivacyMode
    ? tools.filter(
        (t) =>
          t.type !== "function" ||
          !PRIVACY_BLOCKED_WEB_TOOLS.has(t.function.name)
      )
    : tools;

  const core: OpenAI.Chat.Completions.ChatCompletionTool[] = [];
  const mcp: OpenAI.Chat.Completions.ChatCompletionTool[] = [];
  for (const tool of filtered) {
    if (tool.type === "function" && tool.function.name.startsWith("mcp__")) {
      mcp.push(tool);
    } else {
      core.push(tool);
    }
  }
  const byName = (
    a: OpenAI.Chat.Completions.ChatCompletionTool,
    b: OpenAI.Chat.Completions.ChatCompletionTool
  ) => {
    const na = a.type === "function" ? a.function.name : "";
    const nb = b.type === "function" ? b.function.name : "";
    return na.localeCompare(nb);
  };
  core.sort(byName);
  mcp.sort(byName);

  return compactToolSchemas([...core, ...mcp]);
}

export const LAZY_MCP_TOOL_THRESHOLD = 25;

export interface LazyMcpBindingLike {
  functionName: string;
  server: { id: string; name: string };
  tool: { name: string; description: string; inputSchema: Record<string, unknown> };
  serverInstructions?: string;
}

/**
 * Builds an ultra-compact Antigravity/Claude-Code-style lazy MCP directory when a user
 * enables many MCP servers (>25 tools total). Lists only server IDs and tool names
 * (~1-2 tokens/tool, 85-90% smaller than full JSON schemas) with zero language regexes,
 * letting the LLM call `load_mcp_tools(server)` on demand or invoke any `mcp__*` tool directly.
 */
export function buildLazyMcpDirectoryPrompt(bindings: LazyMcpBindingLike[]): string {
  if (bindings.length === 0) return "";
  const byServer = new Map<string, { id: string; name: string; tools: string[]; instructions?: string }>();
  for (const b of bindings) {
    const existing = byServer.get(b.server.id);
    if (existing) {
      existing.tools.push(b.functionName);
    } else {
      byServer.set(b.server.id, {
        id: b.server.id,
        name: b.server.name,
        tools: [b.functionName],
        instructions: b.serverInstructions,
      });
    }
  }

  const lines: string[] = [
    "",
    `<mcp_servers mode="lazy" servers="${byServer.size}" total_tools="${bindings.length}">`,
    "Lazy MCP Catalog active (saves ~85% input tokens). Call `load_mcp_tools(server)` or `load_mcp_tools(query)` to inspect exact parameter schemas before calling an MCP tool, or invoke any `mcp__*` tool directly if its parameters are clear:",
  ];
  const sortedServers = Array.from(byServer.values()).sort((a, b) => a.id.localeCompare(b.id));
  for (const srv of sortedServers) {
    const sortedNames = [...srv.tools].sort();
    lines.push(`- ${srv.id} (${srv.name}, ${sortedNames.length} tools): ${sortedNames.join(", ")}`);
  }
  lines.push("</mcp_servers>");
  return lines.join("\n");
}

/**
 * Resolves full parameter schemas and concise descriptions for requested lazy MCP
 * server(s) or tool query — called dynamically by the LLM via `load_mcp_tools`.
 */
export function resolveLazyMcpToolSchemas(
  bindings: LazyMcpBindingLike[],
  params: { server?: string; query?: string; maxResults?: number }
): {
  ok: boolean;
  matchedCount: number;
  servers: string[];
  serverInstructions: Record<string, string>;
  tools: Array<{
    name: string;
    server: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
} {
  const normSrv = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  const srvFilter = (params.server || "").trim().toLowerCase();
  const srvNorm = normSrv(srvFilter);
  const qFilter = (params.query || "").trim().toLowerCase();
  const maxResults = Math.min(40, Math.max(1, params.maxResults ?? 24));

  const qTokens = qFilter.split(/[\s,;]+/).filter(Boolean);
  const scored = bindings
    .map((b) => {
      const idLow = b.server.id.toLowerCase();
      const nameLow = b.server.name.toLowerCase();
      const srvMatch =
        !srvFilter ||
        idLow === srvFilter ||
        idLow.includes(srvFilter) ||
        nameLow.includes(srvFilter) ||
        normSrv(idLow) === srvNorm ||
        normSrv(idLow).includes(srvNorm) ||
        normSrv(nameLow).includes(srvNorm);
      if (!srvMatch) return null;
      if (qTokens.length === 0) return { b, score: 1, nameHits: 0 };
      const nameHay = `${b.functionName} ${b.tool.name}`.toLowerCase();
      const fullHay = `${nameHay} ${b.tool.description}`.toLowerCase();
      let hits = 0;
      let nameHits = 0;
      for (const tok of qTokens) {
        if (fullHay.includes(tok)) hits++;
        if (nameHay.includes(tok)) nameHits++;
      }
      if (hits === 0) return null;
      return { b, score: hits, nameHits };
    })
    .filter((entry): entry is { b: LazyMcpBindingLike; score: number; nameHits: number } => entry !== null)
    .sort((a, b) => b.score - a.score || b.nameHits - a.nameHits || a.b.functionName.localeCompare(b.b.functionName));
  const matched = scored.map((entry) => entry.b);

  const sliced = matched.slice(0, maxResults);
  const serverSet = Array.from(new Set(sliced.map((b) => b.server.id)));
  const serverInstructions: Record<string, string> = {};
  for (const b of sliced) {
    if (b.serverInstructions && !serverInstructions[b.server.id]) {
      serverInstructions[b.server.id] = b.serverInstructions;
    }
  }
  return {
    ok: sliced.length > 0,
    matchedCount: matched.length,
    servers: serverSet,
    serverInstructions,
    tools: sliced.map((b) => ({
      name: b.functionName,
      server: b.server.id,
      description: trimDescription(b.tool.description, 160) || "",
      parameters: (compactSchemaNode(b.tool.inputSchema, 0, { dense: true }) as Record<string, unknown>) || {},
    })),
  };
}

/**
 * Ensures OpenAI-compatible JSON tool-calling APIs (OpenAI, OpenRouter, Groq, etc.)
 * never exceed their 128-tool hard limit when multiple large MCP servers are enabled,
 * while letting CLI-bridge models (Antigravity ACP, Gemini/Claude/Codex CLI) receive
 * the full tool list (e.g. all ~68 tools of MCP `real`) untouched.
 */
export function capToolsForProviderApi(
  tools: OpenAI.Chat.Completions.ChatCompletionTool[],
  targetModel: string,
  promptHint = "",
  maxNonCliTools = 120
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  if (CLI_BRIDGE_MODEL_RE.test(targetModel) || tools.length <= maxNonCliTools) {
    return tools;
  }

  const normalizedHint = promptHint.toLowerCase();
  const coreTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];
  const mentionedMcpTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];
  const otherMcpTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];

  for (const tool of tools) {
    if (tool.type !== "function" || !tool.function.name.startsWith("mcp__")) {
      coreTools.push(tool);
      continue;
    }
    const serverSegment = tool.function.name.slice(5).split("__")[0]?.toLowerCase() ?? "";
    const serverPattern =
      serverSegment.length >= 2
        ? new RegExp(`\\b${serverSegment.replace(/_/g, "[-_ ]?")}\\b`, "i")
        : null;
    if (serverPattern && serverPattern.test(normalizedHint)) {
      mentionedMcpTools.push(tool);
    } else {
      otherMcpTools.push(tool);
    }
  }

  return [...coreTools, ...mentionedMcpTools, ...otherMcpTools].slice(0, maxNonCliTools);
}
