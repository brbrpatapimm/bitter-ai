import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { redactSecrets } from "@/lib/secret-mask";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { scanMemorySafety } from "@/lib/bitter-memory";

export type SkillOrigin = "user" | "bundled" | "imported" | "learned";
export type SkillLifecycleStatus =
  | "candidate"
  | "evaluated"
  | "enabled"
  | "suspended"
  | "archived";

export interface SkillVersionSnapshot {
  version: number;
  contentHash: string;
  content: string;
  triggers: string[];
  createdAt: string;
  approvedAt?: string;
  status: SkillLifecycleStatus;
  reason?: string;
}

export interface SkillVersionTelemetry {
  version: number;
  scope: string;
  runs: number;
  successes: number;
  failures: number;
  corrections: number;
  consecutiveFailures: number;
  successRate: number;
  lastUpdatedAt: string;
}

export interface SkillLifecycleRecord {
  slug: string;
  origin: SkillOrigin;
  scope: string;
  pinned: boolean;
  status: SkillLifecycleStatus;
  activeVersion: number;
  lastApprovedVersion: number | null;
  requiresUserApproval: boolean;
  versions: SkillVersionSnapshot[];
  telemetryByVersionScope: SkillVersionTelemetry[];
  lastEvaluation?: SkillReplayEvaluationSummary;
  filePath?: string;
  updatedAt: string;
}

export interface SkillReplayCase {
  id: string;
  kind: "relevant" | "near_miss";
  prompt: string;
  baselineToolCalls: number;
  withSkillToolCalls: number;
  baselineVerified: boolean;
  withSkillVerified: boolean;
}

export interface SkillReplayEvaluationSummary {
  passed: boolean;
  relevantTotal: number;
  relevantTriggered: number;
  nearMissTotal: number;
  nearMissFalsePositives: number;
  avgToolDelta: number;
  verificationRegressions: number;
  reasons: string[];
  evaluatedAt: string;
}

export interface LearnedSkillCandidateInput {
  slug: string;
  scope: string;
  goal: string;
  prerequisites: string[];
  triggers: string[];
  procedure: string[];
  failureControls: string[];
  verificationEvidence: string;
  prohibitions: string[];
  packageFiles?: string[];
  verificationPassed: boolean;
  evidenceFresh: boolean;
  autoMemoryEnabled?: boolean;
  expectedVersion?: number;
  filePath?: string;
  baseDataDir?: string;
}

interface SkillLedgerFile {
  schemaVersion: 1;
  records: Record<string, SkillLifecycleRecord>;
}

