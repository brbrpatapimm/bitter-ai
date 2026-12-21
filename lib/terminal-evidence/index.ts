import "server-only";
import fs from "node:fs";
import path from "node:path";
import { distillShellOutput } from "@/lib/efficiency-engine";
import { redactSecrets } from "@/lib/secret-mask";
import {
  saveRedactedTerminalSpill,
  stripAnsiAndRedact,
} from "./spill";

export {
  DEFAULT_SPILL_MAX_BYTES,
  DEFAULT_SPILL_TTL_MS,
  getWorkspaceSpillDir,
  pruneTerminalSpills,
  readTerminalSpillRange,
  saveRedactedTerminalSpill,
  stripAnsiAndRedact,
  type ReadTerminalSpillResult,
  type SavedTerminalSpill,
} from "./spill";

export type TerminalFailureKind =
  | "passed"
  | "test_failure"
  | "timeout"
  | "aborted"
  | "missing_runner"
  | "environment_error"
  | "command_failure";

export interface TerminalEvidence {
  command: string;
  relativeCwd: string;
  durationMs: number;
  exitCode: number;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  failureKind: TerminalFailureKind;
  failureSignature: string | null;
  testName: string | null;
  firstRepoFrame: string | null;
  originalLines: number;
  originalChars: number;
  truncated: boolean;
  omittedChars: number;
  spillId?: string;
  summaryText: string;
}

export interface DebugEvidenceComparison {
  status: "fixed" | "non_reproducible" | "still_failing" | "regressed" | "environment_blocked";
  beforeKind: TerminalFailureKind;
  afterKind: TerminalFailureKind;
  beforeExitCode: number;
  afterExitCode: number;
  resolvedSignature: string | null;
  remainingSignature: string | null;
  newSignature: string | null;
  summary: string;
}

const FAILURE_SIG_RE =
  /\b(?:AssertionError(?:\s*\[[^\]]+\])?|TypeError|ReferenceError|SyntaxError|RangeError|Error|Exception|FAIL)\s*[:\-]\s*(.+)/;
