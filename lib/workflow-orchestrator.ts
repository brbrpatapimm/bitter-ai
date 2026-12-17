import "server-only";

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fetchLiveModels } from "@/lib/llm";
import { parseModelSelection, resolveModelChain } from "@/lib/models";
import { runProjectVerification } from "@/lib/project-intel";
import {
  resolveSubagentModelChain,
  runParallelSubagents,
  runSingleSubagent,
} from "@/lib/subagents";
import { selectCrossFamilyCriticModel } from "@/lib/adversarial-critic";
import { extractVerifyErrorWindow } from "@/lib/swe-diagnostics";
import { invalidateEngineeringMetricsCache } from "@/lib/engineering-metrics";
import {
  createEngineeringTask,
  createWorkflowRun,
  getWorkflowRun,
  listAllActiveWorkflowWorktreePaths,
  listEngineeringTasks,
  listWorkflowRuns,
  normalizeWorktreePathKey,
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import type {
  EngineeringTaskData,
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowReviewFinding,
  WorkflowRunData,
  WorkflowStageHandoff,
} from "@/lib/types";

const execFileAsync = promisify(execFile);

export const MAX_CONCURRENT_WORKFLOWS = 2;
export const MAX_PENDING_WORKFLOWS = 20;
export const MAX_WORKFLOW_AUTOFIX_ROUNDS = 2;

export interface WorkflowStageTemplate {
  stageKey: string;
  role: string;
}

export function getPresetStageDefinitions(preset: WorkflowPreset): WorkflowStageTemplate[] {
  switch (preset) {
    case "plan_build_review":
      return [
        { stageKey: "plan", role: "Architect" },
        { stageKey: "implement", role: "Implement" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
    case "parallel_slices":
      return [
        { stageKey: "architect", role: "Slice Planner" },
        { stageKey: "implement_slices", role: "Parallel Coders" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
    case "deep_audit":
      return [
        { stageKey: "audit_domains", role: "Domain Auditors" },
        { stageKey: "aggregate", role: "Severity Aggregator" },
        { stageKey: "report", role: "Audit Report" },
      ];
    case "build_review_verify":
    default:
      return [
        { stageKey: "implement", role: "Implement" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
  }
}

interface OrchestratorRuntimeState {
  controllers: Map<string, AbortController>;
  runningIds: Set<string>;
  runningPromises: Map<string, Promise<void>>;
  pendingQueue: Array<{ runId: string; feedback?: string }>;
  mergeLocks: Map<string, Promise<void>>;
}

const gWf = globalThis as unknown as { __bitterWorkflowOrch?: OrchestratorRuntimeState };
if (!gWf.__bitterWorkflowOrch) {
  gWf.__bitterWorkflowOrch = {
    controllers: new Map(),
    runningIds: new Set(),
    runningPromises: new Map(),
    pendingQueue: [],
    mergeLocks: new Map(),
  };
}
const orchState = gWf.__bitterWorkflowOrch;

/**
 * Serializes git merge operations per repository root so two concurrent merges
 * never collide on `.git/index.lock` or run `git merge --abort` against each other.
 */
async function withGitRootMergeLock<T>(gitRoot: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(gitRoot).toLowerCase();
  const prev = orchState.mergeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  orchState.mergeLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (orchState.mergeLocks.get(key) === chained) {
      orchState.mergeLocks.delete(key);
    }
  }
}

// ---------- Git Worktree Helpers (isolated under .bitter-worktrees/) ----------

async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout || "").trim(),
      stderr: (e.stderr || e.message || "git error").trim(),
    };
  }
}

async function resolveGitRoot(cwd: string): Promise<string | null> {
  if (!cwd) return null;
  try {
    if (!fs.statSync(cwd).isDirectory()) return null;
  } catch {
    return null;
  }
  const res = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return res.ok && res.stdout ? path.resolve(res.stdout) : null;
}

function ensureGitInfoExclude(gitRoot: string): void {
  try {
    const excludePath = path.join(gitRoot, ".git", "info", "exclude");
    if (!fs.existsSync(excludePath)) return;
    const content = fs.readFileSync(excludePath, "utf8");
    if (!content.includes(".bitter-worktrees")) {
      fs.appendFileSync(
        excludePath,
        "\n# Bitter AI isolated agent worktrees\n.bitter-worktrees/\n",
        "utf8"
      );
    }
  } catch {
    // Non-fatal
  }
}

async function createWorkflowWorktree(
  gitRoot: string,
  runId: string
): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
  ensureGitInfoExclude(gitRoot);
  const baseDir = path.join(gitRoot, ".bitter-worktrees");
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  const worktreePath = path.join(baseDir, safeId);
  const branch = `bitter-workflow/${safeId}`;
  const addRes = await runGit(gitRoot, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
  if (!addRes.ok) {
    return { ok: false, error: addRes.stderr || "Failed to create isolated workflow worktree" };
  }
  return { ok: true, worktreePath, branch };
}

async function removeWorkflowWorktree(
  gitRoot: string,
  worktreePath?: string | null,
  branch?: string | null
): Promise<void> {
  if (worktreePath) {
    await runGit(gitRoot, ["worktree", "remove", "--force", worktreePath]);
    try {
      if (fs.existsSync(worktreePath)) {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      }
    } catch {
      // Ignore Windows locked temp files
    }
  }
  if (branch) {
    await runGit(gitRoot, ["branch", "-D", branch]);
  }
}

/**
 * Inspects ALL changes inside an isolated worktree:
 * - Committed commits on the workflow branch (vs base HEAD in main repo)
 * - Staged & unstaged tracked modifications (`git diff`)
 * - Newly created untracked files (actual content formatted as unified diff chunks!)
 * Parses `git status --porcelain=v1 -z` so spaces & renames never break file paths.
 */
async function inspectWorktreeDiff(
  worktreePath: string,
  mainGitRoot?: string | null
): Promise<{
  changedFiles: string[];
  diffPreview: string;
  insertions: number;
  deletions: number;
}> {
  const changedSet = new Set<string>();
  const untrackedFiles: string[] = [];

  // 1. Parse NUL-delimited porcelain status (handles spaces, renames, non-ASCII cleanly)
  try {
    const { stdout: rawZ } = await execFileAsync("git", ["status", "--porcelain=v1", "-z"], {
      cwd: worktreePath,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    const tokens = (rawZ || "").split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3).trim();
      if (!filePath) continue;
      // Rename / copy emits source path as next NUL-delimited token
      if (xy.includes("R") || xy.includes("C")) {
        i += 1;
      }
      changedSet.add(filePath);
      if (xy === "??") {
        untrackedFiles.push(filePath);
      }
    }
  } catch {
    // Fallback ignored
  }

  // 2. Include committed changes on the workflow branch relative to main repo HEAD (if any)
  let committedDiff = "";
  if (mainGitRoot) {
    const mainHead = await runGit(mainGitRoot, ["rev-parse", "HEAD"]);
    if (mainHead.ok && mainHead.stdout) {
      // Use three-dot merge-base diff so commits merged to main by concurrent workflows never appear as reverse deletions
      const namesRes = await runGit(worktreePath, ["diff", "--name-only", `${mainHead.stdout}...HEAD`]);
      if (namesRes.ok && namesRes.stdout) {
        for (const f of namesRes.stdout.split(/\r?\n/)) {
          const clean = f.trim();
          if (clean) changedSet.add(clean);
        }
      }
      const cDiffRes = await runGit(worktreePath, ["diff", `${mainHead.stdout}...HEAD`]);
      if (cDiffRes.ok && cDiffRes.stdout) {
        committedDiff = cDiffRes.stdout;
      }
    }
  }

  // 3. Tracked working-tree diff (staged + unstaged against HEAD)
  const workingDiffRes = await runGit(worktreePath, ["diff", "HEAD"]);
  const workingDiff = workingDiffRes.ok ? workingDiffRes.stdout : "";

  // 4. Render newly created untracked text file contents as unified diff chunks so reviewers & users see new code!
  const newFileChunks: string[] = [];
  let newFileBudget = 10_000;
  for (const rel of untrackedFiles.slice(0, 15)) {
    if (newFileBudget <= 0) break;
    const abs = path.resolve(worktreePath, rel);
    if (!abs.startsWith(path.resolve(worktreePath))) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 128 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue; // Skip binary files
      const text = buf.toString("utf8");
      const lines = text.split(/\r?\n/).slice(0, 180);
      const chunk = [
        `--- /dev/null`,
        `+++ b/${rel}`,
        ...lines.map((l) => `+${l}`),
      ].join("\n");
      newFileChunks.push(chunk.slice(0, newFileBudget));
      newFileBudget -= chunk.length;
    } catch {
      // Skip unreadable file
    }
  }

  const parts = [committedDiff, workingDiff, ...newFileChunks].filter(Boolean);
  const changedFiles = Array.from(changedSet).slice(0, 60);
  let diffPreview = parts.join("\n\n");
  if (!diffPreview && changedFiles.length > 0) {
    diffPreview = `Modified / created files:\n${changedFiles.map((f) => `+ ${f}`).join("\n")}`;
  }

  let insertions = 0;
  let deletions = 0;
  for (const line of diffPreview.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) insertions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }

  return {
    changedFiles,
    diffPreview: diffPreview.slice(0, 22_000),
    insertions,
    deletions,
  };
}

