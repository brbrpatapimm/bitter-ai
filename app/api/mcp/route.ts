import { NextResponse } from "next/server";
import fs from "fs";
import os from "os";
import path from "path";
import {
  executeLocalShellCommand,
  getDefaultLocalCwd,
  isLocalDesktopRuntime,
  listLocalEntries,
  readLocalFile,
  resolveLocalPath,
  writeLocalFile,
} from "@/lib/local-fs";
import { getTrustedOrigin, isExactLoopbackHost } from "@/lib/request-security";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import {
  reverseImageSearch,
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
} from "@/lib/web-tools";
import { listAllSkills } from "@/lib/skills-store";
import { cdpExtractPageContent, getCompactLiveBrowserContext } from "@/lib/browser-cdp";
import { runDeepResearch } from "@/lib/deep-research";
import { listLocalSessions, readLocalSession } from "@/lib/local-sessions";
import { listWorkspaceCheckpoints } from "@/lib/checkpoints";
import { readAgentPreferences, readMemoryContent } from "@/lib/agent-context";
import { buildBitterMemoryPromptBlock } from "@/lib/bitter-memory";
import { getMaskedSearchKeysStatus } from "@/lib/search-keys";
import { extractPdfWithLocalOcr } from "@/lib/doc-extract";
import {
  convertPdfToVisualEditablePptx,
  extractVideoKeyframes,
} from "@/lib/visual-doc";
import { fetchLiveModels, getFreeLlmBaseUrl } from "@/lib/llm";
import { getBitterDataDir } from "@/lib/mcp-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

