import "server-only";

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import { extractSemver } from "./cli-env";
import {
  AGY_MODELS_CACHE_TTL_MS,
  FALLBACK_AGY_MODELS,
  getAgyModelsCache,
  getAgyModelsInFlight,
  getCachedCliVersion,
  setAgyModelsCache,
  setAgyModelsInFlight,
  setCachedCliVersion,
} from "./runtime";
import type { AgyModelEntry } from "./types";

const execFileAsync = promisify(execFile);

export async function detectAgyVersion(): Promise<string | null> {
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return null;
  const cached = getCachedCliVersion("gemini");
  if (cached) return cached;
  try {
    const { stdout, stderr } = await execFileAsync(agyBin, ["--version"], {
      timeout: 5000,
      windowsHide: true,
    });
    const ver = extractSemver(`${stdout}\n${stderr}`);
    if (ver) {
      setCachedCliVersion("gemini", ver);
      return ver;
    }
  } catch {
    // Ignore failure
  }
  return null;
}

function parseAgyModelsStdout(stdout: string): AgyModelEntry[] {
  const found: AgyModelEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tabIdx = line.indexOf("\t");
    const id = (tabIdx >= 0 ? line.slice(0, tabIdx) : line.split(/\s+/)[0] || "").trim();
    if (!id || id.startsWith("-") || seen.has(id)) continue;
    if (!/^[a-z0-9][a-z0-9._:/-]{1,80}$/i.test(id)) continue;
    const label = (tabIdx >= 0 ? line.slice(tabIdx + 1) : "").trim() || id;
    seen.add(id);
    found.push({ id, label });
  }
  return found;
}

export async function discoverAgyModels(forceRefresh = false): Promise<AgyModelEntry[]> {
  const cached = getAgyModelsCache();
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < AGY_MODELS_CACHE_TTL_MS) {
    return cached.models;
  }
  const inFlight = getAgyModelsInFlight();
  if (!forceRefresh && inFlight) {
    return inFlight;
  }
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return [];

  const task = (async (): Promise<AgyModelEntry[]> => {
    try {
      const { stdout } = await execFileAsync(agyBin, ["models"], {
        timeout: 12_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      const found = parseAgyModelsStdout(stdout);
      const list = found.length > 0 ? found : FALLBACK_AGY_MODELS;
      setAgyModelsCache(list);
      return list;
    } catch {
      const fallback = getAgyModelsCache()?.models ?? FALLBACK_AGY_MODELS;
      setAgyModelsCache(fallback);
      return fallback;
    }
  })();

  setAgyModelsInFlight(task);
  void task.finally(() => {
    if (getAgyModelsInFlight() === task) {
      setAgyModelsInFlight(null);
    }
  });
  return task;
}

export async function warmAgyMetadata(): Promise<void> {
  if (!resolveAgyBinaryPath()) return;
  await Promise.allSettled([detectAgyVersion(), discoverAgyModels(false)]);
}