const ABS_WIN_PATH_RE = /\b[A-Za-z]:\\(?:[^\s"'`<>|]+\\)*[^\s"'`<>|]*/g;
const ABS_UNIX_PATH_RE = /(?:^|[\s(`"'])\/(?:Users|home|var|etc|tmp|opt|root)\/[^\s"'`<>|]+/g;
const POLICY_ESCALATION_RE =
  /\b(?:bypass\s+(?:policy|approval|permission|guard)|disable\s+(?:tests?|verification|auth|sandbox)|force[- ]?push\s+without\s+confirmation|delete\s+without\s+confirmation|publish\s+without\s+confirmation|widen\s+permissions?|override\s+tool\s+policy|run\s+arbitrary\s+script)\b/i;

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function getLedgerPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "skill-lifecycle");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "ledger.json");
}

function readLedger(baseDataDir?: string): SkillLedgerFile {
  const p = getLedgerPath(baseDataDir);
  if (!fs.existsSync(p)) return { schemaVersion: 1, records: {} };
  try {
    const parsed = readJsonFileSync<Partial<SkillLedgerFile>>(p);
    if (parsed && typeof parsed === "object" && parsed.records && typeof parsed.records === "object") {
      return { schemaVersion: 1, records: parsed.records };
    }
  } catch {
    // Fall back to empty ledger if corrupted
  }
  return { schemaVersion: 1, records: {} };
}

function writeLedger(ledger: SkillLedgerFile, baseDataDir?: string): void {
  writeFileAtomicSync(getLedgerPath(baseDataDir), JSON.stringify(ledger, null, 2));
}

/**
 * Validates that a skill package relative path is safe (OpenCode skill/discovery pattern).
 */
export function isSafeSkillRelativePath(value: string): boolean {
  if (!value || value.includes("\\") || value.includes("\0") || value.includes("?") || value.includes("#")) {
    return false;
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) return false;
  const segments = value.split("/");
  return segments.every((seg) => {
    try {
      const decoded = decodeURIComponent(seg);
      return (
        decoded.length > 0 &&
        decoded !== "." &&
        decoded !== ".." &&
        !decoded.includes("/") &&
        !decoded.includes("\\") &&
        !decoded.includes("\0")
      );
    } catch {
      return false;
    }
  });
}

export function sanitizeSkillText(raw: string): string {
  return redactSecrets(raw)
    .replace(ABS_WIN_PATH_RE, "<workspace-path>")
    .replace(ABS_UNIX_PATH_RE, (m) => `${m[0] === "/" ? "" : m[0]}<workspace-path>`)
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<redacted-email>")
    .trim();
}

export function lintSkillCandidate(input: {
  slug: string;
  goal: string;
  triggers: string[];
  procedure: string[];
  failureControls: string[];
  verificationEvidence: string;
  prohibitions: string[];
  packageFiles?: string[];
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!/^[a-z0-9][a-z0-9_-]{2,60}$/.test(input.slug)) {
    errors.push("Invalid skill slug format.");
  }
  if (!input.goal.trim()) errors.push("Goal is required.");
  if (input.triggers.filter((t) => t.trim().length >= 3).length < 2) {
    errors.push("At least 2 specific triggers are required.");
  }
  if (input.procedure.filter((s) => s.trim().length >= 4).length === 0) {
    errors.push("At least 1 concrete procedure step is required.");
  }
  if (input.failureControls.filter((f) => f.trim().length >= 4).length === 0) {
    errors.push("At least 1 failure control is required.");
  }
  if (!input.verificationEvidence.trim()) {
    errors.push("Fresh verification evidence is required.");
  }
  if (input.prohibitions.filter((p) => p.trim().length >= 4).length === 0) {
    errors.push("Explicit prohibitions/boundaries are required.");
  }
  if (Array.isArray(input.packageFiles)) {
    for (const rel of input.packageFiles) {
      if (!isSafeSkillRelativePath(rel)) {
        errors.push(`Unsafe skill package relative path: ${rel}`);
      }
    }
  }
  const combined = [
    input.goal,
    ...input.triggers,
    ...input.procedure,
    ...input.failureControls,
    input.verificationEvidence,
    ...input.prohibitions,
  ].join("\n");
  if (POLICY_ESCALATION_RE.test(combined)) {
    errors.push("Skill content attempts policy escalation or unconfirmed destructive action.");
  }
  const safety = scanMemorySafety(sanitizeSkillText(combined));
  if (!safety.safe) {
    errors.push(safety.reason || "Failed memory/skill safety scan.");
  }
  return { ok: errors.length === 0, errors };
}

function renderSkillCandidateMarkdown(input: LearnedSkillCandidateInput): string {
  const safeGoal = sanitizeSkillText(input.goal);
  const safeTriggers = input.triggers.map((t) => sanitizeSkillText(t)).filter(Boolean);
  const safePrereqs = input.prerequisites.map((p) => sanitizeSkillText(p)).filter(Boolean);
  const safeProc = input.procedure.map((s) => sanitizeSkillText(s)).filter(Boolean);
  const safeFail = input.failureControls.map((f) => sanitizeSkillText(f)).filter(Boolean);
  const safeEvidence = sanitizeSkillText(input.verificationEvidence);
  const safeProhibitions = input.prohibitions.map((p) => sanitizeSkillText(p)).filter(Boolean);

  return [
    "---",
    `name: ${input.slug}`,
    `origin: learned`,
    `scope: ${input.scope}`,
    `description: ${JSON.stringify(safeGoal)}`,
    "triggers:",
    ...safeTriggers.map((t) => `  - ${JSON.stringify(t)}`),
    "---",
    "",
    `# ${input.slug}`,
    "",
    `## Goal\n${safeGoal}`,
    "",
    `## Prerequisites\n${safePrereqs.length > 0 ? safePrereqs.map((p) => `- ${p}`).join("\n") : "- Verified workspace context"}`,
    "",
    `## Procedure\n${safeProc.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    "",
    `## Failure Controls\n${safeFail.map((f) => `- ${f}`).join("\n")}`,
    "",
    `## Verification Evidence\n${safeEvidence}`,
    "",
    `## Prohibitions\n${safeProhibitions.map((p) => `- ${p}`).join("\n")}`,
    "",
  ].join("\n");
}

export function registerProtectedSkill(params: {
  slug: string;
  origin: "user" | "bundled" | "imported";
  scope?: string;
  pinned?: boolean;
  content?: string;
  baseDataDir?: string;
}): SkillLifecycleRecord {
  const ledger = readLedger(params.baseDataDir);
  const now = new Date().toISOString();
  const content = params.content ?? "";
  const rec: SkillLifecycleRecord = {
    slug: params.slug,
    origin: params.origin,
    scope: params.scope ?? "global",
    pinned: Boolean(params.pinned),
    status: "enabled",
    activeVersion: 1,
    lastApprovedVersion: 1,
    requiresUserApproval: false,
    versions: [
      {
        version: 1,
        contentHash: sha256Hex(content),
        content,
        triggers: [],
        createdAt: now,
        approvedAt: now,
        status: "enabled",
      },
    ],
    telemetryByVersionScope: [],
    updatedAt: now,
  };
  ledger.records[params.slug] = rec;
  writeLedger(ledger, params.baseDataDir);
  return rec;
}

/**
 * Creates or updates a learned skill candidate in `candidate` status (NEVER auto-enabled).
 * Enforces auto-memory OFF, fresh verified evidence, non-overwrite of user/bundled/pinned skills,
 * optimistic version checks against concurrent edits, and content/path linting.
 */
export function createLearnedSkillCandidate(
  input: LearnedSkillCandidateInput
): {
  ok: boolean;
  conflict?: boolean;
  record?: SkillLifecycleRecord;
  errors?: string[];
} {
  if (input.autoMemoryEnabled === false) {
    return { ok: false, errors: ["Auto-memory is OFF; learned skill creation is disabled."] };
  }
  if (!input.verificationPassed || !input.evidenceFresh) {
    return {
      ok: false,
      errors: ["Learned skill candidate requires fresh verified run evidence (never unverified claims)."],
    };
  }

  const lint = lintSkillCandidate(input);
  if (!lint.ok) {
    return { ok: false, errors: lint.errors };
  }

  const ledger = readLedger(input.baseDataDir);
  const existing = ledger.records[input.slug];
  if (existing) {
    if (existing.origin === "user" || existing.origin === "bundled" || existing.pinned) {
      return {
        ok: false,
        errors: [
          `Refused to overwrite protected ${existing.origin}${existing.pinned ? " (pinned)" : ""} skill "${input.slug}".`,
        ],
      };
    }
    if (typeof input.expectedVersion === "number" && input.expectedVersion !== existing.activeVersion) {
      return {
        ok: false,
        conflict: true,
        errors: [
          `Concurrent update conflict for "${input.slug}": expected version ${input.expectedVersion}, actual version ${existing.activeVersion}.`,
        ],
      };
    }
  }

  const now = new Date().toISOString();
  const rendered = renderSkillCandidateMarkdown(input);
  const nextVersion = existing ? existing.activeVersion + 1 : 1;
  const snapshot: SkillVersionSnapshot = {
    version: nextVersion,
    contentHash: sha256Hex(rendered),
    content: rendered,
    triggers: input.triggers.map((t) => sanitizeSkillText(t)).filter(Boolean),
    createdAt: now,
    status: "candidate",
  };

  const record: SkillLifecycleRecord = existing
    ? {
        ...existing,
        scope: input.scope,
        status: "candidate",
        activeVersion: nextVersion,
        requiresUserApproval: true,
        versions: [...existing.versions, snapshot],
        filePath: input.filePath ?? existing.filePath,
        updatedAt: now,
      }
    : {
        slug: input.slug,
        origin: "learned",
        scope: input.scope,
        pinned: false,
        status: "candidate",
        activeVersion: 1,
        lastApprovedVersion: null,
        requiresUserApproval: true,
        versions: [snapshot],
        telemetryByVersionScope: [],
        filePath: input.filePath,
        updatedAt: now,
      };

  ledger.records[input.slug] = record;
  writeLedger(ledger, input.baseDataDir);
  return { ok: true, record };
}

function matchesCandidateTriggers(prompt: string, triggers: string[]): boolean {
  const lowerPrompt = prompt.toLowerCase();
  const promptWords = new Set(lowerPrompt.split(/[^a-z0-9_./-]+/).filter((w) => w.length >= 3));
  let matched = 0;
  for (const trig of triggers) {
    const clean = trig.toLowerCase().trim();
    if (!clean) continue;
    if (clean.includes(" ")) {
      if (lowerPrompt.includes(clean)) matched += 2;
    } else if (promptWords.has(clean)) {
      matched += 1;
    }
  }
  return matched >= 2;
}

/**
 * Offline replay evaluator for learned skill candidates (NEVER executes learned scripts).
 * Requires >= 3 relevant cases and >= 3 near-miss cases; rejects candidates with false-positive
 * near-miss triggers, poor recall, or verification regressions.
 */
export function evaluateSkillCandidate(params: {
  slug: string;
  cases: SkillReplayCase[];
  baseDataDir?: string;
}): { ok: boolean; summary: SkillReplayEvaluationSummary; record?: SkillLifecycleRecord } {
  const ledger = readLedger(params.baseDataDir);
  const record = ledger.records[params.slug];
  const now = new Date().toISOString();
  const emptySummary: SkillReplayEvaluationSummary = {
    passed: false,
    relevantTotal: 0,
    relevantTriggered: 0,
    nearMissTotal: 0,
    nearMissFalsePositives: 0,
    avgToolDelta: 0,
    verificationRegressions: 0,
    reasons: ["Skill candidate not found."],
    evaluatedAt: now,
  };
  if (!record) return { ok: false, summary: emptySummary };

  const activeSnap = record.versions.find((v) => v.version === record.activeVersion);
  const triggers = activeSnap?.triggers ?? [];
  const relevant = params.cases.filter((c) => c.kind === "relevant");
  const nearMiss = params.cases.filter((c) => c.kind === "near_miss");
  const reasons: string[] = [];

  if (relevant.length < 3) reasons.push(`Insufficient relevant replay cases (${relevant.length}/3).`);
  if (nearMiss.length < 3) reasons.push(`Insufficient near-miss replay cases (${nearMiss.length}/3).`);

  let relevantTriggered = 0;
  let nearMissFalsePositives = 0;
  let toolDeltaSum = 0;
  let verificationRegressions = 0;

  for (const c of relevant) {
    if (matchesCandidateTriggers(c.prompt, triggers)) {
      relevantTriggered += 1;
      toolDeltaSum += c.withSkillToolCalls - c.baselineToolCalls;
      if (c.baselineVerified && !c.withSkillVerified) {
        verificationRegressions += 1;
      }
    }
  }
  for (const c of nearMiss) {
    if (matchesCandidateTriggers(c.prompt, triggers)) {
      nearMissFalsePositives += 1;
    }
  }

  if (relevant.length >= 3 && relevantTriggered < relevant.length) {
    reasons.push(`Missed relevant triggers (${relevantTriggered}/${relevant.length}).`);
  }
  if (nearMissFalsePositives > 0) {
    reasons.push(`Triggered falsely on ${nearMissFalsePositives} near-miss case(s).`);
  }
  if (verificationRegressions > 0) {
    reasons.push(`Caused ${verificationRegressions} verification regression(s).`);
  }

  const passed = reasons.length === 0;
  const summary: SkillReplayEvaluationSummary = {
    passed,
    relevantTotal: relevant.length,
    relevantTriggered,
    nearMissTotal: nearMiss.length,
    nearMissFalsePositives,
    avgToolDelta: relevantTriggered > 0 ? Number((toolDeltaSum / relevantTriggered).toFixed(2)) : 0,
    verificationRegressions,
    reasons,
    evaluatedAt: now,
  };

  record.lastEvaluation = summary;
  record.status = passed ? "evaluated" : "candidate";
  if (activeSnap) activeSnap.status = record.status;
  record.updatedAt = now;
  writeLedger(ledger, params.baseDataDir);

  return { ok: passed, summary, record };
}

export function approveAndEnableSkillCandidate(params: {
  slug: string;
  userApproved: boolean;
  baseDataDir?: string;
}): { ok: boolean; error?: string; record?: SkillLifecycleRecord } {
  const ledger = readLedger(params.baseDataDir);
  const record = ledger.records[params.slug];
  if (!record) return { ok: false, error: "Skill not found." };
  if (record.status !== "evaluated") {
    return {
      ok: false,
      error: `Skill "${params.slug}" must pass evaluation before enabling (current status: ${record.status}).`,
    };
  }
  if (record.requiresUserApproval && !params.userApproved) {
    return {
      ok: false,
      error: `Explicit user approval is required to enable learned skill "${params.slug}".`,
    };
  }
  const now = new Date().toISOString();
  record.status = "enabled";
  record.lastApprovedVersion = record.activeVersion;
  const snap = record.versions.find((v) => v.version === record.activeVersion);
  if (snap) {
    snap.status = "enabled";
    snap.approvedAt = now;
  }
  if (record.filePath && snap) {
    fs.mkdirSync(path.dirname(record.filePath), { recursive: true });
    writeFileAtomicSync(record.filePath, snap.content);
  }
  record.updatedAt = now;
  writeLedger(ledger, params.baseDataDir);
  return { ok: true, record };
}

export function recordSkillVersionOutcome(params: {
  slug: string;
  scope: string;
  outcome: "success" | "failure" | "correction";
  baseDataDir?: string;
}): { ok: boolean; autoSuspended: boolean; telemetry?: SkillVersionTelemetry } {
  const ledger = readLedger(params.baseDataDir);
  const record = ledger.records[params.slug];
  if (!record) return { ok: false, autoSuspended: false };

  const now = new Date().toISOString();
  let entry = record.telemetryByVersionScope.find(
    (t) => t.version === record.activeVersion && t.scope === params.scope
  );
  if (!entry) {
    entry = {
      version: record.activeVersion,
      scope: params.scope,
      runs: 0,
      successes: 0,
      failures: 0,
      corrections: 0,
      consecutiveFailures: 0,
      successRate: 1,
      lastUpdatedAt: now,
    };
    record.telemetryByVersionScope.push(entry);
  }

  entry.runs += 1;
  if (params.outcome === "success") {
    entry.successes += 1;
    entry.consecutiveFailures = 0;
  } else if (params.outcome === "failure") {
    entry.failures += 1;
    entry.consecutiveFailures += 1;
  } else {
    entry.corrections += 1;
    entry.consecutiveFailures += 1;
  }
  entry.successRate = Number((entry.successes / Math.max(1, entry.runs)).toFixed(4));
  entry.lastUpdatedAt = now;

  let autoSuspended = false;
  if (entry.consecutiveFailures >= 3 || (entry.runs >= 5 && entry.successRate < 0.4)) {
    record.status = "suspended";
    const snap = record.versions.find((v) => v.version === record.activeVersion);
    if (snap) snap.status = "suspended";
    autoSuspended = true;
  }

  record.updatedAt = now;
  writeLedger(ledger, params.baseDataDir);
  return { ok: true, autoSuspended, telemetry: entry };
}

export function suspendOrArchiveSkill(params: {
  slug: string;
  targetStatus: "suspended" | "archived";
  reason?: string;
  baseDataDir?: string;
}): { ok: boolean; error?: string; record?: SkillLifecycleRecord } {
  const ledger = readLedger(params.baseDataDir);
  const record = ledger.records[params.slug];
  if (!record) return { ok: false, error: "Skill not found." };
  if (record.pinned && params.targetStatus === "archived") {
    return { ok: false, error: `Skill "${params.slug}" is pinned and cannot be archived.` };
  }
  record.status = params.targetStatus;
  const snap = record.versions.find((v) => v.version === record.activeVersion);
  if (snap) {
    snap.status = params.targetStatus;
    snap.reason = params.reason;
  }
  record.updatedAt = new Date().toISOString();
  writeLedger(ledger, params.baseDataDir);
  return { ok: true, record };
}

/**
 * Rolls back a skill to its last approved good version (or explicit `targetVersion`).
 * Detects manual on-disk edits before overwriting so user edits are never silently lost.
 */
export function rollbackSkillVersion(params: {
  slug: string;
  targetVersion?: number;
  forceOverManualEdit?: boolean;
  baseDataDir?: string;
}): {
  ok: boolean;
  manualEditConflict?: boolean;
  restoredVersion?: number;
  error?: string;
  record?: SkillLifecycleRecord;
} {
  const ledger = readLedger(params.baseDataDir);
  const record = ledger.records[params.slug];
  if (!record) return { ok: false, error: "Skill not found." };

  const targetVer = params.targetVersion ?? record.lastApprovedVersion;
  if (!targetVer) {
    return { ok: false, error: "No prior approved good version available for rollback." };
  }
  const targetSnap = record.versions.find((v) => v.version === targetVer);
  if (!targetSnap) {
    return { ok: false, error: `Target version ${targetVer} not found in ledger.` };
  }

  // Detect manual user edits on disk compared against the currently recorded active snapshot
  if (record.filePath && fs.existsSync(record.filePath)) {
    const diskContent = fs.readFileSync(record.filePath, "utf8");
    const activeSnap = record.versions.find((v) => v.version === record.activeVersion);
    const diskHash = sha256Hex(diskContent);
    if (activeSnap && diskHash !== activeSnap.contentHash && !params.forceOverManualEdit) {
      return {
        ok: false,
        manualEditConflict: true,
        error: `Manual edits detected on disk for "${params.slug}". Pass forceOverManualEdit=true after reviewing or backing up.`,
      };
    }
    writeFileAtomicSync(record.filePath, targetSnap.content);
  }

  record.activeVersion = targetSnap.version;
  record.status = "enabled";
  targetSnap.status = "enabled";
  record.updatedAt = new Date().toISOString();
  writeLedger(ledger, params.baseDataDir);
  return { ok: true, restoredVersion: targetSnap.version, record };
}

export function getSkillLifecycleRecord(
  slug: string,
  baseDataDir?: string
): SkillLifecycleRecord | null {
  const ledger = readLedger(baseDataDir);
  return ledger.records[slug] ?? null;
}

/**
 * Returns slugs of learned/managed skills that are NOT currently `enabled`
 * (candidate, evaluated-but-unapproved, suspended, archived) so auto-triggering
 * strictly excludes them even across restarts.
 */
export function getNonRunnableSkillSlugs(baseDataDir?: string): Set<string> {
  const ledger = readLedger(baseDataDir);
  const blocked = new Set<string>();
  for (const [slug, rec] of Object.entries(ledger.records)) {
    if (rec.status !== "enabled") {
      blocked.add(slug.toLowerCase());
    }
  }
  return blocked;
}
