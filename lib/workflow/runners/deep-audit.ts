import "server-only";

import {
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import { runParallelSubagents, runSingleSubagent } from "@/lib/subagents";
import type { WorkflowReviewFinding, WorkflowRunData } from "@/lib/types";
import { parseReviewerFindingsFromText } from "@/lib/workflow/parsers/findings-parser";
import type { ResolvedWorkflowModels } from "@/lib/workflow/types";

function buildDomainAuditTasks(prompt: string, models: ResolvedWorkflowModels) {
  const override = models.isExplicitCustomModel
    ? { modelChainOverride: models.effectiveSmart }
    : {};
  return [
    {
      role: "Architecture & Design Auditor",
      preset: "reviewer" as const,
      allowWrite: false,
      ...override,
      prompt: `Audit architecture, module boundaries, and design debt for:\n${prompt}\nCite exact path:line for every finding.`,
    },
    {
      role: "Logic & Edge-Case Hunter",
      preset: "reviewer" as const,
      allowWrite: false,
      ...override,
      prompt: `Hunt for real logic bugs, race conditions, null/empty edge cases, and state-machine defects for:\n${prompt}\nCite exact path:line.`,
    },
    {
      role: "Security & Input Safety Auditor",
      preset: "reviewer" as const,
      allowWrite: false,
      ...override,
      prompt: `Audit security boundaries, injection, path traversal, auth/ownership checks, and SSRF for:\n${prompt}\nCite exact path:line.`,
    },
    {
      role: "Performance & Test Auditor",
      preset: "reviewer" as const,
      allowWrite: false,
      ...override,
      prompt: `Audit hot-path performance, memory/SQLite caps, and missing regression test coverage for:\n${prompt}\nCite exact path:line.`,
    },
  ];
}

function deduplicateFindings(findings: WorkflowReviewFinding[]): WorkflowReviewFinding[] {
  const deduped: WorkflowReviewFinding[] = [];
  const seenKeys = new Set<string>();
  for (const f of findings) {
    const k = `${f.file.toLowerCase()}:${f.line ?? 0}:${f.issue.slice(0, 60).toLowerCase()}`;
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    deduped.push(f);
  }
  return deduped;
}

export async function runDeepAuditWorkflow(params: {
  run: WorkflowRunData;
  runId: string;
  baseCwd: string;
  models: ResolvedWorkflowModels;
  emptyFileMap: Map<string, string>;
  signal: AbortSignal;
}): Promise<void> {
  const { run, runId, baseCwd, models, emptyFileMap, signal } = params;
  const tAudit = Date.now();

  updateWorkflowRun(runId, { currentStage: "audit_domains" });
  upsertWorkflowStageRun({
    runId,
    stageIndex: 0,
    stageKey: "audit_domains",
    role: "Domain Auditors",
    status: "running",
    startedAt: tAudit,
  });

  const domainResults = await runParallelSubagents({
    tasks: buildDomainAuditTasks(run.prompt, models),
    modelChain: models.reviewerChain,
    liveModels: models.liveModels,
    smartModelChain: models.effectiveSmart,
    canUseLocalFs: true,
    localCwd: baseCwd,
    allowMutations: false,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 6,
    maxConcurrency: 4,
    perStepTimeoutMs: 75_000,
    onGroupUpdate: (snaps) => {
      const doneCount = snaps.filter((s) => s.status === "done").length;
      const totalSteps = snaps.reduce((acc, s) => acc + s.stepsCount, 0);
      const activeModel = snaps.find((s) => s.modelUsed)?.modelUsed ?? null;
      upsertWorkflowStageRun({
        runId,
        stageIndex: 0,
        stageKey: "audit_domains",
        role: "Domain Auditors",
        status: "running",
        modelUsed: activeModel,
        stepsCount: totalSteps,
        startedAt: tAudit,
        handoff: {
          scopeFiles: [],
          summary: `Auditing (${doneCount}/${snaps.length} completed · ${totalSteps} steps)...`,
          findings: [],
        },
      });
    },
  });
  if (signal.aborted) return;

  const succeededDomains = domainResults.filter((r) => r.status === "done");
  if (succeededDomains.length === 0) {
    const firstErr = domainResults[0]?.error || "All domain auditors failed.";
    upsertWorkflowStageRun({
      runId,
      stageIndex: 0,
      stageKey: "audit_domains",
      role: "Domain Auditors",
      status: "failed",
      durationMs: Date.now() - tAudit,
      finishedAt: Date.now(),
      error: firstErr,
    });
    throw new Error(firstErr);
  }

  const auditCombined = succeededDomains
    .map((r) => `## ${r.role} (${r.status})\n${r.summary}`)
    .join("\n\n");
  upsertWorkflowStageRun({
    runId,
    stageIndex: 0,
    stageKey: "audit_domains",
    role: "Domain Auditors",
    status: "done",
    modelUsed: succeededDomains[0]?.modelUsed ?? null,
    stepsCount: domainResults.reduce((acc, r) => acc + r.stepsCount, 0),
    durationMs: Date.now() - tAudit,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: [],
      summary: `Completed ${succeededDomains.length}/${domainResults.length} domain audits.`,
      findings: [],
      rawReport: auditCombined.slice(0, 14_000),
    },
  });

  const tAgg = Date.now();
  updateWorkflowRun(runId, { currentStage: "aggregate" });
  upsertWorkflowStageRun({
    runId,
    stageIndex: 1,
    stageKey: "aggregate",
    role: "Severity Aggregator",
    status: "running",
    startedAt: tAgg,
  });

  const aggRes = await runSingleSubagent({
    spec: {
      role: "Severity Aggregator",
      preset: "reviewer",
      allowWrite: false,
      prompt: `Deduplicate and rank ONLY verified, concrete findings explicitly cited in the domain audit reports below.\nSTRICT RULES:\n- Output ONLY a single valid fenced \`\`\`json block (NO markdown headings or prose essay before or after the JSON).\n- Keep "summary" concise (1-3 sentences) and each "issue"/"fix" concise (<= 200 chars), max 15 highest-impact findings.\n- Do NOT invent files, modules, or bugs not mentioned in the reports.\n- If no verified bugs were found, return "findings": [] and explain why in "summary".\n\nExact format:\n\`\`\`json\n{"summary":"...","findings":[{"severity":"critical|high|medium|low","file":"path","line":12,"issue":"...","fix":"..."}]}\n\`\`\`\n\n${auditCombined.slice(0, 18_000)}`,
    },
    modelChain: models.effectiveSmart,
    canUseLocalFs: false,
    localCwd: baseCwd,
    allowMutations: false,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 1,
    maxTokens: 8192,
    disableTools: true,
    perStepTimeoutMs: 75_000,
  });
  if (signal.aborted) return;

  if (aggRes.status !== "done") {
    const aggErr = aggRes.error || aggRes.summary || "Severity Aggregator failed";
    upsertWorkflowStageRun({
      runId,
      stageIndex: 1,
      stageKey: "aggregate",
      role: "Severity Aggregator",
      status: "failed",
      modelUsed: aggRes.modelUsed,
      stepsCount: aggRes.stepsCount,
      durationMs: Date.now() - tAgg,
      finishedAt: Date.now(),
      error: aggErr,
    });
    throw new Error(aggErr);
  }

  let parsedAudit = parseReviewerFindingsFromText(aggRes.summary);
  if (parsedAudit.findings.length === 0) {
    const fromDomains = parseReviewerFindingsFromText(auditCombined);
    if (fromDomains.findings.length > 0) {
      const deduped = deduplicateFindings(fromDomains.findings);
      parsedAudit = {
        summary:
          parsedAudit.summary && !/^Review (completed|incomplete)/i.test(parsedAudit.summary)
            ? parsedAudit.summary
            : `Aggregated ${deduped.length} finding(s) across ${succeededDomains.length} domain auditors.`,
        findings: deduped.slice(0, 20),
        reviewIncomplete: fromDomains.reviewIncomplete,
        parseReason: fromDomains.parseReason,
      };
    }
  }

  upsertWorkflowStageRun({
    runId,
    stageIndex: 1,
    stageKey: "aggregate",
    role: "Severity Aggregator",
    status: "done",
    modelUsed: aggRes.modelUsed,
    stepsCount: aggRes.stepsCount,
    durationMs: Date.now() - tAgg,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: Array.from(new Set(parsedAudit.findings.map((f) => f.file))),
      summary: parsedAudit.summary,
      findings: parsedAudit.findings,
      rawReport: (aggRes.summary || auditCombined).slice(0, 14_000),
    },
  });

  upsertWorkflowStageRun({
    runId,
    stageIndex: 2,
    stageKey: "report",
    role: "Audit Report",
    status: "done",
    stepsCount: 1,
    finishedAt: Date.now(),
  });

  updateWorkflowRun(runId, {
    status: "awaiting_approval",
    currentStage: "report",
    reviewSummary: parsedAudit.summary,
    reviewFindings: parsedAudit.findings,
    verifyStatus: "skipped",
    finishedAt: Date.now(),
  });
  if (run.taskId) {
    updateEngineeringTask(run.taskId, { status: "in_review" });
  }
}