const TEST_NAME_RES = [
  /^(?:not ok \d+\s+-\s+|[✖×✕]\s+)(.+)$/,
  /^(?:FAIL|FAILED)\s+([^\s]+(?:\s+[^\s]+){0,6})/,
  /^●\s+(.+)$/,
  /^\s*(?:test|it)\s+["'`]([^"'`]+)["'`]\s+failed/i,
];
const NOISE_FRAME_RE =
  /(?:node_modules|node:internal|internal\/modules|site-packages|\.venv|<anonymous>)/i;
const JS_FRAME_RE = /\(?([a-zA-Z]:[\\/][^\s():]+|(?:\/|\.?\.?\/)?[\w./\\-]+\.(?:[cm]?[jt]sx?|py|rs|go)):(\d+)(?::(\d+))?\)?/;
const MISSING_RUNNER_RE =
  /\b(?:is not recognized as the name of a cmdlet|command not found|not found: |ENOENT.*spawn|No module named ['"]?pytest)/i;
const ENV_ERROR_RE =
  /\b(?:EACCES|EPERM|EADDRINUSE|ENOSPC|ENOMEM|Cannot find module ['"]|ERR_MODULE_NOT_FOUND)\b/i;

function normalizeRepoFrame(rawFile: string, line: string, col: string | undefined, cwd: string): string {
  const candidates = [path.resolve(cwd).replace(/\\/g, "/")];
  for (const resolver of [fs.realpathSync.native, fs.realpathSync]) {
    try {
      const real = resolver(cwd).replace(/\\/g, "/");
      if (!candidates.includes(real)) candidates.push(real);
    } catch {
      // Ignore if cwd does not exist
    }
  }
  let fp = rawFile.replace(/\\/g, "/");
  for (const base of candidates) {
    if (fp.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
      fp = fp.slice(base.length + 1);
      break;
    }
  }
  return col ? `${fp}:${line}:${col}` : `${fp}:${line}`;
}

function classifyFailureKind(params: {
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  redactedText: string;
  failureSignature: string | null;
  testName: string | null;
}): TerminalFailureKind {
  if (params.aborted || params.exitCode === 130) return "aborted";
  if (params.timedOut || params.exitCode === 124) return "timeout";
  if (params.exitCode === 0) return "passed";
  if (MISSING_RUNNER_RE.test(params.redactedText)) return "missing_runner";
  if (ENV_ERROR_RE.test(params.redactedText) && !params.testName && !/AssertionError/i.test(params.failureSignature ?? "")) {
    return "environment_error";
  }
  if (params.testName || /AssertionError|FAIL|not ok \d+/i.test(params.failureSignature ?? "")) {
    return "test_failure";
  }
  return "command_failure";
}

export function extractTerminalEvidence(options: {
  command: string;
  cwd: string;
  workspaceRoot?: string;
  rawOutput: string;
  exitCode: number;
  durationMs: number;
  signal?: string | null;
  timedOut?: boolean;
  aborted?: boolean;
  knownSecrets?: Iterable<string>;
  baseDataDir?: string;
  maxPromptChars?: number;
  saveSpillIfTruncated?: boolean;
}): TerminalEvidence {
  const safeCommand = redactSecrets(options.command || "", options.knownSecrets);
  const redacted = stripAnsiAndRedact(options.rawOutput || "", options.knownSecrets);
  const lines = redacted ? redacted.split("\n") : [];
  const originalLines = lines.length;
  const originalChars = redacted.length;
  const timedOut = Boolean(options.timedOut || options.exitCode === 124);
  const aborted = Boolean(options.aborted || options.exitCode === 130);

  let failureSignature: string | null = null;
  let testName: string | null = null;
  let firstRepoFrame: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (!testName) {
      for (const re of TEST_NAME_RES) {
        const m = re.exec(trimmed);
        if (m?.[1]) {
          testName = m[1].trim().slice(0, 140);
          break;
        }
      }
    }
    if (!failureSignature) {
      const sigM = FAILURE_SIG_RE.exec(trimmed);
      if (sigM) {
        failureSignature = trimmed.slice(0, 200);
      }
    }
    if (!firstRepoFrame && !NOISE_FRAME_RE.test(trimmed)) {
      const fm = JS_FRAME_RE.exec(trimmed);
      if (fm) {
        firstRepoFrame = normalizeRepoFrame(fm[1], fm[2], fm[3], options.workspaceRoot ?? options.cwd);
      }
    }
    if (failureSignature && testName && firstRepoFrame) break;
  }

  const failureKind = classifyFailureKind({
    exitCode: options.exitCode,
    timedOut,
    aborted,
    redactedText: redacted,
    failureSignature,
    testName,
  });

  const maxChars = Math.max(800, options.maxPromptChars ?? 16_000);
  const summaryText = distillShellOutput(redacted, { exitCode: options.exitCode, maxChars });
  const truncated = summaryText.length < originalChars;
  const omittedChars = Math.max(0, originalChars - summaryText.length);

  let spillId: string | undefined;
  if (truncated && options.saveSpillIfTruncated !== false && options.cwd) {
    try {
      const saved = saveRedactedTerminalSpill({
        cwd: options.workspaceRoot ?? options.cwd,
        rawOutput: redacted,
        knownSecrets: options.knownSecrets,
        baseDataDir: options.baseDataDir,
      });
      spillId = saved.spillId;
    } catch {
      // Spill persistence is best-effort; never fail command result
    }
  }

  const root = path.resolve(options.workspaceRoot ?? options.cwd);
  const absCwd = path.resolve(options.cwd);
  const rel = path.relative(root, absCwd).replace(/\\/g, "/");
  const relativeCwd = !rel || rel === "" ? "." : rel.startsWith("..") ? path.basename(absCwd) : rel;

  return {
    command: safeCommand,
    relativeCwd,
    durationMs: Math.max(0, Math.round(options.durationMs)),
    exitCode: options.exitCode,
    signal: options.signal ?? (timedOut ? "SIGTERM" : aborted ? "SIGINT" : null),
    timedOut,
    aborted,
    failureKind,
    failureSignature,
    testName,
    firstRepoFrame,
    originalLines,
    originalChars,
    truncated,
    omittedChars,
    ...(spillId ? { spillId } : {}),
    summaryText,
  };
}

export function compareDebugEvidence(
  before: TerminalEvidence,
  after: TerminalEvidence
): DebugEvidenceComparison {
  if (before.failureKind === "missing_runner" || before.failureKind === "environment_error") {
    return {
      status: "environment_blocked",
      beforeKind: before.failureKind,
      afterKind: after.failureKind,
      beforeExitCode: before.exitCode,
      afterExitCode: after.exitCode,
      resolvedSignature: null,
      remainingSignature: before.failureSignature,
      newSignature: after.failureSignature,
      summary: `Initial run blocked by ${before.failureKind} (exit ${before.exitCode}).`,
    };
  }
  if (before.failureKind === "passed") {
    return {
      status: after.failureKind === "passed" ? "non_reproducible" : "regressed",
      beforeKind: before.failureKind,
      afterKind: after.failureKind,
      beforeExitCode: before.exitCode,
      afterExitCode: after.exitCode,
      resolvedSignature: null,
      remainingSignature: null,
      newSignature: after.failureKind === "passed" ? null : after.failureSignature,
      summary:
        after.failureKind === "passed"
          ? "Issue was not reproduced on baseline (before exit=0, after exit=0)."
          : `Baseline passed (exit 0) but after-run failed (${after.failureKind}, exit ${after.exitCode}).`,
    };
  }
  if (after.failureKind === "passed") {
    return {
      status: "fixed",
      beforeKind: before.failureKind,
      afterKind: after.failureKind,
      beforeExitCode: before.exitCode,
      afterExitCode: after.exitCode,
      resolvedSignature: before.failureSignature,
      remainingSignature: null,
      newSignature: null,
      summary: `Reproduced failure (${before.failureKind}, exit ${before.exitCode}) is resolved (after exit 0).`,
    };
  }
  const sameSig = Boolean(before.failureSignature && before.failureSignature === after.failureSignature);
  return {
    status: sameSig ? "still_failing" : "regressed",
    beforeKind: before.failureKind,
    afterKind: after.failureKind,
    beforeExitCode: before.exitCode,
    afterExitCode: after.exitCode,
    resolvedSignature: sameSig ? null : before.failureSignature,
    remainingSignature: sameSig ? after.failureSignature : null,
    newSignature: sameSig ? null : after.failureSignature,
    summary: sameSig
      ? `Failure still reproduces (${after.failureKind}, exit ${after.exitCode}): ${after.failureSignature ?? "no signature"}`
      : `Failure changed from ${before.failureKind} to ${after.failureKind} (exit ${after.exitCode}).`,
  };
}
