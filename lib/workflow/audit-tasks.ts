import "server-only";

import { invalidateEngineeringMetricsCache } from "@/lib/engineering-metrics";
import {
  createEngineeringTask,
  getWorkflowRun,
  listEngineeringTasks,
} from "@/lib/engineering-store";
import type { EngineeringTaskData } from "@/lib/types";

export function convertAuditRunToTasks(runId: string): {
  ok: boolean;
  created: EngineeringTaskData[];
  message: string;
} {
  const run = getWorkflowRun(runId);
  if (!run) return { ok: false, created: [], message: "Workflow run not found." };
  const existingTitles = new Set(
    listEngineeringTasks(run.workspaceId).map((t) => t.title.trim().toLowerCase())
  );
  const created: EngineeringTaskData[] = [];
  for (const finding of run.reviewFindings.slice(0, 10)) {
    const linePart = finding.line ? `:${finding.line}` : "";
    const title = `[${finding.severity.toUpperCase()}] ${finding.file}${linePart} — ${finding.issue}`.slice(
      0,
      160
    );
    if (existingTitles.has(title.toLowerCase())) continue;
    existingTitles.add(title.toLowerCase());
    const task = createEngineeringTask({
      workspaceId: run.workspaceId,
      title,
      description: `Source audit run: ${run.id}\nFile: ${finding.file}${linePart}\nIssue: ${finding.issue}\nSuggested fix: ${finding.fix}`,
      priority:
        finding.severity === "critical" ? "p0" : finding.severity === "high" ? "p1" : "p2",
      workflowPreset: "build_review_verify",
      tags: ["audit", finding.severity],
    });
    created.push(task);
  }
  invalidateEngineeringMetricsCache();
  return {
    ok: true,
    created,
    message:
      created.length > 0
        ? `Created ${created.length} task(s) on the Board.`
        : "No new findings to convert (all already on Board).",
  };
}
