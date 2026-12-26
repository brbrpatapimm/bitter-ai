import {
  type RegressionDelta,
  type StuckDetectionSignal,
  type TestFailureDigest,
  computeRegressionDelta,
} from "@/lib/swe-diagnostics/digest";

export class SemanticStuckDetector {
  private readonly actionFingerprints: string[] = [];
  private readonly readCountsByFile = new Map<string, number>();
  private readonly readLoopAlertLevel = new Map<string, number>();
  private lastTestDigest: TestFailureDigest | null = null;
  private consecutiveNoProgressTests = 0;
  private consecutiveRegressionRuns = 0;
  private pivotsIssued = 0;

  private hashFullTarget(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  recordAction(toolName: string, target: string): void {
    const cleanTarget = (target || "").replace(/\s+/g, " ").trim();
    const fpTarget =
      cleanTarget.length > 96
        ? `${cleanTarget.slice(0, 44)}…#${this.hashFullTarget(cleanTarget)}`
        : cleanTarget;
    this.actionFingerprints.push(`${toolName}:${fpTarget}`);
    if (this.actionFingerprints.length > 24) this.actionFingerprints.shift();

    if (toolName === "read_file" && cleanTarget) {
      const normFile = cleanTarget.toLowerCase();
      this.readCountsByFile.set(normFile, (this.readCountsByFile.get(normFile) ?? 0) + 1);
    } else if (toolName === "edit_file" || toolName === "write_file") {
      if (cleanTarget) {
        const normFile = cleanTarget.toLowerCase();
        this.readCountsByFile.delete(normFile);
        this.readLoopAlertLevel.delete(normFile);
      } else {
        this.readCountsByFile.clear();
        this.readLoopAlertLevel.clear();
      }
    }
  }

  recordTestDigest(digest: TestFailureDigest): { delta: RegressionDelta; stuck: StuckDetectionSignal } {
    const delta = computeRegressionDelta(this.lastTestDigest, digest);
    this.lastTestDigest = digest;

    const totalFail = digest.failedCount + digest.errorCount;
    if (totalFail === 0) {
      this.consecutiveNoProgressTests = 0;
      this.consecutiveRegressionRuns = 0;
      return { delta, stuck: { stuck: false } };
    }

    if (delta.trend === "stalled") {
      this.consecutiveNoProgressTests += 1;
      this.consecutiveRegressionRuns = 0;
    } else if (delta.trend === "regressed") {
      this.consecutiveRegressionRuns += 1;
      this.consecutiveNoProgressTests += 1;
    } else {
      this.consecutiveNoProgressTests = 0;
      this.consecutiveRegressionRuns = 0;
    }

    if (this.consecutiveRegressionRuns >= 2) {
      this.pivotsIssued += 1;
      return {
        delta,
        stuck: {
          stuck: true, kind: "regression_spiral",
          severity: this.pivotsIssued >= 2 ? "escalate_tournament" : "pivot",
          reason: `2 consecutive edits increased test failures (${delta.previousFailures} -> ${delta.currentFailures})`,
          directive:
            "STUCK-DETECTOR (REGRESSION SPIRAL): Your last two edits broke additional previously-passing tests. STOP patching symptoms — re-examine the core invariant, revert any speculative hunk, or call `solve_with_tournament` to race 2 diverse model families in isolated Git worktrees!",
        },
      };
    }

    if (this.consecutiveNoProgressTests >= 2) {
      this.pivotsIssued += 1;
      return {
        delta,
        stuck: {
          stuck: true, kind: "no_progress_test_stall", severity: "escalate_tournament",
          reason: `${this.consecutiveNoProgressTests} consecutive test runs stalled at ${totalFail} failure(s): ${digest.failingTests.slice(0, 3).join(", ")}`,
          directive: `STUCK-DETECTOR (NO-PROGRESS STALL): Tests stalled at ${totalFail} failure(s) across ${this.consecutiveNoProgressTests} runs (${digest.failingTests.slice(0, 3).join(", ")}). Switch to a fundamentally different hypothesis OR immediately call \`solve_with_tournament\` to race Gemini + Claude in parallel Git worktrees with automatic Cross-Family Synthesis!`,
        },
      };
    }

    return { delta, stuck: { stuck: false } };
  }

  resetActionOscillation(): void {
    this.actionFingerprints.length = 0;
  }

  checkOscillationOrReadLoop(): StuckDetectionSignal {
    const n = this.actionFingerprints.length;
    if (n >= 4) {
      const [a1, b1, a2, b2] = this.actionFingerprints.slice(n - 4);
      if (a1 === a2 && b1 === b2 && a1 !== b1) {
        const isEditVerifyPair =
          (/^(?:edit_file|write_file):/.test(a1) && /^(?:run_command|run_verification):/.test(b1)) ||
          (/^(?:run_command|run_verification):/.test(a1) && /^(?:edit_file|write_file):/.test(b1));
        const hasTripleCycle =
          n >= 6 &&
          this.actionFingerprints[n - 6] === a1 &&
          this.actionFingerprints[n - 5] === b1;
        // Normal 2-iteration TDD (edit -> test -> edit -> test) is healthy forward progress;
        // only flag edit/verify oscillation after 3 consecutive identical alternating cycles (A-B-A-B-A-B).
        if (!isEditVerifyPair || hasTripleCycle) {
          this.pivotsIssued += 1;
          return {
            stuck: true, kind: "oscillation_ab_loop", severity: "pivot",
            reason: `Alternating A->B->A->B loop detected (${a1} <-> ${b1})`,
            directive: `STUCK-DETECTOR (OSCILLATION): You are alternating between "${a1}" and "${b1}" without forward progress. Break this cycle immediately: step back, state a fresh root-cause hypothesis, edit the true root file, and verify.`,
          };
        }
      }
    }

    for (const [file, count] of this.readCountsByFile.entries()) {
      const alerted = this.readLoopAlertLevel.get(file) ?? 0;
      if (count >= 5 && alerted < 1) {
        this.readLoopAlertLevel.set(file, 1);
        return {
          stuck: true, kind: "blind_re_read_loop", severity: "pivot",
          reason: `Read "${file}" ${count} times without editing`,
          directive: `STUCK-DETECTOR (RE-READ LOOP): You have read "${file}" ${count} times without applying an edit. Stop paging through this file — use \`search_code\` for a specific symbol or immediately apply a surgical \`edit_file\` + run tests now.`,
        };
      }
      if (count >= 8 && alerted < 2) {
        this.readLoopAlertLevel.set(file, 2);
        return {
          stuck: true, kind: "blind_re_read_loop", severity: "pivot",
          reason: `Read "${file}" ${count} times without editing (escalated)`,
          directive: `STUCK-DETECTOR (HARD RE-READ STOP): You have already read "${file}" ${count} times. Do NOT call \`read_file\` on "${file}" again — immediately synthesize your fix, apply an edit, or report your verified findings.`,
        };
      }
    }

    return { stuck: false };
  }

  getLastTestDigest(): TestFailureDigest | null {
    return this.lastTestDigest;
  }
}

export type VerifyErrorKind = "code" | "environment";

export interface VerifyRetryDecision {
  attempt: number;
  maxAttempts: number;
  effectiveMaxAttempts: number;
  errorKind: VerifyErrorKind;
  hypothesisAttempts: number;
  maxHypothesisAttempts: number;
  signature: string;
  status: "retry" | "pivot_hypothesis" | "hard_stop";
  directive: string;
}

const ENV_VERIFY_ERROR_RE =
  /\b(?:EACCES|EPERM|ENOSPC|ENOTFOUND)\b|access (?:to the path [^\r\n]{1,200}? )?is denied|permission denied|running scripts is disabled on this system|PSSecurityException|is not recognized as the name of a cmdlet|not recognized as an internal or external command|command not found|Python was not found;\s*run without arguments|no space left on device/i;

export function classifyVerifyErrorKind(rawError: string): VerifyErrorKind {
  return ENV_VERIFY_ERROR_RE.test(rawError || "") ? "environment" : "code";
}

function stringifyErrorField(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) {
      return typeof rec.code === "string" && rec.code.trim()
        ? `${rec.code}: ${rec.message.trim()}`
        : rec.message.trim();
    }
    try {
      const s = JSON.stringify(raw);
      return s && s !== "{}" ? s : "";
    } catch {
      return "";
    }
  }
  return "";
}