const BITTER_MCP_TOOLS = [
  {
    name: "bitter_list_files",
    description: "List files and folders in a local directory on the Bitter AI host machine.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative directory path (optional)" },
      },
    },
  },
  {
    name: "bitter_read_file",
    description: "Read a local file on disk (code, text, JSON, CSV, PDF, DOCX, XLSX, PPTX).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to read" },
      },
      required: ["path"],
    },
  },
  {
    name: "bitter_write_file",
    description: "Create or overwrite a local file on disk.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to write" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "bitter_run_command",
    description: "Execute a shell/PowerShell command on the host PC (guarded by Bitter AI command safety policy).",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Command to run" },
        cwd: { type: "string", description: "Optional working directory" },
      },
      required: ["command"],
    },
  },
  {
    name: "bitter_web_search",
    description:
      "Search the live internet using Bitter Vane metasearch (web, social, academic, discussions, code, news) and return titles, URLs, and snippets.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        source: {
          type: "string",
          enum: ["all", "web", "social", "academic", "discussions", "code", "news"],
          description: "Optional focus source (default 'all')",
        },
        max_results: { type: "number", description: "Max results (1-12)" },
      },
      required: ["query"],
    },
  },
  {
    name: "bitter_scrape_url",
    description:
      "Fetch and scrape a public webpage or API endpoint into clean Markdown, structured JSON (JSON-LD, tables, metadata), links, or raw text.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL" },
        mode: { type: "string", enum: ["markdown", "structured", "links", "raw"] },
      },
      required: ["url"],
    },
  },
  {
    name: "bitter_extract_page",
    description:
      "Scrape structured data (e-commerce products/prices, tables, emails, feeds, forms, clean text) from an open Brave/Chrome browser tab via CDP.",
    inputSchema: {
      type: "object",
      properties: {
        tab_match: { type: "string", description: "Optional tab URL/title keyword filter" },
        selector: { type: "string", description: "Optional CSS selector to scope extraction" },
        mode: {
          type: "string",
          enum: ["auto", "article", "tables", "items", "forms", "links"],
          description: "Extraction mode (default 'auto')",
        },
      },
    },
  },
  {
    name: "bitter_deep_research",
    description:
      "Run multi-angle Bitter Deep Research across multiple live web sources and return numbered cited evidence.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Research topic or question" },
        max_sources: { type: "number", description: "Max unique sources (3-8)" },
      },
      required: ["topic"],
    },
  },
  {
    name: "bitter_list_skills",
    description: "List all enabled skills available in Bitter AI.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "bitter_read_skill",
    description: "Read the full SKILL.md instructions for a Bitter AI skill by name or slug.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill name or slug" },
      },
      required: ["name"],
    },
  },
  {
    name: "bitter_get_status",
    description:
      "Inspect Bitter AI local runtime status: gateway URL, live available models, CDP browser context, preferences, data dir, and masked Search/Visual API key statuses.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "bitter_list_conversations",
    description:
      "List recent Bitter AI conversations mirrored locally in ~/.bitter-ai/sessions (offline, no Supabase OAuth required).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max conversations to return (1-50, default 15)" },
      },
    },
  },
  {
    name: "bitter_get_conversation",
    description:
      "Read full messages, models used, plan steps, and tool summaries from a local Bitter AI conversation (pass 'latest' or a conversation ID).",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: {
          type: "string",
          description: "Conversation ID or 'latest' (default 'latest')",
        },
      },
    },
  },
  {
    name: "bitter_list_checkpoints",
    description:
      "List Bitter AI local file checkpoints (files created/edited by Bitter AI) for a workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Optional workspace path (defaults to Bitter AI active CWD)" },
      },
    },
  },
  {
    name: "bitter_get_memory",
    description:
      "Read Bitter AI local persistent memory (MEMORY.md, USER.md, global/workspace memory) and agent preferences.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_key: { type: "string", description: "Optional workspace key/path for workspace memory" },
      },
    },
  },
  {
    name: "bitter_ocr_pdf",
    description:
      "Extract per-page editable text from any local PDF (including scanned/image-only PDFs) using PyMuPDF + Windows native WinRT OCR.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the PDF file" },
        max_pages: { type: "number", description: "Max pages to extract (1-50, default 30)" },
      },
      required: ["path"],
    },
  },
  {
    name: "bitter_pdf_to_pptx",
    description:
      "Convert any local PDF (including scanned / NotebookLM / Canva visual slide decks) into a visually-faithful, 100% text-editable PowerPoint (.pptx) using OpenCV glyph inpainting + native TextBoxes.",
    inputSchema: {
      type: "object",
      properties: {
        input_pdf: { type: "string", description: "Absolute or relative path to the input PDF" },
        output_pptx: { type: "string", description: "Absolute or relative path to the output .pptx file" },
        max_pages: { type: "number", description: "Optional max pages (1-60, default 30)" },
      },
      required: ["input_pdf", "output_pptx"],
    },
  },
  {
    name: "bitter_inspect_video",
    description:
      "Extract video metadata (duration, FPS, resolution) and evenly spaced timestamped JPEG keyframes from any local video (.mp4, .mov, .webm, .mkv, .avi) via OpenCV.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the local video file" },
        max_frames: { type: "number", description: "Max keyframes to sample (2-10, default 6)" },
      },
      required: ["path"],
    },
  },
  {
    name: "bitter_reverse_image_search",
    description:
      "Run Bitter AI's official public reverse image search (Google Lens via SerpAPI and/or TinEye API) on a public image URL or local image path.",
    inputSchema: {
      type: "object",
      properties: {
        image_url: { type: "string", description: "Public http(s):// image URL" },
        local_path: { type: "string", description: "Optional local image file path (for TinEye API)" },
        max_results: { type: "number", description: "Max matches (1-20, default 10)" },
      },
    },
  },
  {
    name: "bitter_send_prompt",
    description:
      "Send a prompt directly to Bitter AI's local /api/chat conversation engine, wait for completion, and return conversationId, modelUsed, response text, plan steps, and tools called. Enables local end-to-end testing & delegation from Antigravity to Bitter AI.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "User prompt to send to Bitter AI" },
        conversation_id: {
          type: "string",
          description: "Optional existing conversation UUID to continue (omit to start a new conversation)",
        },
        cwd: {
          type: "string",
          description: "Optional local workspace folder path for Bitter AI to work in",
        },
        model_preset: {
          type: "string",
          description: "Optional model preset or exact model ID (default 'balanced')",
        },
        execution_mode: {
          type: "string",
          enum: ["auto", "plan"],
          description: "Execution mode: 'auto' (default) or 'plan' (read-only planning)",
        },
        cli_token: {
          type: "string",
          description: "Optional Bitter AI CLI token (btr_...); auto-discovered from ~/.bitter/config.json or ~/.bitter-ai/local-mcp-token.json when omitted",
        },
      },
      required: ["prompt"],
    },
  },
];

