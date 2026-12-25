import fs from "node:fs";
import path from "node:path";

export interface StandardizedEvalMetrics {
  pass_rate: number;
  avg_tokens_in: number;
  avg_tokens_out: number;
  cache_hit_ratio: number;
  avg_tool_calls: number;
  avg_latency_ms: number;
  false_loop_breaks: number;
}

export interface StandardizedEvalReport {
  suite: "arena" | "optimizer" | "swebench" | "initiative";
  generatedAt: string;
  passed: number;
  total: number;
  metrics: StandardizedEvalMetrics;
}

export function getCliFlagValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : undefined;
}

export function getJsonReportPath(argv: string[]): string | undefined {
  return getCliFlagValue(argv, "report-json") ?? getCliFlagValue(argv, "json");
}

export function writeStandardEvalReport(filePath: string, report: StandardizedEvalReport): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}