// ---------- Structured Finding & Slice Parsers (Pure & Unit-Testable) ----------

function normalizeFindingItem(item: Record<string, unknown>): WorkflowReviewFinding | null {
  const rawSev = String(item.severity ?? item.level ?? item.priority ?? "medium").toLowerCase();
  const severity: WorkflowReviewFinding["severity"] =
    rawSev.includes("crit") || rawSev === "p0"
      ? "critical"
      : rawSev.includes("high") || rawSev === "p1"
        ? "high"
        : rawSev.includes("low") || rawSev === "p3"
          ? "low"
          : "medium";
  const issue = String(
    item.issue ?? item.description ?? item.title ?? item.problem ?? item.message ?? ""
  ).trim();
  if (!issue) return null;
  const rawLine = item.line ?? item.lineNumber ?? item.startLine;
  const parsedLine =
    typeof rawLine === "number" && Number.isFinite(rawLine)
      ? Math.floor(rawLine)
      : typeof rawLine === "string" && /^\d+$/.test(rawLine.trim())
        ? Number(rawLine.trim())
        : undefined;
  return {
    severity,
    file: String(item.file ?? item.path ?? item.location ?? "workspace").trim() || "workspace",
    ...(parsedLine && parsedLine > 0 ? { line: parsedLine } : {}),
    issue,
    fix: String(item.fix ?? item.suggestion ?? item.recommendation ?? "Apply surgical fix and verify.").trim(),
  };
}

/** Salvage complete `{...}` finding objects & optional `"summary"` from a truncated/malformed JSON string. */
function salvageTruncatedFindingsJson(raw: string): {
  summary: string | null;
  findings: WorkflowReviewFinding[];
} {
  const findings: WorkflowReviewFinding[] = [];
  let salvagedSummary: string | null = null;
  const sumMatch = /"summary"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(raw);
  if (sumMatch?.[1]) {
    try {
      salvagedSummary = JSON.parse(`"${sumMatch[1]}"`) as string;
    } catch {
      salvagedSummary = sumMatch[1];
    }
  }

  let depth = 0;
  let objStart = -1;
  let inString = false;
  let escaped = false;
  const hasFindingsKey = /"(?:findings|issues|bugs)"\s*:/.test(raw);
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      if (hasFindingsKey ? depth === 2 : depth === 1) {
        objStart = i;
      }
    } else if (ch === "}") {
      const targetDepth = hasFindingsKey ? 2 : 1;
      if (objStart >= 0 && depth === targetDepth) {
        const candidate = raw.slice(objStart, i + 1).replace(/,\s*([}\]])/g, "$1");
        objStart = -1;
        if (/"(?:issue|description|problem|title)"\s*:/.test(candidate)) {
          try {
            const parsedObj = JSON.parse(candidate) as Record<string, unknown>;
            const norm = normalizeFindingItem(parsedObj);
            if (norm) findings.push(norm);
          } catch {
            // Skip malformed object
          }
        }
        if (findings.length >= 25) break;
      }
      depth = Math.max(0, depth - 1);
    }
  }
  return { summary: salvagedSummary, findings };
}

function extractReadableSummary(clean: string, findingsCount: number): string {
  const withoutFences = clean
    .replace(/```[\s\S]*?```/g, "")
    .replace(/```(?:json)?[\s\S]*$/i, "")
    .trim();
  const paragraphs = withoutFences
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split(/\r?\n/)
        .map((l) => l.trim())
        // Skip bare markdown heading lines like "### Aggregated Audit Summary"
        .filter((l) => l && !/^#{1,6}\s+/.test(l))
        .join(" ")
        .trim()
    )
    .filter((p) => p.length > 0 && !p.startsWith("{") && !p.startsWith("["));
  const substantive = paragraphs.find((p) => p.length >= 16) ?? paragraphs[0] ?? "";
  if (substantive) {
    return substantive.slice(0, 600);
  }
  return findingsCount === 0
    ? "Review completed cleanly."
    : `Found ${findingsCount} verified finding(s).`;
}

export function parseReviewerFindingsFromText(rawText: string): {
  summary: string;
  findings: WorkflowReviewFinding[];
} {
  const clean = (rawText || "").trim();
  if (!clean) return { summary: "Review completed with no findings.", findings: [] };

  // 1. Collect all fenced JSON blocks (closed AND unclosed/truncated at EOF) plus bare JSON
  const candidateJsonStrings: string[] = [];
  const closedBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let lastClosedEnd = 0;
  while ((match = closedBlockRe.exec(clean)) !== null) {
    lastClosedEnd = closedBlockRe.lastIndex;
    if (match[1]?.trim()) candidateJsonStrings.push(match[1].trim());
  }
  // Catch an unclosed/truncated ```json block at the tail of the output
  const unclosedRe = /```(?:json)?\s*(\{[\s\S]*|\[[\s\S]*)$/i;
  const tailAfterClosed = clean.slice(lastClosedEnd);
  const unclosedMatch = unclosedRe.exec(tailAfterClosed);
  if (unclosedMatch?.[1]?.trim()) {
    candidateJsonStrings.push(unclosedMatch[1].trim());
  }
  if ((clean.startsWith("{") && clean.endsWith("}")) || (clean.startsWith("[") && clean.endsWith("]"))) {
    candidateJsonStrings.push(clean);
  } else {
    const firstBrace = clean.indexOf('{"summary"');
    const altBrace = firstBrace >= 0 ? firstBrace : clean.indexOf('{"findings"');
    if (altBrace >= 0) {
      candidateJsonStrings.push(clean.slice(altBrace));
    }
  }

  for (let i = candidateJsonStrings.length - 1; i >= 0; i--) {
    const rawCandidate = candidateJsonStrings[i].replace(/,\s*([}\]])/g, "$1");
    try {
      const parsed = JSON.parse(rawCandidate) as
        | Array<Record<string, unknown>>
        | {
            summary?: string;
            findings?: Array<Record<string, unknown>>;
            issues?: Array<Record<string, unknown>>;
            bugs?: Array<Record<string, unknown>>;
          };
      const rawArr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.findings)
          ? parsed.findings
          : Array.isArray(parsed?.issues)
            ? parsed.issues
            : Array.isArray(parsed?.bugs)
              ? parsed.bugs
              : null;
      if (rawArr) {
        const normalized = rawArr
          .map((item) => normalizeFindingItem(item))
          .filter((f): f is WorkflowReviewFinding => Boolean(f))
          .slice(0, 25);
        const parsedSum = !Array.isArray(parsed) && typeof parsed.summary === "string" ? parsed.summary.trim() : "";
        return {
          summary:
            parsedSum ||
            (normalized.length === 0
              ? extractReadableSummary(clean, 0)
              : `Found ${normalized.length} verified issue(s).`),
          findings: normalized,
        };
      }
    } catch {
      // Try salvaging complete finding objects from truncated/malformed JSON
      const salvaged = salvageTruncatedFindingsJson(rawCandidate);
      if (salvaged.findings.length > 0) {
        return {
          summary:
            salvaged.summary?.trim() ||
            extractReadableSummary(clean, salvaged.findings.length),
          findings: salvaged.findings.slice(0, 25),
        };
      }
    }
  }

  // 2. Fallback: extract severity-tagged markdown bullets, numbered lists, headings & severity-grouped sections
  const findings: WorkflowReviewFinding[] = [];
  const inlineSevRe =
    /^(?:[-*+]|\d+[.)]|#{2,6})\s*(?:\*\*|__)?\[?(CRITICAL|HIGH|MEDIUM|LOW)\]?(?:\*\*|__)?[:\s—–-]+(.+)$/i;
  const groupHeadingRe =
    /^(?:#{2,6}\s*|\*\*)(?:.*\b)?(CRITICAL|HIGH|MEDIUM|LOW)(?:\s+(?:SEVERITY|PRIORITY|BUGS?|ISSUES?|FINDINGS?))?(?:\*\*)?[:\s]*$/i;
  const plainItemRe = /^(?:[-*+]|\d+[.)])\s+(.+)$/;
  const pathLeadRe =
    /^(?:\*\*|`)?((?:[\w@.-]+[\\/])+[\w@.-]+(?:\.[\w]+)?|[\w@.-]+\.[a-z0-9]{1,8})(?::(\d+)(?:-\d+)?)?(?:\*\*|`)?\s*(?:[—–:-]\s*)?(.*)$/i;

  let activeGroupSeverity: WorkflowReviewFinding["severity"] | null = null;
  const withoutCodeFences = clean
    .replace(/```[\s\S]*?```/g, "")
    .replace(/```[\s\S]*$/g, "");

  for (const rawLine of withoutCodeFences.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const grp = groupHeadingRe.exec(trimmed);
    if (grp) {
      activeGroupSeverity = grp[1].toLowerCase() as WorkflowReviewFinding["severity"];
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed) && !inlineSevRe.test(trimmed)) {
      activeGroupSeverity = null;
      continue;
    }

    let sev: WorkflowReviewFinding["severity"] | null = null;
    let body = "";
    const inlineMatch = inlineSevRe.exec(trimmed);
    if (inlineMatch) {
      sev = inlineMatch[1].toLowerCase() as WorkflowReviewFinding["severity"];
      body = (inlineMatch[2] || "").trim();
    } else if (activeGroupSeverity) {
      const itemMatch = plainItemRe.exec(trimmed);
      if (itemMatch) {
        sev = activeGroupSeverity;
        body = (itemMatch[1] || "").trim();
      }
    }
    if (!sev || !body) continue;

    const pathMatch = pathLeadRe.exec(body);
    const file = pathMatch ? pathMatch[1] : "workspace";
    const line = pathMatch && pathMatch[2] ? Number(pathMatch[2]) : undefined;
    const rest = (pathMatch ? pathMatch[3] : body).trim();
    const splitFix = rest.split(/\s*(?:->|fix:|remediation:)\s*/i);
    const issueText = splitFix[0].replace(/^\*\*|\*\*$/g, "").trim();
    if (!issueText || issueText.length < 4) continue;
    findings.push({
      severity: sev,
      file,
      ...(line ? { line } : {}),
      issue: issueText.slice(0, 320),
      fix: (splitFix[1] || "Apply surgical fix and verify.").trim().slice(0, 240),
    });
    if (findings.length >= 25) break;
  }

  return {
    summary: extractReadableSummary(clean, findings.length),
    findings,
  };
}

