import "server-only";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { fetchLiveModels, getClientForModel } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";
import { runDeepResearch, isDeepResearchPrompt } from "@/lib/deep-research";
import { runWebSearch } from "@/lib/web-tools";
import { runGitInspect } from "@/lib/project-intel";
import type { ScheduledAutomationItem } from "@/lib/types";
import {
  claimScheduleOccurrence,
  evaluateScheduleDue,
  normalizeTimezone,
  previewUpcomingRuns,
  SCHEDULE_RUNTIME_SCOPE,
  updateScheduleOccurrenceState,
  type MissedRunPolicy,
} from "@/lib/automations/scheduler-engine";

function getAutomationsPath(): string {
  const dir = getBitterDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "automations.json");
}

const activeAutomationIds = new Set<string>();
let bootStaleRecovered = false;

export function listAutomations(): ScheduledAutomationItem[] {
  const filePath = getAutomationsPath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = readJsonFileSync<unknown>(filePath);
    const list = Array.isArray(parsed) ? (parsed as ScheduledAutomationItem[]) : [];
    // Recover stale "running" automations left behind by an unexpected app restart/crash
    if (!bootStaleRecovered) {
      bootStaleRecovered = true;
      let mutated = false;
      for (const item of list) {
        if (item.lastStatus === "running" && !activeAutomationIds.has(item.id)) {
          item.lastStatus = "idle";
          mutated = true;
        }
      }
      if (mutated) {
        try {
          saveAutomations(list);
        } catch {
          // Non-fatal
        }
      }
    }
    return list;
  } catch {
    return [];
  }
}

function saveAutomations(items: ScheduledAutomationItem[]): void {
  writeFileAtomicSync(getAutomationsPath(), JSON.stringify(items, null, 2));
}

export function createAutomation(input: {
  name: string;
  prompt: string;
  intervalMinutes: number;
  workspaceCwd?: string;
  timezone?: string;
  missedRunPolicy?: MissedRunPolicy;
  requiresApproval?: boolean;
  createdAt?: string;
}): ScheduledAutomationItem {
  const list = listAutomations();
  const createdAt = input.createdAt || new Date().toISOString();
  const intervalMinutes = Math.max(5, Math.min(10080, Math.round(input.intervalMinutes || 60)));
  const timezone = normalizeTimezone(input.timezone);
  const missedRunPolicy: MissedRunPolicy =
    input.missedRunPolicy === "catch_up_one" ? "catch_up_one" : "skip";
  const nowMs = Date.parse(createdAt) || Date.now();
  const nextRunAt = new Date(nowMs + intervalMinutes * 60_000).toISOString();

  const item: ScheduledAutomationItem = {
    id: `auto_${randomUUID().slice(0, 10)}`,
    name: input.name.trim().slice(0, 80) || "Scheduled Routine",
    prompt: input.prompt.trim().slice(0, 1500),
    intervalMinutes,
    enabled: true,
    paused: false,
    timezone,
    missedRunPolicy,
    requiresApproval: Boolean(input.requiresApproval),
    runtimeScope: SCHEDULE_RUNTIME_SCOPE,
    workspaceCwd: input.workspaceCwd?.trim() || undefined,
    createdAt,
    lastRunAt: null,
    nextRunAt,
    lastStatus: "idle",
    lastOutput: null,
    runCount: 0,
    activeJobId: null,
  };
  list.unshift(item);
  saveAutomations(list.slice(0, 30));
  return item;
}

export function updateAutomation(
  id: string,
  patch: Partial<
    Pick<
      ScheduledAutomationItem,
      "name" | "prompt" | "intervalMinutes" | "enabled" | "paused" | "timezone" | "missedRunPolicy" | "requiresApproval"
    >
  >
): ScheduledAutomationItem | null {
  const list = listAutomations();
  const idx = list.findIndex((i) => i.id === id);
  if (idx === -1) return null;
  list[idx] = {
    ...list[idx],
    ...(typeof patch.name === "string" ? { name: patch.name.trim().slice(0, 80) } : {}),
    ...(typeof patch.prompt === "string" ? { prompt: patch.prompt.trim().slice(0, 1500) } : {}),
    ...(typeof patch.intervalMinutes === "number"
      ? { intervalMinutes: Math.max(5, Math.min(10080, Math.round(patch.intervalMinutes))) }
      : {}),
    ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
    ...(typeof patch.paused === "boolean" ? { paused: patch.paused } : {}),
    ...(typeof patch.timezone === "string" ? { timezone: normalizeTimezone(patch.timezone) } : {}),
    ...(patch.missedRunPolicy ? { missedRunPolicy: patch.missedRunPolicy } : {}),
    ...(typeof patch.requiresApproval === "boolean"
      ? { requiresApproval: patch.requiresApproval }
      : {}),
  };
  saveAutomations(list);
  return list[idx];
}

export function pauseAutomation(id: string): ScheduledAutomationItem | null {
  return updateAutomation(id, { paused: true });
}