function resolveLocalBitterCliToken(explicitToken?: string, authHeader?: string | null): string {
  const direct = (explicitToken || "").trim();
  if (direct.startsWith("btr_")) return direct;

  if (authHeader?.startsWith("Bearer ")) {
    const hdrToken = authHeader.slice(7).trim();
    if (hdrToken.startsWith("btr_")) return hdrToken;
  }

  for (const envKey of ["BITTER_TOKEN", "BITTER_CLI_TOKEN"] as const) {
    const v = (process.env[envKey] || "").trim();
    if (v.startsWith("btr_")) return v;
  }

  const candidateFiles = [
    path.join(getBitterDataDir(), "local-mcp-token.json"),
    path.join(os.homedir(), ".bitter", "config.json"),
  ];
  for (const filePath of candidateFiles) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { token?: unknown };
      if (typeof parsed.token === "string" && parsed.token.trim().startsWith("btr_")) {
        return parsed.token.trim();
      }
    } catch {
      // Ignore malformed token file
    }
  }
  return "";
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function isLocalhostRequest(request: Request): boolean {
  if (!isLocalDesktopRuntime()) {
    return false;
  }
  const host = (request.headers.get("host") || "").trim();
  if (!isExactLoopbackHost(host)) {
    return false;
  }

  // Reject any proxy-forwarded traffic (only direct loopback connections are trusted)
  const forwarded = (request.headers.get("x-forwarded-for") || "").trim();
  if (forwarded) {
    return false;
  }

  // Defend against browser CSRF / cross-origin local RCE
  const origin = (request.headers.get("origin") || "").trim();
  if (origin && !isLoopbackOrigin(origin)) {
    return false;
  }
  const secFetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    return false;
  }

  return true;
}

function rpcOk(id: unknown, result: unknown) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, result },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function rpcError(id: unknown, code: number, message: string, status = 200) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: Request) {
  if (!isLocalhostRequest(request)) {
    return NextResponse.json(
      { error: "Bitter AI MCP Server is restricted to local loopback connections." },
      { status: 403 }
    );
  }
  const accept = (request.headers.get("accept") || "").toLowerCase();
  if (accept.includes("text/event-stream") && !accept.includes("application/json")) {
    return new NextResponse(null, { status: 405, headers: { Allow: "POST, DELETE, OPTIONS" } });
  }
  return NextResponse.json({
    name: "bitter-ai",
    version: "0.1.0",
    protocol: "MCP Streamable HTTP (JSON-RPC 2.0)",
    protocolVersion: DEFAULT_PROTOCOL_VERSION,
    tools: BITTER_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  });
}

export async function DELETE(request: Request) {
  if (!isLocalhostRequest(request)) {
    return new NextResponse(null, { status: 403 });
  }
  return new NextResponse(null, { status: 204 });
}

