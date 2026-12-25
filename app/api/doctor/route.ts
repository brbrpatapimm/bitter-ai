import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { fetchLiveModels, getFreeLlmBaseUrl } from "@/lib/llm";
import { pickSmartestModel } from "@/lib/models";
import { loadProjectInstructions, readAgentPreferences, readMemoryContent } from "@/lib/agent-context";
import { listAllSkills } from "@/lib/skills-store";
import { readMcpServers } from "@/lib/mcp-store";
import { readMonitorSettings } from "@/lib/screen-monitor";
import { detectSandboxCapabilities } from "@/lib/sandbox-exec";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { getSwallowedErrorSummary } from "@/lib/metrics/swallowed-errors";
import { BITTER_APP_VERSION } from "@/lib/app-version";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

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
  const wsMem = readMemoryContent("workspace", workspaceId, { allowLegacyMigration: false });
  const skills = listAllSkills(cwd);
  const enabledSkills = skills.filter((s) => s.enabled);
  const mcpServers = readMcpServers();
  const enabledMcp = mcpServers.filter((s) => s.enabled);
  const monitor = readMonitorSettings();
  const sandboxCaps = detectSandboxCapabilities();
  const sandboxRuntime = sandboxCaps.dockerAvailable
    ? "docker"
    : sandboxCaps.wslAvailable
      ? "wsl"
      : "local";
  const repoBrief = buildRepoOperationalBrief(workspaceId, { cwd });
  const swallowedErrors = getSwallowedErrorSummary();
  const swallowedLabel =
    swallowedErrors.total > 0
      ? `${swallowedErrors.total} captured (${Object.entries(swallowedErrors.bySubsystem)
          .slice(0, 5)
          .map(([k, v]) => `${k}:${v}`)
          .join(", ")})`
      : "0 captured";

  const report = [
    `### Bitter AI Doctor Diagnostic (v${BITTER_APP_VERSION})`,
    "",
    `- **LLM Router**: \`${getFreeLlmBaseUrl()}\` — ${liveCatalog.live ? "Connected" : "Fallback catalog"} (${readyCount} models ready)`,
    `- **Smartest Auto-Selected LLM**: \`${smartest?.name || smartest?.id || "auto"}\``,
    `- **Active Directory**: \`${cwd || (isLocalDesktopRuntime() ? "(no workspace selected)" : "(cloud workspace)")}\``,
    `- **Core Intelligence Stack**: Persistent TS LSP · Hybrid Semantic+BM25+AST RRF Search · Two-Tier Compaction (\`/compact\`) · Fast-Scout · Cross-Synthesis Worktree Tournament · Adversarial Diff Critic`,
    `- **Repo Operational Self-Learning**: ${repoBrief.count} active repo rule(s) (${repoBrief.chars} chars)`,
    `- **Execution Sandbox**: \`${sandboxRuntime}\` ${sandboxRuntime === "local" ? "(install Docker Desktop or WSL2 for full `--network=none` container isolation)" : "(hardened isolation ready)"}`,
    `- **Project Instructions**: ${
      instructionFiles.length > 0
        ? instructionFiles.map((f) => `\`${f.label}\` (${f.charCount} chars)`).join(", ")
        : "None found (create `BITTER.md`, `AGENTS.md`, or `CLAUDE.md` in project root)"
    }`,
    `- **Auto-Memory**: ${prefs.autoMemoryEnabled ? "Enabled" : "Disabled"} · Global (${globalMem ? globalMem.split("\n").length : 0} notes), Workspace (${wsMem ? wsMem.split("\n").length : 0} notes)`,
    `- **Thinking & Style**: Effort \`${prefs.defaultEffort.toUpperCase()}\` · Style \`${prefs.outputStyle}\``,
    `- **Extensions**: ${enabledSkills.length}/${skills.length} Skills active · ${enabledMcp.length}/${mcpServers.length} MCP servers enabled`,
    `- **Screen Monitor**: ${monitor.enabled ? `Active (${monitor.intervalSec}s interval)` : "Off (on-demand screenshot tool ready)"}`,
    `- **Swallowed Errors**: ${swallowedLabel}`,
  ].join("\n");

  return NextResponse.json({ ok: true, report, swallowedErrors });
}
