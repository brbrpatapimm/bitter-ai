import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import { extractCodeSymbolManifest } from "@/lib/efficiency-engine";
import { redactSecrets } from "@/lib/secret-mask";
import {
  extractMustKeepFacts,
  type MustKeepFact,
} from "@/lib/compactor/must-keep";
import {
  extractScopedTargets,
  isExplicitRevokeAllClause,
} from "@/lib/compactor/constraint-targets";
import {
  buildToolCallMetaMap,
  extractContentText,
  type DeadEndEntry,
} from "@/lib/compactor/types";

export interface TrackedFileVersion {
  path: string;
  symbols?: string;
  version?: string;
}

export interface TrackedBackgroundJob {
  id: string;
  label: string;
  status: "running" | "queued" | "in_progress";
}

export interface ActiveContextState {
  projectRules: string[];
  userInstructions: {
    goals: string[];
    constraints: MustKeepFact[];
    corrections: MustKeepFact[];
  };
  agentConclusions: {
    decisions: MustKeepFact[];
    openTasks: MustKeepFact[];
    resolvedTasks: string[];
    checkpoints: string[];
  };
  toolEvidence: {
    failedHypotheses: DeadEndEntry[];
    failedTests: MustKeepFact[];
    fileVersions: TrackedFileVersion[];
    runningJobs: TrackedBackgroundJob[];
  };
}

export interface SummaryValidationResult {
  valid: boolean;
  sanitized: string;
  reason: string | null;
}