export async function POST(request: Request) {
  if (!isLocalhostRequest(request)) {
    return rpcError(null, -32001, "Bitter AI MCP Server only accepts local loopback requests.", 403);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return rpcError(null, -32600, "Content-Type must be application/json", 415);
  }

  let body: {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: Record<string, unknown>;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return rpcError(null, -32700, "Parse error: invalid JSON", 400);
  }

  const { id, method, params } = body;
  if (!method) {
    return rpcError(id, -32600, "Invalid Request: missing method", 400);
  }

  if (method === "initialize") {
    const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
    const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return rpcOk(id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: "bitter-ai",
        version: "0.1.0",
      },
      instructions:
        "Bitter AI local desktop agent MCP server. Exposes local filesystem, safe command execution, live web search, webpage scraping, and Bitter AI skills tools.",
    });
  }

  if (method.startsWith("notifications/")) {
    return new NextResponse(null, { status: 202 });
  }

  if (method === "ping") {
    return rpcOk(id, {});
  }

  if (method === "resources/list") {
    return rpcOk(id, { resources: [] });
  }

  if (method === "prompts/list") {
    return rpcOk(id, { prompts: [] });
  }

  if (method === "tools/list") {
    return rpcOk(id, { tools: BITTER_MCP_TOOLS });
  }

  if (method === "tools/call") {
    const toolName = String(params?.name ?? "");
    const args = (params?.arguments && typeof params.arguments === "object"
      ? params.arguments
      : {}) as Record<string, unknown>;
    const defaultCwd = getDefaultLocalCwd();

    const textResult = (payload: unknown, isError = false) =>
      rpcOk(id, {
        content: [
          {
            type: "text",
            text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
          },
        ],
        ...(isError ? { isError: true } : {}),
      });

    try {
      if (toolName === "bitter_list_files") {
        const res = listLocalEntries(
          typeof args.path === "string" ? args.path : undefined,
          defaultCwd
        );
        return textResult(res, Boolean(res.error));
      }

      if (toolName === "bitter_read_file") {
        const res = readLocalFile(String(args.path ?? ""), defaultCwd);
        return textResult(res, Boolean(res.error));
      }

      if (toolName === "bitter_write_file") {
        const writtenPath = writeLocalFile(
          String(args.path ?? ""),
          String(args.content ?? ""),
          defaultCwd
        );
        return textResult({ ok: true, path: writtenPath }, false);
      }

      if (toolName === "bitter_run_command") {
        const command = String(args.command ?? "").trim();
        const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
        const policy = evaluateLocalCommandPolicy(command);
        if (!policy.allowed) {
          return textResult({ error: policy.reason || "Blocked by Bitter AI command policy" }, true);
        }
        const res = await executeLocalShellCommand(command, cwd);
        return textResult(res, res.exitCode !== 0);
      }

      if (toolName === "bitter_web_search") {
        const query = String(args.query ?? "").trim();
        const max = typeof args.max_results === "number" ? args.max_results : 8;
        const rawSrc = String(args.source ?? "all").toLowerCase().trim();
        const src: VaneSearchSource =
          rawSrc === "web" ||
          rawSrc === "social" ||
          rawSrc === "academic" ||
          rawSrc === "discussions" ||
          rawSrc === "code" ||
          rawSrc === "news"
            ? rawSrc
            : "all";
        const res = await runWebSearch(query, max, src);
        return textResult(res, Boolean(res.error && res.results.length === 0));
      }

      if (toolName === "bitter_scrape_url") {
        const url = String(args.url ?? "").trim();
        const rawMode = String(args.mode ?? "markdown");
        const mode: "markdown" | "structured" | "links" | "raw" =
          rawMode === "links" || rawMode === "raw" || rawMode === "structured"
            ? rawMode
            : "markdown";
        const res = await scrapeWebUrl(url, mode);
        return textResult(res, Boolean(res.error));
      }

      if (toolName === "bitter_extract_page") {
        const rawMode = String(args.mode ?? "auto");
        const extractMode: "auto" | "article" | "tables" | "items" | "forms" | "links" =
          rawMode === "article" ||
          rawMode === "tables" ||
          rawMode === "items" ||
          rawMode === "forms" ||
          rawMode === "links"
            ? rawMode
            : "auto";
        const res = await cdpExtractPageContent({
          tabMatch: typeof args.tab_match === "string" ? args.tab_match.trim() : undefined,
          selector: typeof args.selector === "string" ? args.selector.trim() : undefined,
          mode: extractMode,
        });
        return textResult(res, !res.ok);
      }

      if (toolName === "bitter_deep_research") {
        const topic = String(args.topic ?? "").trim();
        if (!topic) {
          return textResult({ error: "topic is required for bitter_deep_research" }, true);
        }
        const maxSources = typeof args.max_sources === "number" ? args.max_sources : 6;
        const res = await runDeepResearch(topic, { maxSources });
        return textResult(res, !res.ok);
      }

      if (toolName === "bitter_list_skills") {
        const skills = listAllSkills(defaultCwd)
          .filter((s) => s.enabled)
          .map((s) => ({
            id: s.id,
            slug: s.slug,
            name: s.name,
            description: s.description,
            source: s.sourceLabel,
          }));
        return textResult({ count: skills.length, skills });
      }

      if (toolName === "bitter_read_skill") {
        const q = String(args.name ?? "").trim().toLowerCase();
        const skills = listAllSkills(defaultCwd);
        const match = skills.find(
          (s) =>
            s.slug.toLowerCase() === q ||
            s.name.toLowerCase() === q ||
            s.id.toLowerCase() === q
        );
        if (!match) {
          return textResult({ error: `Skill "${args.name}" not found.` }, true);
        }
        return textResult(match.content);
      }

      if (toolName === "bitter_get_status") {
        const [catalog, browserCtx] = await Promise.all([
          fetchLiveModels(false).catch(() => ({ models: [], live: false })),
          getCompactLiveBrowserContext().catch(() => ""),
        ]);
        const readyModels = catalog.models.filter((m) => m.available !== false);
        return textResult({
          ok: true,
          version: "0.1.0",
          dataDir: getBitterDataDir(),
          defaultCwd,
          gatewayUrl: getFreeLlmBaseUrl(),
          gatewayLive: catalog.live,
          readyModelsCount: readyModels.length,
          topModels: readyModels.slice(0, 10).map((m) => ({
            id: m.id,
            provider: m.providerId || "gateway",
            status: m.executionStatus || "ready",
          })),
          preferences: readAgentPreferences(),
          searchApiKeys: getMaskedSearchKeysStatus(),
          liveBrowserSummary: browserCtx ? browserCtx.slice(0, 600) : "No active CDP browser",
          localConversationsCount: listLocalSessions(50).length,
        });
      }

      if (toolName === "bitter_list_conversations") {
        const limit = typeof args.limit === "number" ? args.limit : 15;
        const sessions = listLocalSessions(limit);
        return textResult({ count: sessions.length, conversations: sessions });
      }

      if (toolName === "bitter_get_conversation") {
        const idArg = String(args.conversation_id ?? "latest").trim() || "latest";
        const session = readLocalSession(idArg);
        if (!session) {
          return textResult(
            {
              error: `Local conversation "${idArg}" not found. New Bitter AI chats are automatically mirrored in ~/.bitter-ai/sessions.`,
            },
            true
          );
        }
        return textResult(session);
      }

      if (toolName === "bitter_list_checkpoints") {
        const targetCwd =
          typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
        const checkpoints = await listWorkspaceCheckpoints(targetCwd);
        return textResult({ cwd: targetCwd, count: checkpoints.length, checkpoints });
      }

      if (toolName === "bitter_get_memory") {
        const wsKey =
          typeof args.workspace_key === "string" && args.workspace_key.trim()
            ? args.workspace_key.trim()
            : defaultCwd;
        return textResult({
          preferences: readAgentPreferences(),
          globalMemory: readMemoryContent("global"),
          workspaceMemory: readMemoryContent("workspace", wsKey),
          curatedMemoryBlock: buildBitterMemoryPromptBlock(wsKey),
          searchApiKeys: getMaskedSearchKeysStatus(),
        });
      }

      if (toolName === "bitter_ocr_pdf") {
        const rawPath = String(args.path ?? "").trim();
        if (!rawPath) {
          return textResult({ error: "path is required for bitter_ocr_pdf" }, true);
        }
        const resolved = resolveLocalPath(rawPath, defaultCwd);
        const maxPages =
          typeof args.max_pages === "number" ? Math.min(Math.max(args.max_pages, 1), 50) : 30;
        const text = extractPdfWithLocalOcr(resolved, maxPages);
        if (!text) {
          return textResult(
            { ok: false, path: resolved, error: "Could not extract text or OCR from PDF." },
            true
          );
        }
        const pageCount = (text.match(/--- Page \d+/g) || []).length;
        return textResult({ ok: true, path: resolved, pagesExtracted: pageCount, text });
      }

      if (toolName === "bitter_pdf_to_pptx") {
        const rawIn = String(args.input_pdf ?? "").trim();
        const rawOut = String(args.output_pptx ?? "").trim();
        if (!rawIn || !rawOut) {
          return textResult(
            { ok: false, error: "input_pdf and output_pptx are required for bitter_pdf_to_pptx" },
            true
          );
        }
        const resolvedIn = resolveLocalPath(rawIn, defaultCwd);
        const resolvedOut = resolveLocalPath(
          rawOut.endsWith(".pptx") ? rawOut : `${rawOut}.pptx`,
          defaultCwd
        );
        const maxPages = typeof args.max_pages === "number" ? args.max_pages : 30;
        const res = convertPdfToVisualEditablePptx(resolvedIn, resolvedOut, { maxPages });
        return textResult(res, !res.ok);
      }

      if (toolName === "bitter_inspect_video") {
        const rawPath = String(args.path ?? "").trim();
        if (!rawPath) {
          return textResult({ ok: false, error: "path is required for bitter_inspect_video" }, true);
        }
        const resolved = resolveLocalPath(rawPath, defaultCwd);
        const maxFrames = typeof args.max_frames === "number" ? args.max_frames : 6;
        const res = extractVideoKeyframes(resolved, { maxFrames });
        return textResult(res, !res.ok);
      }

      if (toolName === "bitter_reverse_image_search") {
        const imageUrl = String(args.image_url ?? "").trim();
        const rawLocal = String(args.local_path ?? "").trim();
        const maxResults = typeof args.max_results === "number" ? args.max_results : 10;
        const resolvedLocal = rawLocal ? resolveLocalPath(rawLocal, defaultCwd) : undefined;
        const res = await reverseImageSearch({
          imageUrl: imageUrl || undefined,
          localImagePath: resolvedLocal,
          maxResults,
        });
        return textResult(res, !res.ok);
      }

      if (toolName === "bitter_send_prompt") {
        const prompt = String(args.prompt ?? "").trim();
        if (!prompt) {
          return textResult({ ok: false, error: "prompt is required for bitter_send_prompt" }, true);
        }
        const token = resolveLocalBitterCliToken(
          typeof args.cli_token === "string" ? args.cli_token : undefined,
          request.headers.get("authorization")
        );
        const cookieHdr = request.headers.get("cookie") || "";
        if (!token && !cookieHdr) {
          return textResult(
            {
              ok: false,
              needsAuth: true,
              error:
                "No local Bitter AI CLI token found. Open Bitter AI -> Settings -> Tokens and click Create Token once (it auto-saves locally for MCP), or pass `cli_token: 'btr_...'`.",
            },
            true
          );
        }

        const origin = getTrustedOrigin(request);
        const targetCwd =
          typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
        const executionMode = args.execution_mode === "plan" ? "plan" : "auto";
        const payload: Record<string, unknown> = {
          message: prompt,
          executionMode,
          localContext: { enabled: true, cwd: targetCwd },
        };
        if (typeof args.conversation_id === "string" && args.conversation_id.trim()) {
          payload.conversationId = args.conversation_id.trim();
        }
        if (typeof args.model_preset === "string" && args.model_preset.trim()) {
          payload.modelPreset = args.model_preset.trim();
        }

        const startedAt = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 420_000);
        try {
          const chatRes = await fetch(`${origin}/api/chat`, {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              ...(cookieHdr ? { Cookie: cookieHdr } : {}),
            },
            body: JSON.stringify(payload),
          });

          if (!chatRes.ok) {
            const errBody = await chatRes.text().catch(() => "");
            return textResult(
              {
                ok: false,
                status: chatRes.status,
                error: errBody.slice(0, 400) || `HTTP ${chatRes.status} from /api/chat`,
              },
              true
            );
          }

          let responseText = "";
          let conversationIdOut: string | null = null;
          let modelUsedOut: string | null = null;
          let planSteps: Array<{ title: string; status: string }> = [];
          const toolsCalled: Array<{ name: string; path?: string }> = [];
          let streamError: string | null = null;

          const reader = chatRes.body?.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          const handleSseBlock = (block: string) => {
            const lines = block.split(/\r?\n/);
            let eventName = "";
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith("event:")) eventName = line.slice(6).trim();
              else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length === 0) return;
            let data: Record<string, unknown>;
            try {
              data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
            } catch {
              return;
            }
            if (eventName === "delta" && typeof data.text === "string") {
              responseText += data.text;
            } else if (eventName === "replace_text" && typeof data.text === "string") {
              responseText = data.text;
            } else if (eventName === "tool_call" && typeof data.name === "string") {
              toolsCalled.push({
                name: data.name,
                path: typeof data.path === "string" ? data.path : undefined,
              });
            } else if (eventName === "plan" && Array.isArray(data.steps)) {
              planSteps = data.steps
                .filter((s): s is { title: string; status: string } => Boolean(s && typeof s === "object"))
                .map((s) => ({ title: String(s.title ?? ""), status: String(s.status ?? "pending") }));
            } else if (eventName === "done" || eventName === "partial_saved") {
              if (typeof data.conversationId === "string") conversationIdOut = data.conversationId;
              if (typeof data.modelUsed === "string") modelUsedOut = data.modelUsed;
            } else if (eventName === "error" && typeof data.message === "string") {
              streamError = data.message;
            }
          };

          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const blocks = buffer.split(/\r?\n\r?\n/);
              buffer = blocks.pop() ?? "";
              for (const b of blocks) handleSseBlock(b);
            }
            if (buffer.trim()) handleSseBlock(buffer);
          }

          return textResult(
            {
              ok: !streamError,
              conversationId: conversationIdOut,
              modelUsed: modelUsedOut,
              durationMs: Date.now() - startedAt,
              response: responseText.trim(),
              planSteps,
              toolsCalled: toolsCalled.slice(0, 40),
              ...(streamError ? { error: streamError } : {}),
            },
            Boolean(streamError && !responseText.trim())
          );
        } finally {
          clearTimeout(timer);
        }
      }

      return rpcError(id, -32602, `Unknown tool: ${toolName}`);
    } catch (err) {
      return textResult(
        { error: err instanceof Error ? err.message : "Tool execution failed" },
        true
      );
    }
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}
