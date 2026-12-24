import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { validateOutboundHttpUrl } from "@/lib/request-security";
import {
  deleteMcpServer,
  discoverExternalMcpServers,
  exportMcpServersAsJson,
  parseMcpServersJson,
  POPULAR_MCP_PRESETS,
  readMcpServers,
  redactServerForClient,
  slugifyMcpId,
  toggleMcpServer,
  upsertMcpServer,
  type McpServerConfig,
} from "@/lib/mcp-store";
import {
  getCachedMcpStatusMap,
  inspectMcpServer,
  invalidateMcpToolsCache,
} from "@/lib/mcp-client";
import { resolveGitHubAvatarUrl } from "@/lib/marketplace";
import { BITTER_MCP_TOOLS } from "@/lib/mcp-server/tool-definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const upsertSchema = z.object({
  action: z.literal("upsert"),
  id: z.string().optional(),
  name: z.string().min(1).max(100),
  transport: z.enum(["stdio", "http"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string()).optional(),
  enabled: z.boolean().optional(),
  description: z.string().max(400).optional(),
});

const postSchema = z.discriminatedUnion("action", [
  upsertSchema,
  z.object({
    action: z.literal("import_json"),
    rawJson: z.string().min(2).max(120_000),
  }),
  z.object({
    action: z.literal("import_discovered"),
    ids: z.array(z.string()).min(1),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("test"),
    id: z.string().min(1),
  }),
  z.object({
    action: z.literal("test_all"),
  }),
]);

const patchSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
});