const PROJECT_RULE_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:project rule|workspace rule|policy|aturan proyek|rule)\s*:\s*(.+)$/i;
const RUNNING_JOB_TEXT_RE =
  /\b(?:job|background job|worker)\s*(?:id\s*[:=#]?\s*)?([a-z0-9][a-z0-9._-]{2,40})\b[^\n]{0,120}\b(?:running|in_progress|berjalan|sedang berjalan|queued)\b/i;
const FINISHED_JOB_TEXT_RE =
  /\b(?:job|background job|worker)\s*(?:id\s*[:=#]?\s*)?([a-z0-9][a-z0-9._-]{2,40})\b[^\n]{0,120}\b(?:completed|finished|stopped|cancelled|canceled|failed|selesai|dihentikan)\b/i;
const CHECKPOINT_ID_RE =
  /\b(?:checkpoint|cp)[-_:\s#]+([a-z0-9][a-z0-9._-]{2,40})\b/i;
const LIFT_OR_OVERRIDE_RE =
  /\b(?:boleh\s+(?:edit|ubah|sentuh|modify)|you\s+may\s+(?:edit|modify)|allow\s+editing|all\s+restrictions\s+(?:are\s+)?(?:lifted|cancelled|canceled|removed)|cabut\s+semua\s+larangan|lift\s+all\s+restrictions|restrictions?\s+(?:lifted|removed|cancelled|revoked))\b/i;

function parseCarriedStateBlock(
  systemText: string,
  projectRules: Set<string>,
  fileVersions: Map<string, TrackedFileVersion>,
  runningJobs: Map<string, TrackedBackgroundJob>,
  checkpoints: Set<string>
): void {
  const withoutSummary = systemText.replace(/<context_summary[\s\S]*?<\/context_summary>/gi, "");
  const match = /<active_context_state[^>]*>([\s\S]*?)<\/active_context_state>/i.exec(withoutSummary);
  if (!match) return;
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    const ruleM = /^-\s*\[project_rule\]\s*(.+)$/i.exec(line);
    if (ruleM) {
      projectRules.add(redactSecrets(ruleM[1].trim()).slice(0, 220));
      continue;
    }
    const fileM = /^-\s*\[file_version\]\s*([^\s(|]+)(?:\s*\(([^)]+)\))?(?:\s*@\s*([^\s]+))?$/i.exec(line);
    if (fileM) {
      fileVersions.set(fileM[1].trim(), {
        path: fileM[1].trim(),
        symbols: fileM[2]?.trim() || undefined,
        version: fileM[3]?.trim() || undefined,
      });
      continue;
    }
    const jobM = /^-\s*\[running_job\]\s*([^\s:]+)\s*:\s*(.+?)\s*\((running|queued|in_progress)\)$/i.exec(line);
    if (jobM) {
      runningJobs.set(jobM[1].trim(), {
        id: jobM[1].trim(),
        label: redactSecrets(jobM[2].trim()).slice(0, 140),
        status: jobM[3].toLowerCase() as TrackedBackgroundJob["status"],
      });
      continue;
    }
    const cpM = /^-\s*\[checkpoint\]\s*(.+)$/i.exec(line);
    if (cpM) {
      checkpoints.add(cpM[1].trim().slice(0, 80));
    }
  }
}

function recordToolPayloadMetadata(
  rawToolText: string,
  toolMeta: { name: string; target: string } | undefined,
  runningJobs: Map<string, TrackedBackgroundJob>,
  checkpoints: Set<string>,
  fileVersions: Map<string, TrackedFileVersion>
): void {
  const trimmed = rawToolText.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const jobId =
        typeof parsed.jobId === "string"
          ? parsed.jobId.trim()
          : typeof parsed.serverId === "string"
            ? parsed.serverId.trim()
            : typeof parsed.taskId === "string"
              ? parsed.taskId.trim()
              : "";
      const statusStr = typeof parsed.status === "string" ? parsed.status.toLowerCase() : "";
      const isRunning =
        parsed.running === true ||
        statusStr === "running" ||
        statusStr === "queued" ||
        statusStr === "in_progress";
      const isTerminal =
        parsed.running === false ||
        statusStr === "completed" ||
        statusStr === "failed" ||
        statusStr === "stopped" ||
        statusStr === "cancelled" ||
        statusStr === "canceled";
      if (jobId) {
        if (isTerminal) {
          runningJobs.delete(jobId);
        } else if (isRunning) {
          const label =
            typeof parsed.label === "string"
              ? parsed.label
              : typeof parsed.command === "string"
                ? parsed.command
                : typeof parsed.url === "string"
                  ? parsed.url
                  : toolMeta?.target || toolMeta?.name || "background job";
          runningJobs.set(jobId, {
            id: jobId,
            label: redactSecrets(label).replace(/\s+/g, " ").trim().slice(0, 140),
            status: statusStr === "queued" ? "queued" : statusStr === "in_progress" ? "in_progress" : "running",
          });
        }
      }

      const cp =
        typeof parsed.checkpointId === "string"
          ? parsed.checkpointId.trim()
          : typeof parsed.turnCheckpointId === "string"
            ? parsed.turnCheckpointId.trim()
            : "";
      if (cp) checkpoints.add(cp.slice(0, 80));

      const filePath =
        typeof parsed.path === "string"
          ? parsed.path.trim()
          : typeof parsed.filePath === "string"
            ? parsed.filePath.trim()
            : "";
      const versionHash =
        typeof parsed.contentHash === "string"
          ? parsed.contentHash.trim()
          : typeof parsed.hash === "string"
            ? parsed.hash.trim()
            : typeof parsed.version === "string"
              ? parsed.version.trim()
              : "";
      if (filePath && versionHash) {
        const existing = fileVersions.get(filePath);
        fileVersions.set(filePath, {
          path: filePath,
          symbols: existing?.symbols,
          version: versionHash.slice(0, 24),
        });
      }
      return;
    } catch {
      // Fall through to structured regex scan
    }
  }

  const doneMatch = FINISHED_JOB_TEXT_RE.exec(trimmed);
  if (doneMatch) runningJobs.delete(doneMatch[1]);
  const runMatch = RUNNING_JOB_TEXT_RE.exec(trimmed);
  if (runMatch && !doneMatch) {
    runningJobs.set(runMatch[1], {
      id: runMatch[1],
      label: redactSecrets(toolMeta?.target || runMatch[0]).replace(/\s+/g, " ").trim().slice(0, 140),
      status: "running",
    });
  }
  const cpMatch = CHECKPOINT_ID_RE.exec(trimmed);
  if (cpMatch) checkpoints.add(cpMatch[1]);
}

function recordAssistantToolCallMetadata(
  toolCalls: NonNullable<ChatCompressionMessage["tool_calls"]>,
  fileVersions: Map<string, TrackedFileVersion>
): void {
  for (const tc of toolCalls) {
    const name = tc.function?.name || "";
    if (name !== "edit_file" && name !== "write_file") continue;
    try {
      const args = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
      const filePath = typeof args.path === "string" ? args.path.trim() : "";
      if (!filePath) continue;
      const prev = fileVersions.get(filePath);
      const body =
        typeof args.content === "string"
          ? args.content
          : typeof args.replacement === "string"
            ? args.replacement
            : "";
      let symbols = prev?.symbols;
      if (body) {
        const pruned = /\|\s*symbols:\s*([^\]]+)\]/i.exec(body);
        symbols = pruned ? pruned[1].trim() : extractCodeSymbolManifest(body, filePath) || symbols;
      }
      fileVersions.set(filePath, {
        path: filePath,
        symbols,
        version: prev?.version,
      });
    } catch {
      // Ignore malformed tool args
    }
  }
}

