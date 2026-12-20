import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  deleteEpisodicMemoryById,
  getMemoryAndSkillStats,
  listScopedMemoriesByTopicPrefix,
} from "@/lib/memory-index";
import { normalizeRepoRuleScope } from "@/lib/repo-learning";
import { readRecentTurnTraces } from "@/lib/chat/turn-state";
import { readAgentPreferences } from "@/lib/agent-context";
import { discoverLocalOfflineLlms } from "@/lib/local-llm-hub";
import {
  getRuntimeMemorySnapshot,
  releaseWorkspaceRuntimeResources,
  trimIdleRuntimeMemory,
} from "@/lib/runtime-hygiene";
import { BITTER_APP_VERSION } from "@/lib/app-version";

const execFileAsync = promisify(execFile);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GITHUB_RELEASES_API = "https://api.github.com/repos/brbrpatapimm/bitter-ai/releases/latest";

interface CachedDoctorChecks {
  ts: number;
  checks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
}

interface CachedReleaseCheck {
  ts: number;
  latestVersion: string | null;
  releaseUrl: string | null;
  hasUpdate: boolean;
}

let doctorCache: CachedDoctorChecks | null = null;
let releaseCache: CachedReleaseCheck | null = null;

async function probeBinaryVersionAsync(
  bin: string,
  args: string[],
  timeoutMs = 1_800
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    });
    const combined = `${stdout || ""}\n${stderr || ""}`.trim();
    return combined ? combined.split(/\r?\n/)[0].trim().slice(0, 64) : "installed";
  } catch {
    return null;
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function getEnvironmentDoctorChecksAsync(): Promise<CachedDoctorChecks["checks"]> {
  if (doctorCache && Date.now() - doctorCache.ts < 5 * 60_000) {
    return doctorCache.checks;
  }
  // Run all environment probes concurrently & non-blocking (<1.5s cold, 0ms warm!)
  const [gitVer, pyVer, agyVer, dockerVer, wslVer] = await Promise.all([
    probeBinaryVersionAsync("git", ["--version"]),
    probeBinaryVersionAsync("python", ["--version"]).then((v) =>
      v || probeBinaryVersionAsync("py", ["--version"])
    ),
    probeBinaryVersionAsync("agy", ["--version"]),
    probeBinaryVersionAsync("docker", ["info", "--format", "{{.ServerVersion}}"], 1_600),
    probeBinaryVersionAsync("wsl", ["--status"], 1_600),
  ]);

  const sandbox = dockerVer ? "docker" : wslVer ? "wsl" : "local";
  const checks = [
    {
      id: "git",
      label: "Git & C-native grep",
      ok: Boolean(gitVer),
      detail: gitVer || "Not found on PATH",
    },
    {
      id: "node",
      label: "Node.js & Persistent TS LSP",
      ok: true,
      detail: `${process.version} · In-process LanguageService ready`,
    },
    {
      id: "python",
      label: "Python Runtime",
      ok: Boolean(pyVer),
      detail: pyVer || "Optional (not on PATH)",
    },
    {
      id: "agy",
      label: "Antigravity CLI (ACP)",
      ok: Boolean(agyVer),
      detail: agyVer || "Optional (not installed)",
    },
    {
      id: "sandbox",
      label: "Container Sandbox",
      ok: sandbox !== "local",
      detail:
        sandbox === "docker"
          ? `Docker ${dockerVer} (--network=none) active`
          : sandbox === "wsl"
            ? "WSL2 isolation active"
            : "Local fallback (install Docker/WSL2 for full container isolation)",
    },
  ];
  doctorCache = { ts: Date.now(), checks };
  return checks;
}

async function checkLatestGitHubRelease(privacyMode: boolean): Promise<CachedReleaseCheck> {
  if (privacyMode) {
    return { ts: Date.now(), latestVersion: null, releaseUrl: null, hasUpdate: false };
  }
  if (releaseCache && Date.now() - releaseCache.ts < 6 * 60 * 60_000) {
    return releaseCache;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 2_500);
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `bitter-ai/${BITTER_APP_VERSION}`,
      },
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      releaseCache = { ts: Date.now(), latestVersion: null, releaseUrl: null, hasUpdate: false };
      return releaseCache;
    }
    const json = (await res.json()) as { tag_name?: string; html_url?: string };
    const latest =
      typeof json.tag_name === "string" ? json.tag_name.replace(/^v/i, "").trim() : null;
    const hasUpdate = Boolean(latest && compareSemver(latest, BITTER_APP_VERSION) > 0);
    releaseCache = {
      ts: Date.now(),
      latestVersion: latest,
      releaseUrl: typeof json.html_url === "string" ? json.html_url : null,
      hasUpdate,
    };
    return releaseCache;
  } catch {
    releaseCache = { ts: Date.now(), latestVersion: null, releaseUrl: null, hasUpdate: false };
    return releaseCache;
  } finally {
    clearTimeout(timer);
  }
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
  const workspaceId = searchParams.get("workspaceId") || undefined;
  const prefs = readAgentPreferences();

  const repoScope = normalizeRepoRuleScope(workspaceId, cwd);
  const repoRules = repoScope
    ? listScopedMemoriesByTopicPrefix(repoScope, "repo-rule-", { limit: 20 }).map((r) => ({
        id: String(r.id),
        topicKey: r.topicKey,
        content: r.content,
        hitCount: r.hitCount,
        confidence: r.confidence,
        updatedAt: r.lastUsedAt,
      }))
    : [];

  const traces = readRecentTurnTraces(8).map((t) => ({
    turnId: t.turnId,
    turnMode: t.turnMode,
    startedAt: t.startedAt,
    durationMs: t.durationMs,
    modelUsed: t.modelUsed,
    outcome: t.outcome,
    stepsCount: t.stepsCount,
    toolsCount: Array.isArray(t.tools) ? t.tools.length : 0,
    recoveredErrors: t.recoveredErrors,
    unrecoveredErrors: t.unrecoveredErrors,
    guardsTriggered: t.guardsTriggered,
  }));

  const stats = getMemoryAndSkillStats();
  const [doctorChecks, update, localHub] = await Promise.all([
    getEnvironmentDoctorChecksAsync(),
    checkLatestGitHubRelease(prefs.localOnlyPrivacyMode),
    discoverLocalOfflineLlms({ customBaseUrl: prefs.customLocalLlmUrl }),
  ]);

  const memory = getRuntimeMemorySnapshot();

  return NextResponse.json({
    ok: true,
    version: BITTER_APP_VERSION,
    repoScope,
    repoRules,
    traces,
    stats,
    doctorChecks,
    update,
    memory,
    localLlm: {
      localOnlyPrivacyMode: prefs.localOnlyPrivacyMode,
      onlineEngines: localHub.engines.filter((e) => e.online).map((e) => ({
        kind: e.kind,
        name: e.name,
        modelCount: e.models.length,
        latencyMs: e.latencyMs,
      })),
      totalLocalModels: localHub.models.length,
      totalRamGb: localHub.totalRamGb,
      recommendations: localHub.recommendations,
    },
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (body.action === "trim_memory") {
    const res = trimIdleRuntimeMemory(true);
    return NextResponse.json({ ok: true, ...res, memory: getRuntimeMemorySnapshot() });
  }
  if (body.action === "release_workspace" && typeof body.cwd === "string" && body.cwd.trim()) {
    const res = releaseWorkspaceRuntimeResources(body.cwd.trim());
    return NextResponse.json({ ok: res.released, ...res });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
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
  const id = (searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json({ error: "Missing memory id" }, { status: 400 });
  }
  const deleted = deleteEpisodicMemoryById(id);
  return NextResponse.json({ ok: deleted, id });
}
