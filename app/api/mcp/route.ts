import { NextResponse } from "next/server";
import {
  executeLocalShellCommand,
  getDefaultLocalCwd,
  listLocalEntries,
  readLocalFile,
  writeLocalFile,
} from "@/lib/local-fs";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { runWebSearch, scrapeWebUrl } from "@/lib/web-tools";
import { listAllSkills } from "@/lib/skills-store";
import { cdpExtractPageContent } from "@/lib/browser-cdp";
import { runDeepResearch } from "@/lib/deep-research";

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
    description: "Search the live internet and return titles, URLs, and snippets.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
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
];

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
  const host = (request.headers.get("host") || "").toLowerCase();
  const forwarded = (request.headers.get("x-forwarded-for") || "").toLowerCase();
  const hostOk =
    host.startsWith("localhost") ||
    host.startsWith("127.0.0.1") ||
    host.startsWith("[::1]");
  const fwdOk =
    !forwarded ||
    forwarded.includes("127.0.0.1") ||
    forwarded.includes("::1") ||
    forwarded.includes("localhost");

  // Defend against browser CSRF / cross-origin local RCE
  const origin = (request.headers.get("origin") || "").trim();
  if (origin && !isLoopbackOrigin(origin)) {
    return false;
  }
  const secFetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    return false;
  }

  return hostOk && fwdOk;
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
        const res = await runWebSearch(query, max);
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