export function extractVerifyErrorWindow(obj: {
  error?: unknown;
  output?: unknown;
  exitCode?: unknown;
}): string {
  const errText = stringifyErrorField(obj.error);
  const outText = typeof obj.output === "string" ? obj.output.trim() : "";
  const combined =
    errText && outText
      ? `${errText}\n${outText}`
      : errText || outText || `exitCode=${typeof obj.exitCode === "number" ? obj.exitCode : 1}`;
  if (combined.length <= 2000) return combined;
  return `${combined.slice(0, 1000)}\n...\n${combined.slice(-1000)}`;
}

const VERIFY_CMD_RE =
  /\b(?:node\s+--test|npm\s+(?:test|run\s+(?:build|lint|typecheck|check|test|eval))|pnpm\s+(?:test|build|lint)|yarn\s+(?:test|build|lint)|tsc\b|eslint\b|vitest\b|jest\b|pytest\b|cargo\s+(?:test|check|build|clippy)|gradle(?:w)?\b|mvn\b|go\s+(?:test|build)|dotnet\s+(?:test|build)|python\s+-m\s+(?:pytest|unittest|py_compile)|node\s+--check)\b/i;

export function isVerificationCommand(toolName: string, commandOrTarget = ""): boolean {
  if (toolName === "run_verification" || toolName === "preview_web") return true;
  if (toolName === "run_command") return VERIFY_CMD_RE.test(commandOrTarget);
  return false;
}

