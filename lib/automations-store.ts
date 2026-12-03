import "server-only";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { getBitterDataDir } from "@/lib/mcp-store";
import { fetchLiveModels, getFreeLlmClient } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";
import { runDeepResearch, isDeepResearchPrompt } from "@/lib/deep-research";
import { runWebSearch } from "@/lib/web-tools";
import { runGitInspect } from "@/lib/project-intel";
import type { ScheduledAutomationItem } from "@/lib/types";

function getAutomationsPath(): string {
  const dir = getBitterDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "automations.json");
}

export function listAutomations(): ScheduledAutomationItem[] {
  const filePath = getAutomationsPath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as ScheduledAutomationItem[]) : [];
  } catch {
    return [];
  }
}

function saveAutomations(items: ScheduledAutomationItem[]): void {
  fs.writeFileSync(getAutomationsPath(), JSON.stringify(items, null, 2), "utf8");
}

export function createAutomation(input: {
  name: string;
  prompt: string;
  intervalMinutes: number;
  workspaceCwd?: string;
}): ScheduledAutomationItem {
  const list = listAutomations();
  const item: ScheduledAutomationItem = {
    id: `auto_${randomUUID().slice(0, 10)}`,
    name: input.name.trim().slice(0, 80) || "Scheduled Routine",
    prompt: input.prompt.trim().slice(0, 1500),
    intervalMinutes: Math.max(5, Math.min(10080, Math.round(input.intervalMinutes || 60))),
    enabled: true,
    workspaceCwd: input.workspaceCwd?.trim() || undefined,
    createdAt: new Date().toISOString(),
    lastRunAt: null,
    lastStatus: "idle",
    lastOutput: null,
    runCount: 0,
  };
  list.unshift(item);
  saveAutomations(list.slice(0, 30));
  return item;
}

export function updateAutomation(
  id: string,
  patch: Partial<Pick<ScheduledAutomationItem, "name" | "prompt" | "intervalMinutes" | "enabled">>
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
  };
  saveAutomations(list);
  return list[idx];
}

export function deleteAutomation(id: string): boolean {
  const list = listAutomations();
  const next = list.filter((i) => i.id !== id);
  if (next.length === list.length) return false;
  saveAutomations(next);
  return true;
}

export function getDueAutomations(): ScheduledAutomationItem[] {
  const now = Date.now();
  return listAutomations().filter((item) => {
    if (!item.enabled || item.lastStatus === "running") return false;
    if (!item.lastRunAt) return false; // Wait one interval after creation unless user clicks Run Now
    const lastMs = Date.parse(item.lastRunAt);
    if (Number.isNaN(lastMs)) return false;
    return now - lastMs >= item.intervalMinutes * 60_000;
  });
}

function recordAutomationState(
  id: string,
  patch: Partial<Pick<ScheduledAutomationItem, "lastRunAt" | "lastStatus" | "lastOutput" | "runCount">>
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

  recordAutomationState(id, { lastStatus: "running" });

  try {
    const contextChunks: string[] = [];
    const low = item.prompt.toLowerCase();

    if (item.workspaceCwd && /\b(git|repo|workspace|proyek|project|status|branch|commit)\b/i.test(low)) {
      const gitSt = await runGitInspect(item.workspaceCwd, "status").catch(() => null);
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
      const ws = await runWebSearch(item.prompt, 5).catch(() => null);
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
    const client = getFreeLlmClient();

    let outputText = "";
    for (const model of chain) {
      try {
        const resp = await client.chat.completions.create({
          model,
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
  }
}