export function hasBlockingReviewFindings(findings: WorkflowReviewFinding[]): boolean {
  return findings.some(
    (f) => !f.resolved && (f.severity === "critical" || f.severity === "high")
  );
}

export function parseParallelSliceSpecs(
  rawText: string,
  fallbackPrompt: string
): Array<{ role: string; prompt: string }> {
  const jsonMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText || "");
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as {
        slices?: Array<{ role?: string; prompt?: string; files?: string[] }>;
      };
      if (parsed && Array.isArray(parsed.slices)) {
        const specs = parsed.slices
          .map((s, idx) => ({
            role: String(s.role ?? `Slice Coder ${idx + 1}`).trim(),
            prompt: [
              String(s.prompt ?? "").trim(),
              Array.isArray(s.files) && s.files.length > 0
                ? `Owned files (do not touch other slices): ${s.files.join(", ")}`
                : "",
            ]
              .filter(Boolean)
              .join("\n"),
          }))
          .filter((s) => s.prompt.length > 0)
          .slice(0, 4);
        if (specs.length > 0) return specs;
      }
    } catch {
      // Fallback below
    }
  }
  return [
    {
      role: "Primary Slice Coder",
      prompt: fallbackPrompt,
    },
  ];
}

// ---------- Queue & Public Orchestrator API ----------

export function enqueueWorkflowRun(input: {
  taskId?: string | null;
  workspaceId: string;
  workspaceName?: string;
  workspaceCwd?: string | null;
  title?: string;
  prompt: string;
  preset?: WorkflowPreset;
  autonomy?: WorkflowAutonomy;
  model?: string | null;
}): WorkflowRunData {
  // Never silently fall back to Bitter AI's own process.cwd()!
  const validCwd = input.workspaceCwd?.trim() || "";
  let isDir = false;
  if (validCwd) {
    try {
      isDir = fs.statSync(validCwd).isDirectory();
    } catch {
      isDir = false;
    }
  }
  if (!isDir) {
    throw new Error(
      "A valid local workspace folder is required to launch an Agent Hub workflow."
    );
  }
  if (orchState.pendingQueue.length >= MAX_PENDING_WORKFLOWS) {
    throw new Error(`Workflow queue is full (max ${MAX_PENDING_WORKFLOWS} pending workflows).`);
  }
  if (input.taskId) {
    const activeForTask = listWorkflowRuns(input.workspaceId, undefined, 50).find(
      (r) =>
        r.taskId === input.taskId &&
        (r.status === "queued" || r.status === "running")
    );
    if (activeForTask) {
      throw new Error("A workflow is already running or queued for this task.");
    }
  }

  const preset: WorkflowPreset = input.preset ?? "build_review_verify";
  const stages = getPresetStageDefinitions(preset);
  const cleanTitle =
    (input.title || input.prompt).replace(/\s+/g, " ").trim().slice(0, 120) || "Agent Workflow";

  const run = createWorkflowRun({
    taskId: input.taskId ?? null,
    workspaceId: input.workspaceId,
    workspaceName: (input.workspaceName ?? "Workspace").slice(0, 120),
    workspaceCwd: path.resolve(validCwd),
    title: cleanTitle,
    prompt: input.prompt,
    preset,
    autonomy: input.autonomy ?? "semi_auto",
    model:
      typeof input.model === "string" && input.model.trim()
        ? input.model.trim().slice(0, 180)
        : null,
    initialStages: stages,
  });

  if (input.taskId) {
    updateEngineeringTask(input.taskId, {
      status: "in_progress",
      activeRunId: run.id,
      workflowPreset: preset,
    });
  }

  invalidateEngineeringMetricsCache();
  orchState.pendingQueue.push({ runId: run.id });
  pumpWorkflowQueue();
  return getWorkflowRun(run.id) ?? run;
}