export function normalizeVerifyErrorSignature(rawError: string, targetHint = ""): string {
  const cleaned = (rawError || "")
    .replace(/\r?\n/g, " ")
    .replace(/\b(?:line\s+\d+|:\d+(?::\d+)?|\(\d+,\d+\)|0x[0-9a-f]+|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[^\s]*|\d+ms|\d+\.\d+s)\b/gi, "#")
    .replace(/\s+/g, " ")
    .trim();
  const fileMatch = /([A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|java|kt|py|rs|go|cs|cpp|c|h|gradle|json|toml))\b/i.exec(
    `${cleaned} ${targetHint}`
  );
  const filePart = fileMatch ? fileMatch[1].toLowerCase() : "";
  return `${filePart ? `${filePart}:` : ""}${cleaned.slice(0, 120).toLowerCase() || "verify_failed"}`;
}

export class VerifyRetryBudgetTracker {
  private totalAttempts = 0;
  private consecutiveEnvAttempts = 0;
  private readonly countsBySignature = new Map<string, number>();
  private readonly maxHypothesisAttempts: number;
  private readonly maxAttempts: number;
  private readonly maxEnvAttempts: number;

  constructor(maxHypothesisAttempts = 2, maxAttempts = 6, maxEnvAttempts = 2) {
    this.maxHypothesisAttempts = maxHypothesisAttempts;
    this.maxAttempts = maxAttempts;
    this.maxEnvAttempts = Math.min(maxAttempts, Math.max(1, maxEnvAttempts));
  }

  recordPass(): void {
    this.totalAttempts = 0;
    this.consecutiveEnvAttempts = 0;
    this.countsBySignature.clear();
  }