export function resumeAutomation(id: string): ScheduledAutomationItem | null {
  return updateAutomation(id, { paused: false, enabled: true });
}

export function stopAutomation(id: string): ScheduledAutomationItem | null {
  activeAutomationIds.delete(id);
  return recordAutomationState(id, {
    lastStatus: "stopped",
    activeJobId: null,
  });
}

export function previewAutomationRuns(
  id: string,
  count = 3,
  nowMs = Date.now()
): Array<{ utcIso: string; localFormatted: string }> {
  const item = listAutomations().find((a) => a.id === id);
  if (!item) return [];
  return previewUpcomingRuns({
    schedule: {
      id: item.id,
      intervalMinutes: item.intervalMinutes,
      timezone: item.timezone,
      enabled: item.enabled,
      paused: item.paused,
      createdAt: item.createdAt,
      lastRunAt: item.lastRunAt ?? null,
      missedRunPolicy: item.missedRunPolicy,
    },
    nowMs,
    count,
  });
}

export function deleteAutomation(id: string): boolean {
  const list = listAutomations();
  const next = list.filter((i) => i.id !== id);
  if (next.length === list.length) return false;
  saveAutomations(next);
  return true;
}

export function getDueAutomations(nowMs = Date.now()): ScheduledAutomationItem[] {
  return listAutomations().filter((item) => {
    if (!item.enabled || item.paused || item.lastStatus === "running" || activeAutomationIds.has(item.id)) {
      return false;
    }
    const anchorIso = item.lastRunAt || item.createdAt;
    if (!anchorIso) return false;
    const evalRes = evaluateScheduleDue({
      schedule: {
        id: item.id,
        intervalMinutes: item.intervalMinutes,
        timezone: item.timezone,
        enabled: item.enabled,
        paused: item.paused,
        createdAt: item.createdAt,
        lastRunAt: item.lastRunAt ?? null,
        missedRunPolicy: item.missedRunPolicy,
      },
      nowMs,
    });
    return Boolean(evalRes.dueOccurrenceIso);
  });
}

/**
 * Explicit authorized scheduler tick that atomically claims each due
 * `(ownerId, scheduleId, scheduledOccurrenceIso)` slot in SQLite so multiple
 * tabs or processes never execute the same occurrence twice.
 */
export async function tickDueAutomations(params: {
  ownerId: string;
  nowMs?: number;
  dryRun?: boolean;
  maxPerTick?: number;
}): Promise<{
  ranIds: string[];
  awaitingApprovalIds: string[];
  skippedDuplicateIds: string[];
}> {
  const nowMs = params.nowMs ?? Date.now();
  const maxPerTick = Math.max(1, Math.min(10, params.maxPerTick ?? 2));
  const ranIds: string[] = [];
  const awaitingApprovalIds: string[] = [];
  const skippedDuplicateIds: string[] = [];

  for (const item of listAutomations()) {
    if (ranIds.length + awaitingApprovalIds.length >= maxPerTick) break;
    if (!item.enabled || item.paused || item.lastStatus === "running" || activeAutomationIds.has(item.id)) {
      continue;
    }
    const evalRes = evaluateScheduleDue({
      schedule: {
        id: item.id,
        intervalMinutes: item.intervalMinutes,
        timezone: item.timezone,
        enabled: item.enabled,
        paused: item.paused,
        createdAt: item.createdAt,
        lastRunAt: item.lastRunAt ?? null,
        missedRunPolicy: item.missedRunPolicy,
        requiresApproval: item.requiresApproval,
        workspaceCwd: item.workspaceCwd,
      },
      nowMs,
    });
    if (!evalRes.dueOccurrenceIso) continue;

    const claim = claimScheduleOccurrence({
      schedule: {
        id: item.id,
        intervalMinutes: item.intervalMinutes,
        timezone: item.timezone,
        enabled: item.enabled,
        paused: item.paused,
        createdAt: item.createdAt,
        lastRunAt: item.lastRunAt ?? null,
        missedRunPolicy: item.missedRunPolicy,
        requiresApproval: item.requiresApproval,
        workspaceCwd: item.workspaceCwd,
      },
      ownerId: params.ownerId,
      scheduledForIso: evalRes.dueOccurrenceIso,
      nowMs,
    });

    if (!claim.claimed) {
      skippedDuplicateIds.push(item.id);
      continue;
    }

    if (claim.occurrence.state === "awaiting_approval") {
      recordAutomationState(item.id, {
        lastStatus: "awaiting_approval",
        nextRunAt: new Date(evalRes.nextRunAtMs).toISOString(),
        activeJobId: claim.occurrence.jobId,
      });
      awaitingApprovalIds.push(item.id);
      continue;
    }

    if (params.dryRun) {
      updateScheduleOccurrenceState({
        occurrenceKey: claim.occurrence.occurrenceKey,
        state: "completed",
        nowMs,
      });
      recordAutomationState(item.id, {
        lastRunAt: new Date(nowMs).toISOString(),
        nextRunAt: new Date(evalRes.nextRunAtMs).toISOString(),
        lastStatus: "ok",
        lastOutput: "Dry-run occurrence claimed.",
        runCount: (item.runCount || 0) + 1,
        activeJobId: null,
      });
      ranIds.push(item.id);
      continue;
    }

    recordAutomationState(item.id, {
      activeJobId: claim.occurrence.jobId,
      nextRunAt: new Date(evalRes.nextRunAtMs).toISOString(),
    });
    const executed = await executeAutomationById(item.id);
    updateScheduleOccurrenceState({
      occurrenceKey: claim.occurrence.occurrenceKey,
      state: executed?.lastStatus === "ok" ? "completed" : "failed",
      error: executed?.lastStatus === "error" ? executed.lastOutput ?? "Failed" : null,
      nowMs: Date.now(),
    });
    ranIds.push(item.id);
  }

  return { ranIds, awaitingApprovalIds, skippedDuplicateIds };
}