/**
 * Deterministic canonical active-state reducer shared by manual and automatic compaction.
 * Computes active state across ALL messages up to the latest tail turn, strictly separating:
 *   1. projectRules (system/workspace policy)
 *   2. userInstructions (goals, active constraints, topic-scoped corrections)
 *   3. agentConclusions (decisions, open/resolved tasks, checkpoints)
 *   4. toolEvidence (failed hypotheses, failed tests, file versions, running jobs)
 */
export function reduceActiveContextState<T extends ChatCompressionMessage>(
  messages: T[],
  options?: { deadEnds?: DeadEndEntry[] }
): ActiveContextState {
  const allFacts = extractMustKeepFacts(messages);
  const projectRules = new Set<string>();
  const goals: string[] = [];
  const fileVersions = new Map<string, TrackedFileVersion>();
  const runningJobs = new Map<string, TrackedBackgroundJob>();
  const checkpoints = new Set<string>();
  const metaMap = buildToolCallMetaMap(messages);

  for (const msg of messages) {
    const txt = extractContentText(msg.content).trim();
    if (msg.role === "system" && txt) {
      parseCarriedStateBlock(txt, projectRules, fileVersions, runningJobs, checkpoints);
      const withoutBlocks = txt
        .replace(/<context_summary[\s\S]*?<\/context_summary>/gi, "")
        .replace(/<must_keep_facts[\s\S]*?<\/must_keep_facts>/gi, "")
        .replace(/<active_context_state[\s\S]*?<\/active_context_state>/gi, "");
      for (const line of withoutBlocks.split(/\r?\n/)) {
        const m = PROJECT_RULE_LINE_RE.exec(line);
        if (m) projectRules.add(redactSecrets(m[1].trim()).slice(0, 220));
      }
    } else if (msg.role === "user" && txt) {
      const compactGoal = redactSecrets(txt).replace(/\s+/g, " ").trim().slice(0, 220);
      if (compactGoal) goals.push(compactGoal);
      const doneM = FINISHED_JOB_TEXT_RE.exec(txt);
      if (doneM) runningJobs.delete(doneM[1]);
      const runM = RUNNING_JOB_TEXT_RE.exec(txt);
      if (runM && !doneM) {
        runningJobs.set(runM[1], {
          id: runM[1],
          label: redactSecrets(runM[0]).replace(/\s+/g, " ").trim().slice(0, 140),
          status: "running",
        });
      }
      const cpM = CHECKPOINT_ID_RE.exec(txt);
      if (cpM) checkpoints.add(cpM[1]);
    } else if (msg.role === "assistant") {
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        recordAssistantToolCallMetadata(msg.tool_calls, fileVersions);
      }
      if (txt) {
        const cpM = CHECKPOINT_ID_RE.exec(txt);
        if (cpM) checkpoints.add(cpM[1]);
      }
    } else if (msg.role === "tool" && txt) {
      const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
      recordToolPayloadMetadata(txt, meta, runningJobs, checkpoints, fileVersions);
    }
  }

  const activeFacts = allFacts.filter((f) => !f.superseded && !f.completed);
  const resolvedTasks = allFacts
    .filter((f) => f.kind === "open_task" && f.completed)
    .map((f) => f.text);

  return {
    projectRules: Array.from(projectRules).slice(-8),
    userInstructions: {
      goals: goals.slice(-2),
      constraints: activeFacts.filter((f) => f.kind === "constraint"),
      corrections: activeFacts.filter((f) => f.kind === "correction"),
    },
    agentConclusions: {
      decisions: activeFacts.filter((f) => f.kind === "decision").slice(-8),
      openTasks: activeFacts.filter((f) => f.kind === "open_task"),
      resolvedTasks: Array.from(new Set(resolvedTasks)).slice(-8),
      checkpoints: Array.from(checkpoints).slice(-6),
    },
    toolEvidence: {
      failedHypotheses: (options?.deadEnds ?? []).slice(-10),
      failedTests: activeFacts.filter((f) => f.kind === "failed_test").slice(-6),
      fileVersions: Array.from(fileVersions.values()).slice(-16),
      runningJobs: Array.from(runningJobs.values()).slice(-8),
    },
  };
}