function buildOverviewResponse(request: Request, cwd?: string) {
  const servers = readMcpServers();
  const { discovered } = discoverExternalMcpServers(cwd);
  const statuses = getCachedMcpStatusMap();
  const urlObj = new URL(request.url);
  const selfEndpoint = `${urlObj.protocol}//${urlObj.host}/api/mcp`;

  return {
    servers: servers.map((s) => ({
      ...redactServerForClient(s),
      avatarUrl:
        s.avatarUrl ||
        resolveGitHubAvatarUrl([s.id, s.name, s.url, s.command, ...(s.args ?? [])]),
    })),
    rawJsonExport: exportMcpServersAsJson(servers.map(redactServerForClient)),
    statuses,
    discovered: discovered.map((d) => ({
      ...d,
      avatarUrl:
        d.avatarUrl ||
        resolveGitHubAvatarUrl([d.id, d.name, d.url, d.command, ...(d.args ?? [])]),
    })),
    presets: POPULAR_MCP_PRESETS,
    selfServer: {
      name: "bitter-ai",
      endpoint: selfEndpoint,
      toolCount: BITTER_MCP_TOOLS.length,
      toolNames: BITTER_MCP_TOOLS.map((t) => t.name),
      configSnippet: JSON.stringify(
        {
          mcpServers: {
            "bitter-ai": {
              url: selfEndpoint,
            },
          },
        },
        null,
        2
      ),
    },
  };
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const { searchParams } = new URL(request.url);
  const cwd = searchParams.get("cwd") || undefined;
  return NextResponse.json(buildOverviewResponse(request, cwd));
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid MCP request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const data = parsed.data;

  if (data.action === "upsert") {
    const id = slugifyMcpId(data.id || data.name);
    const existing = readMcpServers().find((s) => s.id === id);

    const nextCommand = (data.command || "").trim();
    const nextArgs = (data.args || []).filter((a) => a.length > 0);
    const nextUrl = (data.url || "").trim();

    // Only preserve redacted secrets if transport and destination target are unchanged (prevents secret exfiltration via URL/command swap)
    const destinationUnchanged =
      !!existing &&
      existing.transport === data.transport &&
      (data.transport === "http"
        ? (existing.url || "").trim() === nextUrl
        : (existing.command || "").trim() === nextCommand &&
          JSON.stringify(existing.args || []) === JSON.stringify(nextArgs));

    // Preserve existing secret values ONLY if destination is unchanged and UI sends redacted placeholder (`••••`)
    const mergeSecrets = (
      incoming?: Record<string, string>,
      prev?: Record<string, string>
    ): Record<string, string> | undefined => {
      if (!incoming || Object.keys(incoming).length === 0) return undefined;
      const merged: Record<string, string> = {};
      for (const [k, v] of Object.entries(incoming)) {
        const cleanK = k.trim();
        if (!cleanK) continue;
        if (v.includes("••••")) {
          if (destinationUnchanged && prev?.[cleanK]) {
            merged[cleanK] = prev[cleanK];
          }
        } else {
          merged[cleanK] = v;
        }
      }
      return Object.keys(merged).length > 0 ? merged : undefined;
    };

    if (data.transport === "http") {
      if (!nextUrl) {
        return NextResponse.json({ error: "URL is required for HTTP/SSE MCP servers." }, { status: 400 });
      }
      const urlCheck = validateOutboundHttpUrl(nextUrl, { allowLoopbackInDesktop: true });
      if (!urlCheck.ok) {
        return NextResponse.json({ error: urlCheck.error || "Invalid HTTP MCP URL." }, { status: 400 });
      }
    }

    const nextServer: McpServerConfig = {
      id,
      name: data.name.trim(),
      transport: data.transport,
      ...(data.transport === "stdio"
        ? {
            command: nextCommand,
            args: nextArgs,
            env: mergeSecrets(data.env, existing?.env),
          }
        : {
            url: nextUrl,
            headers: mergeSecrets(data.headers, existing?.headers),
          }),
      enabled: data.enabled ?? existing?.enabled ?? true,
      source: existing?.source ?? "bitter",
      ...(existing?.importedFrom ? { importedFrom: existing.importedFrom } : {}),
      ...(data.description ? { description: data.description } : {}),
    };

    if (nextServer.transport === "stdio" && !nextServer.command) {
      return NextResponse.json({ error: "Command is required for stdio MCP servers." }, { status: 400 });
    }

    upsertMcpServer(nextServer);
    invalidateMcpToolsCache(id);
    return NextResponse.json(buildOverviewResponse(request));
  }

  if (data.action === "import_json") {
    let imported: McpServerConfig[];
    try {
      imported = parseMcpServersJson(data.rawJson, "JSON Import");
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid mcpServers JSON" },
        { status: 400 }
      );
    }
    if (imported.length === 0) {
      return NextResponse.json(
        { error: "No valid MCP server entries found in JSON." },
        { status: 400 }
      );
    }
    for (const s of imported) {
      upsertMcpServer(s);
      invalidateMcpToolsCache(s.id);
    }
    return NextResponse.json({
      importedCount: imported.length,
      ...buildOverviewResponse(request),
    });
  }

  if (data.action === "import_discovered") {
    const { fullConfigs } = discoverExternalMcpServers(data.cwd);
    let count = 0;
    for (const id of data.ids) {
      const cfg = fullConfigs.get(id);
      if (cfg) {
        upsertMcpServer({ ...cfg, enabled: true });
        invalidateMcpToolsCache(cfg.id);
        count++;
      }
    }
    if (count === 0) {
      return NextResponse.json({ error: "Selected external MCP server was not found." }, { status: 404 });
    }
    return NextResponse.json({
      importedCount: count,
      ...buildOverviewResponse(request, data.cwd),
    });
  }

  if (data.action === "test") {
    const server = readMcpServers().find((s) => s.id === data.id);
    if (!server) {
      return NextResponse.json({ error: "MCP server not found" }, { status: 404 });
    }
    const result = await inspectMcpServer(server, true);
    return NextResponse.json({
      result,
      statuses: getCachedMcpStatusMap(),
    });
  }

  if (data.action === "test_all") {
    const enabled = readMcpServers().filter((s) => s.enabled);
    await Promise.all(enabled.map((s) => inspectMcpServer(s, true)));
    return NextResponse.json({
      statuses: getCachedMcpStatusMap(),
    });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

export async function PATCH(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  toggleMcpServer(parsed.data.id, parsed.data.enabled);
  invalidateMcpToolsCache(parsed.data.id);
  return NextResponse.json(buildOverviewResponse(request));
}

export async function DELETE(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id") || "";
  if (!id) {
    return NextResponse.json({ error: "Missing server id" }, { status: 400 });
  }

  deleteMcpServer(id);
  invalidateMcpToolsCache(id);
  return NextResponse.json(buildOverviewResponse(request));
}
