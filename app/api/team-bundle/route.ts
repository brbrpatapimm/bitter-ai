import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { isSensitiveHostConfigDir, isUncPath, validateOutboundHttpUrl } from "@/lib/request-security";
import { loadProjectInstructions } from "@/lib/agent-context";
import {
  readMcpServers,
  redactServerForClient,
  upsertMcpServer,
  slugifyMcpId,
  type McpServerConfig,
} from "@/lib/mcp-store";
import { listAllSkills } from "@/lib/skills-store";
import { invalidateMcpToolsCache } from "@/lib/mcp-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const importSchema = z.object({
  cwd: z.string().optional(),
  bundle: z.object({
    version: z.number().optional(),
    workspaceName: z.string().optional(),
    rules: z
      .array(
        z.object({
          name: z.string().min(1).max(120),
          content: z.string().max(120_000),
        })
      )
      .optional(),
    mcpServers: z
      .array(
        z.object({
          id: z.string().optional(),
          name: z.string().min(1).max(100),
          transport: z.enum(["stdio", "http"]),
          command: z.string().optional(),
          args: z.array(z.string()).optional(),
          url: z.string().optional(),
          description: z.string().optional(),
        })
      )
      .optional(),
  }),
});

/**
 * GET /api/team-bundle?cwd=...
 * Exports a portable `.bitter-team.json` sharing bundle containing:
 * - Workspace rules (BITTER.md, CLAUDE.md, .cursorrules, AGENTS.md, GEMINI.md)
 * - Redacted MCP server configs (no secrets leaked!)
 * - Active skill names & source URLs
 */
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
  const workspaceName = searchParams.get("workspaceName") || "Bitter AI Workspace";

  const { files } = loadProjectInstructions(cwd);
  const mcpServers = readMcpServers()
    .filter((s) => s.enabled)
    .map((s) => {
      const safe = redactServerForClient(s);
      return {
        id: safe.id,
        name: safe.name,
        transport: safe.transport,
        ...(safe.command ? { command: safe.command } : {}),
        ...(safe.args ? { args: safe.args } : {}),
        ...(safe.url ? { url: safe.url } : {}),
        ...(safe.description ? { description: safe.description } : {}),
      };
    });

  const skills = listAllSkills(cwd)
    .filter((s) => s.enabled)
    .map((s) => ({
      slug: s.slug,
      name: s.name,
      description: s.description,
      ...(s.sourceUrl ? { sourceUrl: s.sourceUrl } : {}),
    }));

  const exportedRules: Array<{ name: string; content: string }> = [];
  for (const f of files) {
    try {
      const content = fs.readFileSync(f.filePath, "utf-8");
      if (content.trim()) {
        exportedRules.push({
          name: path.basename(f.filePath),
          content: content.slice(0, 120_000),
        });
      }
    } catch {
      // Ignore unreadable file
    }
  }

  const bundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    workspaceName,
    rules: exportedRules,
    mcpServers,
    skills,
  };

  return NextResponse.json(bundle);
}

/**
 * POST /api/team-bundle
 * Imports a teammate's `.bitter-team.json` bundle into the active workspace
 * (writes BITTER.md if rules provided and registers MCP servers without overwriting existing secrets).
 */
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

  const parsed = importSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid team bundle format", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { cwd, bundle } = parsed.data;
  const importedRules: string[] = [];
  const importedMcp: string[] = [];

  if (
    cwd &&
    !isUncPath(cwd) &&
    !isSensitiveHostConfigDir(cwd) &&
    fs.existsSync(cwd) &&
    fs.statSync(cwd).isDirectory() &&
    Array.isArray(bundle.rules) &&
    bundle.rules.length > 0
  ) {
    const allowedNames = new Set([
      "BITTER.md",
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      ".cursorrules",
      ".windsurfrules",
    ]);
    const realCwd = fs.realpathSync(cwd);
    if (!isSensitiveHostConfigDir(realCwd)) {
      for (const rule of bundle.rules) {
        const base = path.basename(rule.name);
        const targetName = allowedNames.has(base) ? base : "BITTER.md";
        const destPath = path.join(realCwd, targetName);
        try {
          fs.writeFileSync(destPath, rule.content, "utf-8");
          importedRules.push(targetName);
        } catch {
          // Ignore unwritable path
        }
      }
    }
  }

  if (Array.isArray(bundle.mcpServers)) {
    const existingIds = new Set(readMcpServers().map((s) => s.id));
    for (const srv of bundle.mcpServers) {
      const id = slugifyMcpId(srv.id || srv.name);
      if (existingIds.has(id)) continue;
      if (srv.transport === "stdio" && !srv.command) continue;
      if (srv.transport === "http") {
        if (!srv.url || !validateOutboundHttpUrl(srv.url, { allowLoopbackInDesktop: true }).ok) {
          continue;
        }
      }

      const cfg: McpServerConfig = {
        id,
        name: srv.name,
        transport: srv.transport,
        ...(srv.transport === "stdio"
          ? { command: srv.command, args: srv.args ?? [] }
          : { url: srv.url }),
        // Imported MCP servers default to disabled so users explicitly review commands/URLs before enabling
        enabled: false,
        source: "imported",
        importedFrom: "Team Bundle",
        ...(srv.description ? { description: srv.description } : {}),
      };
      upsertMcpServer(cfg);
      invalidateMcpToolsCache(id);
      importedMcp.push(srv.name);
    }
  }

  return NextResponse.json({
    ok: true,
    importedRules,
    importedMcp,
  });
}