export function formatActiveContextStateBlock(state: ActiveContextState): string {
  const lines: string[] = [];
  for (const rule of state.projectRules) {
    lines.push(`- [project_rule] ${rule}`);
  }
  for (const job of state.toolEvidence.runningJobs) {
    lines.push(`- [running_job] ${job.id}: ${job.label} (${job.status})`);
  }
  for (const fv of state.toolEvidence.fileVersions) {
    const symPart = fv.symbols ? ` (${fv.symbols})` : "";
    const verPart = fv.version ? ` @ ${fv.version}` : "";
    lines.push(`- [file_version] ${fv.path}${symPart}${verPart}`);
  }
  for (const cp of state.agentConclusions.checkpoints) {
    lines.push(`- [checkpoint] ${cp}`);
  }
  if (lines.length === 0) return "";
  return [
    '<active_context_state authoritative="true">',
    ...lines,
    "</active_context_state>",
  ].join("\n");
}

/**
 * Validates LLM-generated summary prose before accepting it.
 * - Rejects empty, too-short, malformed XML, raw error JSON, or permission-override drift.
 * - Strips any model-authored <must_keep_facts> / <active_context_state> tags so trusted
 *   deterministic state is always attached once outside LLM free text.
 */
export function validateSemanticSummaryOutput(
  rawOutput: string | null | undefined,
  state: ActiveContextState
): SummaryValidationResult {
  const trimmed = (rawOutput ?? "").trim();
  if (!trimmed) {
    return { valid: false, sanitized: "", reason: "empty_llm_summary" };
  }
  if (trimmed.length < 60) {
    return { valid: false, sanitized: "", reason: "too_short_llm_summary" };
  }
  if (/^\s*\{\s*"error"\s*:/i.test(trimmed)) {
    return { valid: false, sanitized: "", reason: "error_json_llm_summary" };
  }

  // Reject unbalanced <context_summary> markup
  const openCount = (trimmed.match(/<context_summary\b[^>]*>/gi) ?? []).length;
  const closeCount = (trimmed.match(/<\/context_summary>/gi) ?? []).length;
  if (openCount !== closeCount || openCount > 1) {
    return { valid: false, sanitized: "", reason: "malformed_summary_markup" };
  }

  // Reject model-authored attempts to lift or contradict active user constraints
  if (state.userInstructions.constraints.length > 0 && LIFT_OR_OVERRIDE_RE.test(trimmed)) {
    const revoke = isExplicitRevokeAllClause(trimmed);
    const mentionedTargets = extractScopedTargets(trimmed).map((t) => t.normalized);
    const contradictsActive =
      revoke.revokeAll ||
      /\b(?:all\s+restrictions|restrictions?\s+(?:lifted|removed|cancelled|revoked))\b/i.test(trimmed) ||
      state.userInstructions.constraints.some(
        (c) => c.target && mentionedTargets.includes(c.target)
      );
    if (contradictsActive) {
      return { valid: false, sanitized: "", reason: "permission_override_drift" };
    }
  }

  const sanitizedInner = trimmed
    .replace(/<must_keep_facts[\s\S]*?<\/must_keep_facts>\s*/gi, "")
    .replace(/<active_context_state[\s\S]*?<\/active_context_state>\s*/gi, "")
    .trim();

  if (sanitizedInner.length < 40) {
    return { valid: false, sanitized: "", reason: "empty_after_strip" };
  }

  const wrapped = sanitizedInner.includes("<context_summary")
    ? sanitizedInner
    : `<context_summary tier="semantic-llm">\n${sanitizedInner}\n</context_summary>`;

  return { valid: true, sanitized: wrapped, reason: null };
}
