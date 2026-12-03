import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { fetchLiveModels, getFreeLlmBaseUrl } from "@/lib/llm";
import { pickSmartestModel } from "@/lib/models";
import { loadProjectInstructions, readAgentPreferences, readMemoryContent } from "@/lib/agent-context";
import { listAllSkills } from "@/lib/skills-store";
import { readMcpServers } from "@/lib/mcp-store";
import { readMonitorSettings } from "@/lib/screen-monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const cwd = searchParams.get("cwd") || undefined;
  const workspaceId = searchParams.get("workspaceId") || cwd || "default";

  const liveCatalog = await fetchLiveModels();
  const smartest = pickSmartestModel(liveCatalog.models);
  const readyCount = liveCatalog.models.filter((m) => m.available !== false && m.executionStatus === "ready").length;

  const { files: instructionFiles } = loadProjectInstructions(cwd);
  const prefs = readAgentPreferences();
  const globalMem = readMemoryContent("global");
  const wsMem = readMemoryContent("workspace", workspaceId);
  const skills = listAllSkills(cwd);
  const enabledSkills = skills.filter((s) => s.enabled);
  const mcpServers = readMcpServers();
  const enabledMcp = mcpServers.filter((s) => s.enabled);
  const monitor = readMonitorSettings();

  const report = [
    "### Bitter AI Doctor Diagnostic",
    "",
    `- **LLM Router**: \`${getFreeLlmBaseUrl()}\` — ${liveCatalog.live ? "Connected" : "Fallback catalog"} (${readyCount} models ready)`,
    `- **Smartest Auto-Selected LLM**: \`${smartest?.name || smartest?.id || "auto"}\``,
    `- **Active Directory**: \`${cwd || "(cloud workspace)"}\``,
    `- **Project Instructions**: ${
      instructionFiles.length > 0
        ? instructionFiles.map((f) => `\`${f.label}\` (${f.charCount} chars)`).join(", ")
        : "None found (create `BITTER.md`, `AGENTS.md`, or `CLAUDE.md` in project root)"
    }`,
    `- **Auto-Memory**: ${prefs.autoMemoryEnabled ? "Enabled" : "Disabled"} · Global (${globalMem ? globalMem.split("\n").length : 0} notes), Workspace (${wsMem ? wsMem.split("\n").length : 0} notes)`,
    `- **Thinking & Style**: Effort \`${prefs.defaultEffort.toUpperCase()}\` · Style \`${prefs.outputStyle}\``,
    `- **Extensions**: ${enabledSkills.length}/${skills.length} Skills active · ${enabledMcp.length}/${mcpServers.length} MCP servers enabled`,
    `- **Screen Monitor**: ${monitor.enabled ? `Active (${monitor.intervalSec}s interval)` : "Off (on-demand screenshot tool ready)"}`,
  ].join("\n");

  return NextResponse.json({ ok: true, report });
}
