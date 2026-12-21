import "server-only";
import {
  executeLocalShellCommand,
  listLocalEntries,
  readLocalFile,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { reverseImageSearch, runWebSearch, scrapeWebUrl, type VaneSearchSource } from "@/lib/web-tools";
import { listAllSkills } from "@/lib/skills-store";
import { cdpExtractPageContent, getCompactLiveBrowserContext } from "@/lib/browser-cdp";
import { runDeepResearch } from "@/lib/deep-research";
import { listLocalSessions, readLocalSession } from "@/lib/local-sessions";
import { listWorkspaceCheckpoints } from "@/lib/checkpoints";
import { readAgentPreferences, readMemoryContent } from "@/lib/agent-context";
import { buildBitterMemoryPromptBlock } from "@/lib/bitter-memory";
import { getMaskedSearchKeysStatus } from "@/lib/search-keys";
import { extractPdfWithLocalOcr } from "@/lib/doc-extract";
import { convertPdfToVisualEditablePptx, extractVideoKeyframes } from "@/lib/visual-doc";
import { fetchLiveModels, getFreeLlmBaseUrl } from "@/lib/llm";
import { getBitterDataDir } from "@/lib/mcp-store";
import { handleBitterSendPrompt, type McpToolCallOutcome } from "./send-prompt";

type HandlerFn = (args: Record<string, unknown>, defaultCwd: string, request: Request) => Promise<McpToolCallOutcome> | McpToolCallOutcome;

const VANE_SOURCES = new Set<VaneSearchSource>(["web", "social", "academic", "discussions", "code", "news"]);
const SCRAPE_MODES = new Set<"markdown" | "structured" | "links" | "raw">(["links", "raw", "structured"]);
const EXTRACT_MODES = new Set<"auto" | "article" | "tables" | "items" | "forms" | "links">(["article", "tables", "items", "forms", "links"]);

const MCP_TOOL_HANDLERS: Record<string, HandlerFn> = {
  bitter_list_files: (args, defaultCwd) => {
    const res = listLocalEntries(typeof args.path === "string" ? args.path : undefined, defaultCwd);
    return { payload: res, isError: Boolean(res.error) };
  },
  bitter_read_file: (args, defaultCwd) => {
    const res = readLocalFile(String(args.path ?? ""), defaultCwd);
    return { payload: res, isError: Boolean(res.error) };
  },
  bitter_write_file: (args, defaultCwd) => ({
    payload: { ok: true, path: writeLocalFile(String(args.path ?? ""), String(args.content ?? ""), defaultCwd) },
  }),
  bitter_run_command: async (args, defaultCwd) => {
    const command = String(args.command ?? "").trim();
    const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
    const policy = evaluateLocalCommandPolicy(command);
    if (!policy.allowed) return { payload: { error: policy.reason || "Blocked by Bitter AI command policy" }, isError: true };
    const res = await executeLocalShellCommand(command, cwd);
    return { payload: res, isError: res.exitCode !== 0 };
  },
  bitter_web_search: async (args) => {
    const rawSrc = String(args.source ?? "all").toLowerCase().trim() as VaneSearchSource;
    const src: VaneSearchSource = VANE_SOURCES.has(rawSrc) ? rawSrc : "all";
    const res = await runWebSearch(String(args.query ?? "").trim(), typeof args.max_results === "number" ? args.max_results : 8, src);
    return { payload: res, isError: Boolean(res.error && res.results.length === 0) };
  },
  bitter_scrape_url: async (args) => {
    const rawMode = String(args.mode ?? "markdown") as "markdown" | "structured" | "links" | "raw";
    const res = await scrapeWebUrl(String(args.url ?? "").trim(), SCRAPE_MODES.has(rawMode) ? rawMode : "markdown");
    return { payload: res, isError: Boolean(res.error) };
  },
  bitter_extract_page: async (args) => {
    const rawMode = String(args.mode ?? "auto") as "auto" | "article" | "tables" | "items" | "forms" | "links";
    const res = await cdpExtractPageContent({
      tabMatch: typeof args.tab_match === "string" ? args.tab_match.trim() : undefined,
      selector: typeof args.selector === "string" ? args.selector.trim() : undefined,
      mode: EXTRACT_MODES.has(rawMode) ? rawMode : "auto",
    });
    return { payload: res, isError: !res.ok };
  },
  bitter_deep_research: async (args) => {
    const topic = String(args.topic ?? "").trim();
    if (!topic) return { payload: { error: "topic is required for bitter_deep_research" }, isError: true };
    const res = await runDeepResearch(topic, { maxSources: typeof args.max_sources === "number" ? args.max_sources : 6 });
    return { payload: res, isError: !res.ok };
  },
  bitter_list_skills: (_args, defaultCwd) => {
    const skills = listAllSkills(defaultCwd)
      .filter((s) => s.enabled)
      .map((s) => ({ id: s.id, slug: s.slug, name: s.name, description: s.description, source: s.sourceLabel }));
    return { payload: { count: skills.length, skills } };
  },
  bitter_read_skill: (args, defaultCwd) => {
    const q = String(args.name ?? "").trim().toLowerCase();
    const match = listAllSkills(defaultCwd).find(
      (s) => s.slug.toLowerCase() === q || s.name.toLowerCase() === q || s.id.toLowerCase() === q
    );
    if (!match) return { payload: { error: `Skill "${args.name}" not found.` }, isError: true };
    return { payload: match.content };
  },
  bitter_get_status: async (_args, defaultCwd) => {
    const [catalog, browserCtx] = await Promise.all([
      fetchLiveModels(false).catch(() => ({ models: [], live: false })),
      getCompactLiveBrowserContext().catch(() => ""),
    ]);
    const readyModels = catalog.models.filter((m) => m.available !== false);
    return {
      payload: {
        ok: true, version: "0.1.0", dataDir: getBitterDataDir(), defaultCwd,
        gatewayUrl: getFreeLlmBaseUrl(), gatewayLive: catalog.live, readyModelsCount: readyModels.length,
        topModels: readyModels.slice(0, 10).map((m) => ({ id: m.id, provider: m.providerId || "gateway", status: m.executionStatus || "ready" })),
        preferences: readAgentPreferences(), searchApiKeys: getMaskedSearchKeysStatus(),
        liveBrowserSummary: browserCtx ? browserCtx.slice(0, 600) : "No active CDP browser",
        localConversationsCount: listLocalSessions(50).length,
      },
    };
  },
  bitter_list_conversations: (args) => {
    const sessions = listLocalSessions(typeof args.limit === "number" ? args.limit : 15);
    return { payload: { count: sessions.length, conversations: sessions } };
  },
  bitter_get_conversation: (args) => {
    const idArg = String(args.conversation_id ?? "latest").trim() || "latest";
    const session = readLocalSession(idArg);
    if (!session) {
      return {
        payload: { error: `Local conversation "${idArg}" not found. New Bitter AI chats are automatically mirrored in ~/.bitter-ai/sessions.` },
        isError: true,
      };
    }
    return { payload: session };
  },
  bitter_list_checkpoints: async (args, defaultCwd) => {
    const targetCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
    const checkpoints = await listWorkspaceCheckpoints(targetCwd);
    return { payload: { cwd: targetCwd, count: checkpoints.length, checkpoints } };
  },
  bitter_get_memory: (args, defaultCwd) => {
    const wsKey = typeof args.workspace_key === "string" && args.workspace_key.trim() ? args.workspace_key.trim() : defaultCwd;
    return {
      payload: {
        preferences: readAgentPreferences(), globalMemory: readMemoryContent("global"),
        workspaceMemory: readMemoryContent("workspace", wsKey, { allowLegacyMigration: false }),
        curatedMemoryBlock: buildBitterMemoryPromptBlock(wsKey),
        searchApiKeys: getMaskedSearchKeysStatus(),
      },
    };
  },
  bitter_ocr_pdf: (args, defaultCwd) => {
    const rawPath = String(args.path ?? "").trim();
    if (!rawPath) return { payload: { error: "path is required for bitter_ocr_pdf" }, isError: true };
    const resolved = resolveLocalPath(rawPath, defaultCwd);
    const maxPages = typeof args.max_pages === "number" ? Math.min(Math.max(args.max_pages, 1), 50) : 30;
    const text = extractPdfWithLocalOcr(resolved, maxPages);
    if (!text) return { payload: { ok: false, path: resolved, error: "Could not extract text or OCR from PDF." }, isError: true };
    return { payload: { ok: true, path: resolved, pagesExtracted: (text.match(/--- Page \d+/g) || []).length, text } };
  },
  bitter_pdf_to_pptx: (args, defaultCwd) => {
    const rawIn = String(args.input_pdf ?? "").trim();
    const rawOut = String(args.output_pptx ?? "").trim();
    if (!rawIn || !rawOut) return { payload: { ok: false, error: "input_pdf and output_pptx are required for bitter_pdf_to_pptx" }, isError: true };
    const resolvedIn = resolveLocalPath(rawIn, defaultCwd);
    const resolvedOut = resolveLocalPath(rawOut.endsWith(".pptx") ? rawOut : `${rawOut}.pptx`, defaultCwd);
    const res = convertPdfToVisualEditablePptx(resolvedIn, resolvedOut, { maxPages: typeof args.max_pages === "number" ? args.max_pages : 30 });
    return { payload: res, isError: !res.ok };
  },
  bitter_inspect_video: (args, defaultCwd) => {
    const rawPath = String(args.path ?? "").trim();
    if (!rawPath) return { payload: { ok: false, error: "path is required for bitter_inspect_video" }, isError: true };
    const res = extractVideoKeyframes(resolveLocalPath(rawPath, defaultCwd), { maxFrames: typeof args.max_frames === "number" ? args.max_frames : 6 });
    return { payload: res, isError: !res.ok };
  },
  bitter_reverse_image_search: async (args, defaultCwd) => {
    const imageUrl = String(args.image_url ?? "").trim();
    const rawLocal = String(args.local_path ?? "").trim();
    const res = await reverseImageSearch({
      imageUrl: imageUrl || undefined,
      localImagePath: rawLocal ? resolveLocalPath(rawLocal, defaultCwd) : undefined,
      maxResults: typeof args.max_results === "number" ? args.max_results : 10,
    });
    return { payload: res, isError: !res.ok };
  },
  bitter_send_prompt: (args, defaultCwd, request) => handleBitterSendPrompt(args, defaultCwd, request),
};

export async function dispatchBitterMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  defaultCwd: string,
  request: Request
): Promise<McpToolCallOutcome | null> {
  const handler = MCP_TOOL_HANDLERS[toolName];
  if (!handler) return null;
  return await handler(args, defaultCwd, request);
}