function pumpWorkflowQueue(): void {
  while (
    orchState.runningIds.size < MAX_CONCURRENT_WORKFLOWS &&
    orchState.pendingQueue.length > 0
  ) {
    const next = orchState.pendingQueue.shift();
    if (!next) break;
    if (orchState.runningIds.has(next.runId)) continue;
    const run = getWorkflowRun(next.runId);
    if (!run || run.status === "stopped" || run.status === "discarded") continue;

    orchState.runningIds.add(next.runId);
    const ac = new AbortController();
    orchState.controllers.set(next.runId, ac);

    const runPromise = executeWorkflowRun(next.runId, ac.signal, next.feedback)
      .catch((err) => {
        // Never overwrite `stopped` / `discarded` runs when abort caused the rejection
        if (ac.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "Workflow execution failed";
        updateWorkflowRun(next.runId, {
          status: "failed",
          error: msg,
          finishedAt: Date.now(),
        });
        const r = getWorkflowRun(next.runId);
        if (r?.taskId) {
          updateEngineeringTask(r.taskId, { status: "blocked" });
        }
      })
      .finally(() => {
        orchState.runningIds.delete(next.runId);
        orchState.controllers.delete(next.runId);
        orchState.runningPromises.delete(next.runId);
        invalidateEngineeringMetricsCache();
        pumpWorkflowQueue();
      });
    orchState.runningPromises.set(next.runId, runPromise);
  }
}

export function stopWorkflowRun(runId: string): {
  ok: boolean;
  message: string;
  run: WorkflowRunData | null;
} {
  const existing = getWorkflowRun(runId);
  if (!existing) return { ok: false, message: "Workflow run not found.", run: null };
  if (existing.status !== "running" && existing.status !== "queued") {
    return {
      ok: false,
      message: `Cannot stop workflow in '${existing.status}' state.`,
      run: existing,
    };
  }
  orchState.pendingQueue = orchState.pendingQueue.filter((q) => q.runId !== runId);
  const ac = orchState.controllers.get(runId);
  if (ac) ac.abort(new Error("Stopped by user"));
  const now = Date.now();
  for (const st of existing.stages) {
    if (st.status === "running" || st.status === "waiting") {
      upsertWorkflowStageRun({
        runId: existing.id,
        stageIndex: st.stageIndex,
        stageKey: st.stageKey,
        role: st.role,
        status: "failed",
        stepsCount: st.stepsCount,
        durationMs: st.startedAt ? Math.max(0, now - st.startedAt) : st.durationMs,
        finishedAt: now,
      });
    }
  }
  const updated = updateWorkflowRun(runId, {
    status: "stopped",
    error: "Stopped by user",
    finishedAt: now,
  });
  if (updated?.taskId) {
    updateEngineeringTask(updated.taskId, { status: "backlog" });
  }
  invalidateEngineeringMetricsCache();
  return { ok: true, message: "Workflow stopped.", run: updated };
}

export function requestChangesOnWorkflowRun(
  runId: string,
  feedback: string
): { ok: boolean; message: string; run?: WorkflowRunData | null } {
  const cleanFeedback = feedback.trim();
  if (!cleanFeedback) {
    return { ok: false, message: "Feedback is required to request changes." };
  }
  const run = getWorkflowRun(runId);
  if (!run) {
    return { ok: false, message: "Workflow run not found." };
  }
  if (run.preset === "deep_audit") {
    return { ok: false, message: "Deep Audit runs are read-only and have no editable worktree." };
  }
  if (run.status !== "awaiting_approval" && run.status !== "stopped" && run.status !== "failed") {
    return { ok: false, message: `Cannot request changes in '${run.status}' state.` };
  }
  if (!run.worktreePath || !fs.existsSync(run.worktreePath)) {
    return { ok: false, message: "No active worktree available to resume fixes." };
  }
  if (
    orchState.runningIds.has(run.id) ||
    orchState.pendingQueue.some((q) => q.runId === run.id)
  ) {
    return { ok: false, message: "Workflow run is already active or queued." };
  }
  if (orchState.pendingQueue.length >= MAX_PENDING_WORKFLOWS) {
    return { ok: false, message: "Workflow queue is full." };
  }

  // Clear merge_gate waiting badge while resuming
  const mergeIdx = run.stages.findIndex((s) => s.stageKey === "merge_gate");
  if (mergeIdx >= 0) {
    upsertWorkflowStageRun({
      runId: run.id,
      stageIndex: mergeIdx,
      stageKey: "merge_gate",
      role: "Approve & Merge",
      status: "pending",
      stepsCount: 0,
    });
  }

  const updated = updateWorkflowRun(run.id, {
    status: "queued",
    error: null,
    finishedAt: null,
  });
  if (run.taskId) {
    updateEngineeringTask(run.taskId, { status: "in_progress", activeRunId: run.id });
  }
  invalidateEngineeringMetricsCache();
  orchState.pendingQueue.push({ runId: run.id, feedback: cleanFeedback });
  pumpWorkflowQueue();
  return {
    ok: true,
    message: "Feedback queued — Auto-Fixer is resuming in the isolated worktree.",
    run: updated,
  };
}

export async function approveAndMergeWorkflowRun(
  runId: string,
  options?: { allowFromInternalAutoMerge?: boolean }
): Promise<{
  ok: boolean;
  message: string;
  run?: WorkflowRunData | null;
}> {
  const run = getWorkflowRun(runId);
  if (!run) return { ok: false, message: "Workflow run not found." };
  if (run.status !== "awaiting_approval") {
    return {
      ok: false,
      message: `Cannot merge workflow in '${run.status}' state (must be awaiting_approval).`,
      run,
    };
  }
  if (!options?.allowFromInternalAutoMerge && orchState.runningIds.has(run.id)) {
    return { ok: false, message: "Workflow is still running; wait until it finishes.", run };
  }

  if (run.preset === "deep_audit") {
    const updated = updateWorkflowRun(run.id, {
      status: "merged",
      finishedAt: Date.now(),
    });
    if (run.taskId) updateEngineeringTask(run.taskId, { status: "done" });
    invalidateEngineeringMetricsCache();
    return { ok: true, message: "Audit marked complete.", run: updated };
  }

  const gitRoot = run.workspaceCwd ? await resolveGitRoot(run.workspaceCwd) : null;
  if (!gitRoot || !run.worktreePath || !run.worktreeBranch || !fs.existsSync(run.worktreePath)) {
    return { ok: false, message: "No active isolated Git worktree found for this run." };
  }

  return withGitRootMergeLock(gitRoot, async () => {
    const freshRun = getWorkflowRun(runId);
    if (!freshRun || freshRun.status !== "awaiting_approval" || !freshRun.worktreePath || !freshRun.worktreeBranch) {
      return { ok: false, message: "Workflow state changed before merge started.", run: freshRun };
    }

    // Protect user's pre-existing merge state in main repository
    const existingMergeHead = await runGit(gitRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (existingMergeHead.ok && existingMergeHead.stdout) {
      return {
        ok: false,
        message: "Main repository already has an unresolved Git merge in progress. Resolve it before merging.",
        run: freshRun,
      };
    }

    // Stage & commit changes inside the isolated worktree
    const addRes = await runGit(freshRun.worktreePath, ["add", "-A"]);
    if (!addRes.ok) {
      return {
        ok: false,
        message: `Failed to stage worktree changes: ${addRes.stderr}`,
        run: freshRun,
      };
    }
    const commitMsg = `Bitter Agent Hub (${freshRun.preset}): ${freshRun.title.replace(/"/g, "'")}`;
    const commitRes = await runGit(freshRun.worktreePath, [
      "-c",
      "user.name=Bitter AI",
      "-c",
      "user.email=agent@bitter.local",
      "commit",
      "-m",
      commitMsg,
    ]);
    if (!commitRes.ok && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
      return {
        ok: false,
        message: `Failed to commit worktree changes: ${commitRes.stderr}`,
        run: freshRun,
      };
    }

    // Clean merge into main repository working copy
    const mergeRes = await runGit(gitRoot, [
      "-c",
      "user.name=Bitter AI",
      "-c",
      "user.email=agent@bitter.local",
      "merge",
      "--no-edit",
      freshRun.worktreeBranch,
    ]);
    if (!mergeRes.ok) {
      // Only abort if OUR merge created MERGE_HEAD
      const ourMergeHead = await runGit(gitRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
      if (ourMergeHead.ok && ourMergeHead.stdout) {
        await runGit(gitRoot, ["merge", "--abort"]);
      }
      const errMsg = `Merge conflict detected (aborted cleanly to protect main workspace): ${mergeRes.stderr || mergeRes.stdout}`;
      const refreshedDiff = await inspectWorktreeDiff(freshRun.worktreePath, gitRoot);
      const updatedErr = updateWorkflowRun(freshRun.id, {
        error: errMsg,
        changedFiles: refreshedDiff.changedFiles,
        diffPreview: refreshedDiff.diffPreview,
      });
      return { ok: false, message: errMsg, run: updatedErr };
    }

    await removeWorkflowWorktree(gitRoot, freshRun.worktreePath, freshRun.worktreeBranch);

    const stageIdx = freshRun.stages.findIndex((s) => s.stageKey === "merge_gate");
    if (stageIdx >= 0) {
      upsertWorkflowStageRun({
        runId: freshRun.id,
        stageIndex: stageIdx,
        stageKey: "merge_gate",
        role: "Approve & Merge",
        status: "done",
        stepsCount: 1,
        finishedAt: Date.now(),
        handoff: {
          scopeFiles: freshRun.changedFiles,
          summary: `Merged ${freshRun.changedFiles.length} file(s) cleanly into main workspace.`,
          findings: [],
        },
      });
    }

    const updated = updateWorkflowRun(freshRun.id, {
      status: "merged",
      currentStage: "merge_gate",
      worktreePath: null,
      worktreeBranch: null,
      error: null,
      finishedAt: Date.now(),
    });
    if (freshRun.taskId) {
      updateEngineeringTask(freshRun.taskId, { status: "done" });
    }
    invalidateEngineeringMetricsCache();
    return {
      ok: true,
      message: `Merged ${freshRun.changedFiles.length} file(s) into workspace and cleaned up worktree.`,
      run: updated,
    };
  });
}

export async function discardWorkflowRun(runId: string): Promise<{
  ok: boolean;
  message: string;
  run?: WorkflowRunData | null;
}> {
  const run = getWorkflowRun(runId);
  if (!run) return { ok: false, message: "Workflow run not found." };
  if (run.status === "merged") {
    return {
      ok: false,
      message: "Cannot discard a workflow that has already been merged.",
      run,
    };
  }

  orchState.pendingQueue = orchState.pendingQueue.filter((q) => q.runId !== run.id);
  const ac = orchState.controllers.get(run.id);
  if (ac) ac.abort(new Error("Discarded by user"));

  // Wait briefly for in-flight subagent to release file handles before removing worktree (prevents Windows EBUSY)
  const inFlight = orchState.runningPromises.get(run.id);
  if (inFlight) {
    await Promise.race([
      inFlight.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
    ]);
  }

  const latestRun = getWorkflowRun(runId) ?? run;
  if (latestRun.status === "merged") {
    return {
      ok: false,
      message: "Cannot discard a workflow that has already been merged.",
      run: latestRun,
    };
  }
  if (latestRun.workspaceCwd && (latestRun.worktreePath || latestRun.worktreeBranch)) {
    const gitRoot = await resolveGitRoot(latestRun.workspaceCwd);
    if (gitRoot) {
      await removeWorkflowWorktree(gitRoot, latestRun.worktreePath, latestRun.worktreeBranch);
    }
  }

  const now = Date.now();
  for (const st of latestRun.stages) {
    if (st.status === "running" || st.status === "waiting") {
      upsertWorkflowStageRun({
        runId: latestRun.id,
        stageIndex: st.stageIndex,
        stageKey: st.stageKey,
        role: st.role,
        status: "skipped",
        stepsCount: st.stepsCount,
        durationMs: st.startedAt ? Math.max(0, now - st.startedAt) : st.durationMs,
        finishedAt: now,
      });
    }
  }

  const updated = updateWorkflowRun(latestRun.id, {
    status: "discarded",
    worktreePath: null,
    worktreeBranch: null,
    finishedAt: now,
  });
  if (latestRun.taskId) {
    updateEngineeringTask(latestRun.taskId, { status: "backlog", activeRunId: null });
  }
  invalidateEngineeringMetricsCache();
  return { ok: true, message: "Workflow worktree discarded cleanly.", run: updated };
}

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
    const title = `[${finding.severity.toUpperCase()}] ${finding.file}${finding.line ? `:${finding.line}` : ""} — ${finding.issue}`.slice(
      0,
      160
    );
    if (existingTitles.has(title.toLowerCase())) continue;
    existingTitles.add(title.toLowerCase());
    const task = createEngineeringTask({
      workspaceId: run.workspaceId,
      title,
      description: `Source audit run: ${run.id}\nFile: ${finding.file}${finding.line ? `:${finding.line}` : ""}\nIssue: ${finding.issue}\nSuggested fix: ${finding.fix}`,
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

export async function pruneStaleWorkflowWorktrees(
  localCwd: string
): Promise<{ ok: boolean; pruned: number }> {
  const gitRoot = await resolveGitRoot(localCwd);
  if (!gitRoot) return { ok: false, pruned: 0 };
  // Check ALL active workflow runs across EVERY workspace (never prune another workspace's active worktree!)
  const globalActivePaths = listAllActiveWorkflowWorktreePaths();
  const wtRes = await runGit(gitRoot, ["worktree", "list", "--porcelain"]);
  if (!wtRes.ok) return { ok: false, pruned: 0 };

  let pruned = 0;
  const blocks = wtRes.stdout.split(/\r?\n\r?\n/);
  for (const blk of blocks) {
    const wtLine = blk.split(/\r?\n/).find((l) => l.startsWith("worktree "));
    const brLine = blk.split(/\r?\n/).find((l) => l.startsWith("branch "));
    if (!wtLine) continue;
    const wtPath = wtLine.slice("worktree ".length).trim();
    if (!wtPath.includes(".bitter-worktrees")) continue;
    const branch = brLine ? brLine.slice("branch refs/heads/".length).trim() : null;
    if (!branch?.startsWith("bitter-workflow/")) continue;
    if (globalActivePaths.has(normalizeWorktreePathKey(wtPath))) continue;
    await removeWorkflowWorktree(gitRoot, wtPath, branch);
    pruned += 1;
  }
  await runGit(gitRoot, ["worktree", "prune"]);
  invalidateEngineeringMetricsCache();
  return { ok: true, pruned };
}

// ---------- Core Staged Execution Engine ----------

async function executeWorkflowRun(
  runId: string,
  signal: AbortSignal,
  userFeedback?: string
): Promise<void> {
  const run = getWorkflowRun(runId);
  if (!run || signal.aborted) return;

  const baseCwd = run.workspaceCwd?.trim() || "";
  let baseIsDir = false;
  if (baseCwd) {
    try {
      baseIsDir = fs.statSync(baseCwd).isDirectory();
    } catch {
      baseIsDir = false;
    }
  }
  if (!baseIsDir) {
    throw new Error("Workspace directory is missing or invalid; aborting workflow safely.");
  }

  updateWorkflowRun(runId, { status: "running", error: null });

  const liveCatalog = await fetchLiveModels();
  if (signal.aborted) return;

  const requestedModel = run.model?.trim() || "smartest";
  const parsedSelection = parseModelSelection(requestedModel);
  const isExplicitCustomModel =
    parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);

  const selectedChain = resolveModelChain(requestedModel, liveCatalog.models);
  const smartChain = resolveModelChain("smartest", liveCatalog.models);
  const balancedChain = resolveModelChain("balanced", liveCatalog.models);
  const fastChain = resolveSubagentModelChain(liveCatalog.models, balancedChain);
  const effectiveSmart =
    selectedChain.length > 0
      ? selectedChain
      : smartChain.length > 0
        ? smartChain
        : balancedChain;
  // When user explicitly picks a specific LLM in Agent Hub, honor it across ALL stages instead of downgrading to free-tier fast routing
  const effectiveFast = isExplicitCustomModel
    ? effectiveSmart
    : fastChain.length > 0
      ? fastChain
      : effectiveSmart;

  const primaryCoderModel = effectiveSmart[0] || "";
  const crossCritic = isExplicitCustomModel
    ? null
    : selectCrossFamilyCriticModel(primaryCoderModel, liveCatalog.models, effectiveFast);
  const reviewerChain = isExplicitCustomModel
    ? effectiveSmart
    : crossCritic
      ? [crossCritic.modelId, ...effectiveFast.filter((id) => id !== crossCritic.modelId)]
      : effectiveFast;

  const emptyFileMap = new Map<string, string>();
  const stageIdxOf = (key: string) =>
    Math.max(0, run.stages.findIndex((s) => s.stageKey === key));

  // ---------- Preset: deep_audit (Read-Only Parallel Domain Auditors) ----------
  if (run.preset === "deep_audit") {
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
      tasks: [
        {
          role: "Architecture & Design Auditor",
          preset: "reviewer",
          allowWrite: false,
          ...(isExplicitCustomModel ? { modelChainOverride: effectiveSmart } : {}),
          prompt: `Audit architecture, module boundaries, and design debt for:\n${run.prompt}\nCite exact path:line for every finding.`,
        },
        {
          role: "Logic & Edge-Case Hunter",
          preset: "reviewer",
          allowWrite: false,
          ...(isExplicitCustomModel ? { modelChainOverride: effectiveSmart } : {}),
          prompt: `Hunt for real logic bugs, race conditions, null/empty edge cases, and state-machine defects for:\n${run.prompt}\nCite exact path:line.`,
        },
        {
          role: "Security & Input Safety Auditor",
          preset: "reviewer",
          allowWrite: false,
          ...(isExplicitCustomModel ? { modelChainOverride: effectiveSmart } : {}),
          prompt: `Audit security boundaries, injection, path traversal, auth/ownership checks, and SSRF for:\n${run.prompt}\nCite exact path:line.`,
        },
        {
          role: "Performance & Test Auditor",
          preset: "reviewer",
          allowWrite: false,
          ...(isExplicitCustomModel ? { modelChainOverride: effectiveSmart } : {}),
          prompt: `Audit hot-path performance, memory/SQLite caps, and missing regression test coverage for:\n${run.prompt}\nCite exact path:line.`,
        },
      ],
      modelChain: reviewerChain,
      liveModels: liveCatalog.models,
      smartModelChain: effectiveSmart,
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
      modelChain: effectiveSmart,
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
    // Safety net: if Stage 02 output couldn't be parsed into findings, salvage directly from Stage 01 domain reports so audit work is never lost!
    if (parsedAudit.findings.length === 0) {
      const fromDomains = parseReviewerFindingsFromText(auditCombined);
      if (fromDomains.findings.length > 0) {
        const deduped: WorkflowReviewFinding[] = [];
        const seenKeys = new Set<string>();
        for (const f of fromDomains.findings) {
          const k = `${f.file.toLowerCase()}:${f.line ?? 0}:${f.issue.slice(0, 60).toLowerCase()}`;
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          deduped.push(f);
        }
        parsedAudit = {
          summary:
            parsedAudit.summary && !/^Review completed/i.test(parsedAudit.summary)
              ? parsedAudit.summary
              : `Aggregated ${deduped.length} finding(s) across ${succeededDomains.length} domain auditors.`,
          findings: deduped.slice(0, 20),
        };
      }
    }
    const readableRawReport = (aggRes.summary || auditCombined).slice(0, 14_000);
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
        rawReport: readableRawReport,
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
    return;
  }

  // ---------- Mutating Presets: STRICTLY Require Isolated Git Worktree (NEVER mutate live main repo!) ----------
  const gitRoot = await resolveGitRoot(baseCwd);
  if (signal.aborted) return;
  if (!gitRoot) {
    throw new Error(
      "Mutating Agent Hub workflows require a Git repository with at least one commit so edits run safely in an isolated worktree."
    );
  }

  let worktreePath = run.worktreePath;
  let worktreeBranch = run.worktreeBranch;

  if (userFeedback) {
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      throw new Error("Isolated workflow worktree no longer exists on disk; cannot resume changes safely.");
    }
  } else {
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      const wt = await createWorkflowWorktree(gitRoot, runId);
      if (signal.aborted) {
        if (wt.ok) await removeWorkflowWorktree(gitRoot, wt.worktreePath, wt.branch);
        return;
      }
      if (!wt.ok || !wt.worktreePath || !wt.branch) {
        throw new Error(
          wt.error ||
            "Failed to create isolated Git worktree (ensure repository has at least one commit on HEAD)."
        );
      }
      worktreePath = wt.worktreePath;
      worktreeBranch = wt.branch;
      updateWorkflowRun(runId, { worktreePath, worktreeBranch });
    }
  }

  const workCwd = worktreePath;
  let planContext = "";
  let autoFixRounds = run.autoFixRounds;

  // ---------- Stage 0 (Optional): Plan / Architect ----------
  if (!userFeedback && (run.preset === "plan_build_review" || run.preset === "parallel_slices")) {
    const isSlice = run.preset === "parallel_slices";
    const sKey = isSlice ? "architect" : "plan";
    const sRole = isSlice ? "Slice Planner" : "Architect";
    const sIdx = stageIdxOf(sKey);
    const t0 = Date.now();
    updateWorkflowRun(runId, { currentStage: sKey });
    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "running",
      startedAt: t0,
    });

    const planRes = await runSingleSubagent({
      spec: {
        role: sRole,
        preset: "planner",
        allowWrite: false,
        prompt: isSlice
          ? `Inspect the codebase and split this task into 2 to 4 disjoint, conflict-free implementation slices:\n${run.prompt}\nOutput a fenced \`\`\`json block: {"slices":[{"role":"...","files":["..."],"prompt":"..."}]}`
          : `Inspect the codebase and produce a tight, surgical implementation plan (exact files to edit, edge cases, verification command) for:\n${run.prompt}`,
      },
      modelChain: effectiveSmart,
      canUseLocalFs: true,
      localCwd: workCwd,
      allowMutations: false,
      fileMap: emptyFileMap,
      signal,
      maxSteps: 6,
    });
    if (signal.aborted) return;

    if (planRes.status !== "done") {
      const err = planRes.error || planRes.summary || `${sRole} stage failed`;
      upsertWorkflowStageRun({
        runId,
        stageIndex: sIdx,
        stageKey: sKey,
        role: sRole,
        status: "failed",
        modelUsed: planRes.modelUsed,
        stepsCount: planRes.stepsCount,
        durationMs: Date.now() - t0,
        finishedAt: Date.now(),
        error: err,
      });
      throw new Error(err);
    }

    planContext = planRes.summary;
    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "done",
      modelUsed: planRes.modelUsed,
      stepsCount: planRes.stepsCount,
      durationMs: Date.now() - t0,
      finishedAt: Date.now(),
      handoff: {
        scopeFiles: [],
        summary: planContext.slice(0, 2500),
        findings: [],
      },
    });
  }

  // ---------- Stage 1: Implement (skipped when resuming on user Request Changes feedback) ----------
  if (!userFeedback) {
    const isParallel = run.preset === "parallel_slices";
    const sKey = isParallel ? "implement_slices" : "implement";
    const sRole = isParallel ? "Parallel Coders" : "Implement";
    const sIdx = stageIdxOf(sKey);
    const tImpl = Date.now();
    updateWorkflowRun(runId, { currentStage: sKey });
    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "running",
      startedAt: tImpl,
    });

    let implSummary = "";
    let implSteps = 0;
    let implModel: string | undefined;
    let implFailedErr: string | null = null;

    if (isParallel) {
      const slices = parseParallelSliceSpecs(planContext, run.prompt);
      const sliceResults = await runParallelSubagents({
        tasks: slices.map((s) => ({
          role: s.role,
          preset: "coder" as const,
          allowWrite: true,
          workspace: "worktree" as const,
          ...(isExplicitCustomModel ? { modelChainOverride: effectiveSmart } : {}),
          prompt: s.prompt,
        })),
        modelChain: effectiveSmart,
        liveModels: liveCatalog.models,
        smartModelChain: effectiveSmart,
        canUseLocalFs: true,
        localCwd: workCwd,
        allowMutations: true,
        fileMap: emptyFileMap,
        signal,
        maxSteps: 10,
        maxConcurrency: 3,
        perStepTimeoutMs: 75_000,
      });
      if (signal.aborted) return;
      const doneSlices = sliceResults.filter((r) => r.status === "done");
      if (doneSlices.length === 0) {
        implFailedErr = sliceResults[0]?.error || "All parallel slice coders failed.";
      }
      implSummary = sliceResults.map((r) => `### ${r.role} (${r.status})\n${r.summary}`).join("\n\n");
      implSteps = sliceResults.reduce((acc, r) => acc + r.stepsCount, 0);
      implModel = sliceResults[0]?.modelUsed;
    } else {
      const implRes = await runSingleSubagent({
        spec: {
          role: "Implementer",
          preset: "coder",
          allowWrite: true,
          prompt: [
            `Implement this task cleanly and surgically in the workspace:`,
            run.prompt,
            planContext ? `\nArchitect Plan:\n${planContext.slice(0, 4000)}` : "",
            `\nApply minimal, well-typed edits with edit_file/write_file and report exact files changed.`,
          ]
            .filter(Boolean)
            .join("\n"),
        },
        modelChain: effectiveSmart,
        canUseLocalFs: true,
        localCwd: workCwd,
        allowMutations: true,
        fileMap: emptyFileMap,
        signal,
        maxSteps: 12,
      });
      if (signal.aborted) return;
      if (implRes.status !== "done") {
        implFailedErr = implRes.error || implRes.summary || "Implementer sub-agent failed.";
      }
      implSummary = implRes.summary;
      implSteps = implRes.stepsCount;
      implModel = implRes.modelUsed;
    }

    const diffAfterImpl = await inspectWorktreeDiff(workCwd, gitRoot);
    if (signal.aborted) return;
    updateWorkflowRun(runId, {
      changedFiles: diffAfterImpl.changedFiles,
      diffPreview: diffAfterImpl.diffPreview,
    });

    if (implFailedErr) {
      upsertWorkflowStageRun({
        runId,
        stageIndex: sIdx,
        stageKey: sKey,
        role: sRole,
        status: "failed",
        modelUsed: implModel,
        stepsCount: implSteps,
        durationMs: Date.now() - tImpl,
        finishedAt: Date.now(),
        error: implFailedErr,
      });
      throw new Error(implFailedErr);
    }

    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "done",
      modelUsed: implModel,
      stepsCount: implSteps,
      durationMs: Date.now() - tImpl,
      finishedAt: Date.now(),
      handoff: {
        scopeFiles: diffAfterImpl.changedFiles,
        summary: implSummary.slice(0, 2500),
        findings: [],
        diffStats: {
          filesChanged: diffAfterImpl.changedFiles.length,
          insertions: diffAfterImpl.insertions,
          deletions: diffAfterImpl.deletions,
        },
      },
    });
  } else {
    // Resuming via Request Changes: apply user feedback directly in Auto-Fix stage first!
    const fixIdx = stageIdxOf("autofix");
    const tFix = Date.now();
    autoFixRounds += 1;
    updateWorkflowRun(runId, { currentStage: "autofix", autoFixRounds });
    upsertWorkflowStageRun({
      runId,
      stageIndex: fixIdx,
      stageKey: "autofix",
      role: "Auto-Fix",
      status: "running",
      startedAt: tFix,
    });

    const fixRes = await runSingleSubagent({
      spec: {
        role: "Auto-Fixer (Requested Changes)",
        preset: "coder",
        allowWrite: true,
        prompt: `Apply the user's requested changes inside this existing worktree.\nOriginal task: ${run.prompt}\nUser feedback:\n${userFeedback}\nMake clean, targeted edits and summarize what changed.`,
      },
      modelChain: effectiveSmart,
      canUseLocalFs: true,
      localCwd: workCwd,
      allowMutations: true,
      fileMap: emptyFileMap,
      signal,
      maxSteps: 10,
    });
    if (signal.aborted) return;

    const diffAfterFix = await inspectWorktreeDiff(workCwd, gitRoot);
    if (signal.aborted) return;
    updateWorkflowRun(runId, {
      changedFiles: diffAfterFix.changedFiles,
      diffPreview: diffAfterFix.diffPreview,
    });

    if (fixRes.status !== "done") {
      const fixErr = fixRes.error || fixRes.summary || "Auto-Fixer failed on requested changes.";
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "failed",
        modelUsed: fixRes.modelUsed,
        stepsCount: fixRes.stepsCount,
        durationMs: Date.now() - tFix,
        finishedAt: Date.now(),
        error: fixErr,
      });
      throw new Error(fixErr);
    }

    upsertWorkflowStageRun({
      runId,
      stageIndex: fixIdx,
      stageKey: "autofix",
      role: "Auto-Fix",
      status: "done",
      modelUsed: fixRes.modelUsed,
      stepsCount: fixRes.stepsCount,
      durationMs: Date.now() - tFix,
      finishedAt: Date.now(),
      handoff: {
        scopeFiles: diffAfterFix.changedFiles,
        summary: fixRes.summary.slice(0, 2500),
        findings: [],
      },
    });
  }

  // ---------- Stages 2–4: Independent Review <-> Auto-Fix <-> Verify Gate ----------
  const reviewIdx = stageIdxOf("review");
  const fixIdx = stageIdxOf("autofix");
  const verifyIdx = stageIdxOf("verify");
  const mergeIdx = stageIdxOf("merge_gate");

  let latestFindings: WorkflowReviewFinding[] = [];
  let latestReviewSummary = "";
  let reviewSucceeded = false;
  let verifyStatus: "pending" | "passed" | "failed" | "skipped" = "pending";
  let verifyCommand: string | null = null;
  let verifyOutput: string | null = null;
  let localFixLoops = 0;

  while (!signal.aborted) {
    // Independent Review Stage
    const diffSnap = await inspectWorktreeDiff(workCwd, gitRoot);
    if (signal.aborted) return;
    const tRev = Date.now();
    updateWorkflowRun(runId, {
      currentStage: "review",
      changedFiles: diffSnap.changedFiles,
      diffPreview: diffSnap.diffPreview,
    });
    upsertWorkflowStageRun({
      runId,
      stageIndex: reviewIdx,
      stageKey: "review",
      role: "Independent Review",
      status: "running",
      startedAt: tRev,
    });

    const revRes = await runSingleSubagent({
      spec: {
        role: "Independent Reviewer",
        preset: "reviewer",
        allowWrite: false,
        prompt: [
          `Perform an independent, adversarial review of the changes made for this task:`,
          `Task: ${run.prompt}`,
          `Changed files (${diffSnap.changedFiles.length}): ${diffSnap.changedFiles.join(", ") || "(none)"}`,
          `Diff:\n\`\`\`diff\n${diffSnap.diffPreview.slice(0, 14_000)}\n\`\`\``,
          `Report ONLY real bugs, security flaws, broken edge cases, or type/logic regressions (zero style nits).`,
          `Return a concise summary plus a fenced \`\`\`json block:`,
          `{"summary":"...","findings":[{"severity":"critical|high|medium|low","file":"path","line":10,"issue":"...","fix":"..."}]}`,
        ].join("\n\n"),
      },
      modelChain: reviewerChain,
      canUseLocalFs: true,
      localCwd: workCwd,
      allowMutations: false,
      fileMap: emptyFileMap,
      signal,
      maxSteps: 5,
    });
    if (signal.aborted) return;

    if (revRes.status !== "done") {
      reviewSucceeded = false;
      const revErr = revRes.error || revRes.summary || "Independent Reviewer failed.";
      latestReviewSummary = `Review failed: ${revErr}`;
      upsertWorkflowStageRun({
        runId,
        stageIndex: reviewIdx,
        stageKey: "review",
        role: "Independent Review",
        status: "failed",
        modelUsed: revRes.modelUsed,
        stepsCount: revRes.stepsCount,
        durationMs: Date.now() - tRev,
        finishedAt: Date.now(),
        error: revErr,
      });
      updateWorkflowRun(runId, { reviewSummary: latestReviewSummary });
      throw new Error(`Independent Review failed: ${revErr}`);
    }

    reviewSucceeded = true;
    const parsedRev = parseReviewerFindingsFromText(revRes.summary);
    latestFindings = parsedRev.findings;
    latestReviewSummary = parsedRev.summary;
    const revHandoff: WorkflowStageHandoff = {
      scopeFiles: diffSnap.changedFiles,
      summary: latestReviewSummary,
      findings: latestFindings,
    };
    upsertWorkflowStageRun({
      runId,
      stageIndex: reviewIdx,
      stageKey: "review",
      role: "Independent Review",
      status: "done",
      modelUsed: revRes.modelUsed,
      stepsCount: revRes.stepsCount,
      durationMs: Date.now() - tRev,
      finishedAt: Date.now(),
      handoff: revHandoff,
    });
    updateWorkflowRun(runId, {
      reviewSummary: latestReviewSummary,
      reviewFindings: latestFindings,
    });

    // If reviewer found Critical/High issues and we have Auto-Fix budget left -> fix & re-review
    if (hasBlockingReviewFindings(latestFindings) && localFixLoops < MAX_WORKFLOW_AUTOFIX_ROUNDS) {
      localFixLoops += 1;
      autoFixRounds += 1;
      const tFix = Date.now();
      updateWorkflowRun(runId, { currentStage: "autofix", autoFixRounds });
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "running",
        startedAt: tFix,
      });

      const blockingList = latestFindings
        .filter((f) => f.severity === "critical" || f.severity === "high")
        .map(
          (f) =>
            `- [${f.severity.toUpperCase()}] ${f.file}${f.line ? `:${f.line}` : ""}: ${f.issue} -> Fix: ${f.fix}`
        )
        .join("\n");

      const fixRes = await runSingleSubagent({
        spec: {
          role: "Auto-Fixer",
          preset: "coder",
          allowWrite: true,
          prompt: `Fix ALL critical/high findings reported by the Independent Reviewer (round ${localFixLoops}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n${blockingList}\n\nKeep changes minimal and exact.`,
        },
        modelChain: effectiveSmart,
        canUseLocalFs: true,
        localCwd: workCwd,
        allowMutations: true,
        fileMap: emptyFileMap,
        signal,
        maxSteps: 10,
      });
      if (signal.aborted) return;

      if (fixRes.status !== "done") {
        const fixErr = fixRes.error || fixRes.summary || "Auto-Fixer failed.";
        upsertWorkflowStageRun({
          runId,
          stageIndex: fixIdx,
          stageKey: "autofix",
          role: "Auto-Fix",
          status: "failed",
          modelUsed: fixRes.modelUsed,
          stepsCount: fixRes.stepsCount,
          durationMs: Date.now() - tFix,
          finishedAt: Date.now(),
          error: fixErr,
        });
        throw new Error(fixErr);
      }

      const diffAfterAutoFix = await inspectWorktreeDiff(workCwd, gitRoot);
      if (signal.aborted) return;
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "done",
        modelUsed: fixRes.modelUsed,
        stepsCount: fixRes.stepsCount,
        durationMs: Date.now() - tFix,
        finishedAt: Date.now(),
        handoff: {
          scopeFiles: diffAfterAutoFix.changedFiles,
          summary: fixRes.summary.slice(0, 2500),
          findings: [],
        },
      });
      continue;
    }

    // Verification Gate Stage
    const tVer = Date.now();
    updateWorkflowRun(runId, { currentStage: "verify" });
    upsertWorkflowStageRun({
      runId,
      stageIndex: verifyIdx,
      stageKey: "verify",
      role: "Verify Gate",
      status: "running",
      startedAt: tVer,
    });

    const latestDiffForVer = await inspectWorktreeDiff(workCwd, gitRoot);
    if (signal.aborted) return;
    const verRes = await runProjectVerification(workCwd, "auto", {
      touchedPaths: latestDiffForVer.changedFiles,
    });
    if (signal.aborted) return;

    const noVerifier = /no recognized package manager\/test runner/i.test(verRes.output || "");
    verifyCommand = verRes.command || "verify:auto";
    verifyOutput = extractVerifyErrorWindow({
      exitCode: verRes.exitCode,
      output: verRes.output,
    });
    verifyStatus = noVerifier ? "skipped" : verRes.exitCode === 0 ? "passed" : "failed";

    upsertWorkflowStageRun({
      runId,
      stageIndex: verifyIdx,
      stageKey: "verify",
      role: "Verify Gate",
      status: verifyStatus === "failed" ? "failed" : "done",
      stepsCount: 1,
      durationMs: Date.now() - tVer,
      finishedAt: Date.now(),
      handoff: {
        scopeFiles: latestDiffForVer.changedFiles,
        summary:
          verifyStatus === "passed"
            ? `${verifyCommand} passed (exit 0).`
            : verifyStatus === "skipped"
              ? "No automatic test runner detected."
              : `${verifyCommand} failed (exit ${verRes.exitCode}).`,
        findings: [],
        verification: {
          command: verifyCommand ?? "verify:auto",
          exitCode: verRes.exitCode,
          passed: verifyStatus !== "failed",
          outputTail: (verifyOutput ?? "").slice(-1500),
        },
      },
    });
    updateWorkflowRun(runId, {
      changedFiles: latestDiffForVer.changedFiles,
      diffPreview: latestDiffForVer.diffPreview,
      verifyStatus,
      verifyCommand,
      verifyOutput,
    });

    if (verifyStatus === "failed" && localFixLoops < MAX_WORKFLOW_AUTOFIX_ROUNDS) {
      localFixLoops += 1;
      autoFixRounds += 1;
      const tFix = Date.now();
      updateWorkflowRun(runId, { currentStage: "autofix", autoFixRounds });
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "running",
        startedAt: tFix,
      });

      const fixRes = await runSingleSubagent({
        spec: {
          role: "Auto-Fixer (Verification)",
          preset: "coder",
          allowWrite: true,
          prompt: `Verification failed (${verifyCommand}, exit ${verRes.exitCode}). Fix the root cause cleanly (round ${localFixLoops}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n\n${verifyOutput}`,
        },
        modelChain: effectiveSmart,
        canUseLocalFs: true,
        localCwd: workCwd,
        allowMutations: true,
        fileMap: emptyFileMap,
        signal,
        maxSteps: 10,
      });
      if (signal.aborted) return;

      if (fixRes.status !== "done") {
        const fixErr = fixRes.error || fixRes.summary || "Auto-Fixer failed on verification fix.";
        upsertWorkflowStageRun({
          runId,
          stageIndex: fixIdx,
          stageKey: "autofix",
          role: "Auto-Fix",
          status: "failed",
          modelUsed: fixRes.modelUsed,
          stepsCount: fixRes.stepsCount,
          durationMs: Date.now() - tFix,
          finishedAt: Date.now(),
          error: fixErr,
        });
        throw new Error(fixErr);
      }

      const diffAfterVerFix = await inspectWorktreeDiff(workCwd, gitRoot);
      if (signal.aborted) return;
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "done",
        modelUsed: fixRes.modelUsed,
        stepsCount: fixRes.stepsCount,
        durationMs: Date.now() - tFix,
        finishedAt: Date.now(),
        handoff: {
          scopeFiles: diffAfterVerFix.changedFiles,
          summary: fixRes.summary.slice(0, 2500),
          findings: [],
        },
      });
      continue;
    }

    if (autoFixRounds === 0 && !userFeedback) {
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "skipped",
        stepsCount: 0,
        finishedAt: Date.now(),
      });
    }
    break;
  }

  if (signal.aborted) return;

  // ---------- Stage 5: Approve & Merge Gate ----------
  const finalDiff = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return;

  const canAutoMerge =
    run.autonomy === "full_auto" &&
    reviewSucceeded &&
    verifyStatus !== "failed" &&
    !hasBlockingReviewFindings(latestFindings);

  upsertWorkflowStageRun({
    runId,
    stageIndex: mergeIdx,
    stageKey: "merge_gate",
    role: "Approve & Merge",
    status: "waiting",
    stepsCount: 0,
  });

  updateWorkflowRun(runId, {
    status: "awaiting_approval",
    currentStage: "merge_gate",
    changedFiles: finalDiff.changedFiles,
    diffPreview: finalDiff.diffPreview,
    reviewSummary: latestReviewSummary,
    reviewFindings: latestFindings,
    autoFixRounds,
    verifyStatus,
    verifyCommand,
    verifyOutput,
    finishedAt: Date.now(),
  });

  if (run.taskId) {
    updateEngineeringTask(run.taskId, { status: "in_review", activeRunId: run.id });
  }

  if (canAutoMerge) {
    const mergeOutcome = await approveAndMergeWorkflowRun(runId, {
      allowFromInternalAutoMerge: true,
    });
    if (!mergeOutcome.ok) {
      updateWorkflowRun(runId, { error: mergeOutcome.message });
    }
  }
}