function recordAutomationState(
  id: string,
  patch: Partial<
    Pick<
      ScheduledAutomationItem,
      "lastRunAt" | "lastStatus" | "lastOutput" | "runCount" | "nextRunAt" | "activeJobId"
    >
  >
): ScheduledAutomationItem | null {
  const list = listAutomations();
  const idx = list.findIndex((i) => i.id === id);
  if (idx === -1) return null;
  list[idx] = { ...list[idx], ...patch };
  saveAutomations(list);
  return list[idx];
}

/**
 * Executes a scheduled automation routine in the background using live web search /
 * deep research / workspace git inspection + fast LLM synthesis.
 */
export async function executeAutomationById(id: string): Promise<ScheduledAutomationItem | null> {
  const item = listAutomations().find((a) => a.id === id);
  if (!item) return null;

  activeAutomationIds.add(id);
  recordAutomationState(id, { lastStatus: "running" });

  try {
    const contextChunks: string[] = [];
    const low = item.prompt.toLowerCase();

    if (item.workspaceCwd && /\b(git|repo|workspace|proyek|project|status|branch|commit)\b/i.test(low)) {
      const gitSt = await runGitInspect(item.workspaceCwd, "status").catch((err) => {
        reportSwallowedError("automations", "git_inspect_context", err);
        return null;
      });
      if (gitSt?.output) {
        contextChunks.push(`Workspace Git Status (${item.workspaceCwd}):\n${gitSt.output.slice(0, 1800)}`);
      }
    }

    if (isDeepResearchPrompt(item.prompt)) {
      const dr = await runDeepResearch(item.prompt, { maxSources: 4 });
      if (dr.ok && dr.evidenceBlock) {
        contextChunks.push(`Live Deep Research Sources:\n${dr.evidenceBlock.slice(0, 5000)}`);
      }
    } else if (/\b(berita|news|harga|price|cuaca|weather|tren|trend|terbaru|latest|update|rilis|release|ai)\b/i.test(low)) {
      const ws = await runWebSearch(item.prompt, 5).catch((err) => {
        reportSwallowedError("automations", "web_search_context", err);
        return null;
      });
      if (ws?.results?.length) {
        contextChunks.push(
          "Live Web Results:\n" +
            ws.results
              .slice(0, 5)
              .map((r, i) => `[${i + 1}] ${r.title} (${r.url}): ${r.snippet}`)
              .join("\n")
        );
      }
    }

    const catalog = await fetchLiveModels();
    const chain = resolveModelChain("fast", catalog.models).slice(0, 3);

    let outputText = "";
    for (const model of chain) {
      try {
        const { client, upstreamModel } = getClientForModel(model);
        const resp = await client.chat.completions.create({
          model: upstreamModel,
          max_tokens: 700,
          messages: [
            {
              role: "system",
              content:
                "You are Bitter AI running a scheduled background routine. Produce a crisp, high-signal summary in the same language as the prompt. Include clickable markdown source links if live data was provided.",
            },
            {
              role: "user",
              content:
                contextChunks.length > 0
                  ? `${item.prompt}\n\n<live_context>\n${contextChunks.join("\n\n")}\n</live_context>`
                  : item.prompt,
            },
          ],
        });
        const text = resp.choices?.[0]?.message?.content?.trim() || "";
        if (text) {
          outputText = text;
          break;
        }
      } catch {
        // Try next fast candidate
      }
    }

    if (!outputText) {
      throw new Error("No model responded for scheduled routine.");
    }

    return recordAutomationState(id, {
      lastRunAt: new Date().toISOString(),
      lastStatus: "ok",
      lastOutput: outputText.slice(0, 6000),
      runCount: (item.runCount || 0) + 1,
    });
  } catch (err) {
    return recordAutomationState(id, {
      lastRunAt: new Date().toISOString(),
      lastStatus: "error",
      lastOutput: err instanceof Error ? err.message : "Routine execution failed",
      runCount: (item.runCount || 0) + 1,
    });
  } finally {
    activeAutomationIds.delete(id);
  }
}
