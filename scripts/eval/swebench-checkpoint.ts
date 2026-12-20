import fs from "node:fs";
import path from "node:path";
import type { EvalCheckpointFile, EvalManifest, SweTaskEvalResult } from "./swebench-types";
import { EVAL_MANIFEST_SCHEMA_VERSION } from "./swebench-manifest";

export function resultAttemptKey(result: Pick<SweTaskEvalResult, "id" | "trial">): string {
  const trial = typeof result.trial === "number" && Number.isInteger(result.trial) ? result.trial : 1;
  return `${trial}:${result.id}`;
}

export function dedupeEvalResults(results: SweTaskEvalResult[]): {
  unique: SweTaskEvalResult[];
  duplicateDropped: number;
} {
  const map = new Map<string, SweTaskEvalResult>();
  let duplicateDropped = 0;
  for (const row of results) {
    const key = resultAttemptKey(row);
    if (map.has(key)) {
      duplicateDropped += 1;
      continue;
    }
    map.set(key, row);
  }
  return { unique: Array.from(map.values()), duplicateDropped };
}

export function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function checkpointPathForOutput(outputPath: string): string {
  if (outputPath.endsWith(".json")) {
    return `${outputPath.slice(0, -5)}.checkpoint.jsonl`;
  }
  return `${outputPath}.checkpoint.jsonl`;
}

export function appendTaskCheckpoint(
  checkpointFile: string,
  manifest: EvalManifest,
  result: SweTaskEvalResult
): void {
  fs.mkdirSync(path.dirname(checkpointFile), { recursive: true });
  const line = JSON.stringify({
    type: "result",
    runId: manifest.runId,
    recordedAt: new Date().toISOString(),
    result,
  });
  fs.appendFileSync(checkpointFile, `${line}\n`, "utf8");
}

export function writeManifestCheckpoint(checkpointFile: string, manifest: EvalManifest): void {
  fs.mkdirSync(path.dirname(checkpointFile), { recursive: true });
  if (!fs.existsSync(checkpointFile)) {
    const header = JSON.stringify({ type: "manifest", manifest });
    fs.writeFileSync(checkpointFile, `${header}\n`, "utf8");
  }
}

export function loadCheckpointedResults(checkpointFile: string): {
  manifest: EvalManifest | null;
  results: SweTaskEvalResult[];
  duplicateDropped: number;
  corruptedLines: number;
  mismatchedRunLines: number;
} {
  if (!fs.existsSync(checkpointFile)) {
    return { manifest: null, results: [], duplicateDropped: 0, corruptedLines: 0, mismatchedRunLines: 0 };
  }
  const lines = fs.readFileSync(checkpointFile, "utf8").split(/\r?\n/).filter(Boolean);
  let manifest: EvalManifest | null = null;
  const rawResults: SweTaskEvalResult[] = [];
  let corruptedLines = 0;
  let mismatchedRunLines = 0;

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as
        | { type: "manifest"; manifest: EvalManifest }
        | { type: "result"; runId?: string; result: SweTaskEvalResult };
      if (parsed.type === "manifest" && parsed.manifest) {
        manifest = parsed.manifest;
      } else if (parsed.type === "result" && parsed.result && parsed.result.id) {
        if (manifest && parsed.runId && parsed.runId !== manifest.runId) {
          mismatchedRunLines += 1;
          continue;
        }
        rawResults.push(parsed.result);
      }
    } catch {
      // Tolerate a truncated trailing line after an abrupt crash
      corruptedLines += 1;
    }
  }

  const deduped = dedupeEvalResults(rawResults);
  return {
    manifest,
    results: deduped.unique,
    duplicateDropped: deduped.duplicateDropped,
    corruptedLines,
    mismatchedRunLines,
  };
}

export function saveCheckpointSnapshot(
  outputPath: string,
  manifest: EvalManifest,
  results: SweTaskEvalResult[]
): void {
  const deduped = dedupeEvalResults(results);
  const payload: EvalCheckpointFile = {
    schemaVersion: EVAL_MANIFEST_SCHEMA_VERSION,
    manifest,
    results: deduped.unique,
    updatedAt: new Date().toISOString(),
  };
  writeFileAtomic(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
}