  recordFailure(rawError: string, targetHint = ""): VerifyRetryDecision {
    this.totalAttempts += 1;
    const errorKind = classifyVerifyErrorKind(rawError);
    this.consecutiveEnvAttempts = errorKind === "environment" ? this.consecutiveEnvAttempts + 1 : 0;
    const effectiveMaxAttempts = errorKind === "environment" ? this.maxEnvAttempts : this.maxAttempts;
    const signature = normalizeVerifyErrorSignature(rawError, targetHint);
    const sigCount = (this.countsBySignature.get(signature) ?? 0) + 1;
    this.countsBySignature.set(signature, sigCount);

    const base = {
      attempt: this.totalAttempts,
      maxAttempts: this.maxAttempts,
      effectiveMaxAttempts,
      errorKind,
      hypothesisAttempts: sigCount,
      maxHypothesisAttempts: this.maxHypothesisAttempts,
      signature,
    };

    if (errorKind === "environment" && (this.consecutiveEnvAttempts >= this.maxEnvAttempts || sigCount >= this.maxEnvAttempts)) {
      const clampedEnv = Math.min(Math.max(this.consecutiveEnvAttempts, sigCount), this.maxEnvAttempts);
      return {
        ...base, effectiveMaxAttempts: this.maxEnvAttempts, status: "hard_stop",
        directive: `<verify_retry_budget attempt="${clampedEnv}/${this.maxEnvAttempts}" error_kind="environment" status="cap_reached">\nEnvironment/access blocker repeated (${clampedEnv}/${this.maxEnvAttempts}). STOP retrying immediately — resolve the environment prerequisite or report: (1) exact blocker, (2) what was attempted, and (3) what was verified vs unverified.\n</verify_retry_budget>`,
      };
    }

    if (this.totalAttempts >= this.maxAttempts) {
      const clampedTotal = Math.min(this.totalAttempts, this.maxAttempts);
      return {
        ...base, effectiveMaxAttempts: this.maxAttempts, status: "hard_stop",
        directive: `<verify_retry_budget attempt="${clampedTotal}/${this.maxAttempts}" error_kind="${errorKind}" status="cap_reached">\nGlobal verify retry cap reached (${clampedTotal}/${this.maxAttempts}). STOP retrying immediately and report: (1) exact blocker/error, (2) every approach attempted, and (3) what was verified vs unverified.\n</verify_retry_budget>`,
      };
    }

    if (sigCount >= this.maxHypothesisAttempts) {
      return {
        ...base, status: "pivot_hypothesis",
        directive: `<verify_retry_budget attempt="${this.totalAttempts}/${this.maxAttempts}" hypothesis_attempts="${sigCount}/${this.maxHypothesisAttempts}" error_kind="${errorKind}" status="pivot">\nSame error signature failed ${sigCount}/${this.maxHypothesisAttempts} times (attempt ${this.totalAttempts}/${this.maxAttempts}): "${signature}". STOP repeating this hypothesis — return to INVESTIGATE and adopt a genuinely different root-cause approach.\n</verify_retry_budget>`,
      };
    }

    const displayAttempt = Math.min(
      errorKind === "environment" ? this.consecutiveEnvAttempts : this.totalAttempts,
      effectiveMaxAttempts
    );
    const retryBody =
      errorKind === "environment"
        ? `Verify failed (environment/access error, attempt ${displayAttempt}/${effectiveMaxAttempts}). Resolve the environment prerequisite (permissions, PATH, ExecutionPolicy, or missing runtime) before re-running — do NOT blindly repeat the same failing command.`
        : `Verify failed (code error, attempt ${displayAttempt}/${effectiveMaxAttempts}). Code bug -> fix in IMPLEMENT; wrong assumption/regression -> pivot to INVESTIGATE. Check baseline lazily only if the error is outside your diff & unrelated symbol.`;
    return {
      ...base, status: "retry",
      directive: `<verify_retry_budget attempt="${displayAttempt}/${effectiveMaxAttempts}" error_kind="${errorKind}" status="retry">\n${retryBody}\n</verify_retry_budget>`,
    };
  }

  getAttemptCount(): number {
    return this.totalAttempts;
  }
}
