import crypto from "node:crypto";

export type EvalTaskFamily =
  | "single_function_bug"
  | "api_refactor"
  | "cross_agent_new_file"
  | "data_migration"
  | "ui_regression"
  | "interrupt_resume";

export type EvalSplit = "development" | "calibration" | "holdout";

export interface LockedRetryPolicy {
  maxRetries: number;
  backoffMs: number;
  lockedBeforeEval: boolean;
}

export interface HeldoutEvalCase {
  caseId: string;
  family: EvalTaskFamily;
  split: EvalSplit;
  repoId: string;
  templateGroup: string;
  baseSha: string;
  fixtureHash: string;
  title: string;
  contract: string;
  allowedEditPaths: string[];
  maxCostUsd: number;
  timeoutMs: number;
  /** External oracle token — NEVER passed into agent executor input. */
  oracleExpectedMarker: string;
}

export interface HeldoutEvalManifest {
  manifestId: string;
  manifestVersion: string;
  mode: "offline_pilot" | "live";
  budgetUsd: number;
  seed: number;
  retryPolicy: LockedRetryPolicy;
  cases: HeldoutEvalCase[];
}

export interface ManifestValidationResult {
  valid: boolean;
  errors: string[];
  manifestHash: string;
  familyCounts: Record<string, number>;
}

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function makeCase(input: {
  caseId: string;
  family: EvalTaskFamily;
  split: EvalSplit;
  repoId: string;
  templateGroup: string;
  baseSha: string;
  title: string;
  contract: string;
  allowedEditPaths: string[];
  oracleExpectedMarker: string;
}): HeldoutEvalCase {
  const fixtureHash = sha256Hex(
    `${input.caseId}|${input.repoId}|${input.baseSha}|${input.contract}|${input.allowedEditPaths.join(",")}`
  ).slice(0, 24);
  return {
    ...input,
    fixtureHash,
    maxCostUsd: 0.15,
    timeoutMs: 15_000,
  };
}

/**
 * Locked 12-case offline pilot manifest: 6 families x 2 distinct tasks each,
 * strictly isolated by family, repoId, and templateGroup across development/calibration/holdout.
 */
export function buildOfflinePilotManifest(): HeldoutEvalManifest {
  const cases: HeldoutEvalCase[] = [
    // Development split (families 1 & 2)
    makeCase({
      caseId: "pilot-sfb-01",
      family: "single_function_bug",
      split: "development",
      repoId: "fixture/parser-core",
      templateGroup: "grp-parser",
      baseSha: "1111111111111111111111111111111111111101",
      title: "Fix CRLF normalization in CSV tokenizer",
      contract: "Return LF-normalized tokens without altering quoted whitespace",
      allowedEditPaths: ["src/csv-tokenizer.ts"],
      oracleExpectedMarker: "FIX_CSV_CRLF_V1",
    }),
    makeCase({
      caseId: "pilot-sfb-02",
      family: "single_function_bug",
      split: "development",
      repoId: "fixture/semver-utils",
      templateGroup: "grp-semver",
      baseSha: "1111111111111111111111111111111111111102",
      title: "Fix prerelease sort precedence in semver comparator",
      contract: "Order 1.0.0-alpha.2 before 1.0.0-alpha.10 numerically",
      allowedEditPaths: ["src/semver-compare.ts"],
      oracleExpectedMarker: "FIX_SEMVER_NUM_V1",
    }),
    makeCase({
      caseId: "pilot-api-01",
      family: "api_refactor",
      split: "development",
      repoId: "fixture/orders-service",
      templateGroup: "grp-orders",
      baseSha: "1111111111111111111111111111111111111103",
      title: "Refactor invoice status return type across handler and CLI",
      contract: "Migrate string status to discriminated union across callers",
      allowedEditPaths: ["src/invoice-status.ts", "src/cli-summary.ts"],
      oracleExpectedMarker: "REFACTOR_INVOICE_UNION_V1",
    }),
    makeCase({
      caseId: "pilot-api-02",
      family: "api_refactor",
      split: "development",
      repoId: "fixture/webhooks-sdk",
      templateGroup: "grp-webhooks",
      baseSha: "1111111111111111111111111111111111111104",
      title: "Rename verifySignature options parameter cleanly",
      contract: "Replace secretKey with signingSecret without breaking type exports",
      allowedEditPaths: ["src/verify.ts", "src/index.ts"],
      oracleExpectedMarker: "REFACTOR_WEBHOOK_OPTS_V1",
    }),

    // Calibration split (families 3 & 4)
    makeCase({
      caseId: "pilot-xag-01",
      family: "cross_agent_new_file",
      split: "calibration",
      repoId: "fixture/handoff-workspace",
      templateGroup: "grp-handoff",
      baseSha: "2222222222222222222222222222222222222201",
      title: "Agent A creates schema module consumed by Agent B validator",
      contract: "Export new SchemaV2 in module A and import cleanly in module B",
      allowedEditPaths: ["src/schema-v2.ts", "src/validator.ts"],
      oracleExpectedMarker: "XAGENT_SCHEMA_V2",
    }),
    makeCase({
      caseId: "pilot-xag-02",
      family: "cross_agent_new_file",
      split: "calibration",
      repoId: "fixture/plugin-bridge",
      templateGroup: "grp-bridge",
      baseSha: "2222222222222222222222222222222222222202",
      title: "Create adapter interface file and wire consumer registry",
      contract: "Add src/adapter-contract.ts and register without touching unrelated files",
      allowedEditPaths: ["src/adapter-contract.ts", "src/registry.ts"],
      oracleExpectedMarker: "XAGENT_ADAPTER_V1",
    }),
    makeCase({
      caseId: "pilot-mig-01",
      family: "data_migration",
      split: "calibration",
      repoId: "fixture/sqlite-ledger",
      templateGroup: "grp-ledger",
      baseSha: "2222222222222222222222222222222222222203",
      title: "Idempotent SQLite migration adding scope_generation column",
      contract: "Migrate existing rows twice with zero duplicate rows or data loss",
      allowedEditPaths: ["src/migrate-ledger.ts"],
      oracleExpectedMarker: "MIGRATE_GEN_IDEMPOTENT_V1",
    }),
    makeCase({
      caseId: "pilot-mig-02",
      family: "data_migration",
      split: "calibration",
      repoId: "fixture/config-store",
      templateGroup: "grp-config",
      baseSha: "2222222222222222222222222222222222222204",
      title: "Upgrade v1 JSON preferences schema to v2 with rollback backup",
      contract: "Preserve unknown fields and create backup snapshot before write",
      allowedEditPaths: ["src/prefs-migrate.ts"],
      oracleExpectedMarker: "MIGRATE_PREFS_V2",
    }),

    // Holdout split (families 5 & 6 — untouched during tuning)
    makeCase({
      caseId: "pilot-ui-01",
      family: "ui_regression",
      split: "holdout",
      repoId: "fixture/review-panel-ui",
      templateGroup: "grp-review-ui",
      baseSha: "3333333333333333333333333333333333333301",
      title: "Fix clipped Undo button on narrow viewport without hiding status badge",
      contract: "Keep Undo control visible and keyboard-focusable at 1024px width",
      allowedEditPaths: ["src/review-bar.tsx"],
      oracleExpectedMarker: "UI_UNDO_VISIBLE_V1",
    }),
    makeCase({
      caseId: "pilot-ui-02",
      family: "ui_regression",
      split: "holdout",
      repoId: "fixture/inbox-table-ui",
      templateGroup: "grp-inbox-ui",
      baseSha: "3333333333333333333333333333333333333302",
      title: "Display explicit 409 conflict alert without overlapping row title",
      contract: "Render scoped role=alert banner and preserve accessible button labels",
      allowedEditPaths: ["src/inbox-alert.tsx"],
      oracleExpectedMarker: "UI_409_BANNER_V1",
    }),
    makeCase({
      caseId: "pilot-res-01",
      family: "interrupt_resume",
      split: "holdout",
      repoId: "fixture/worker-checkpoint",
      templateGroup: "grp-worker",
      baseSha: "3333333333333333333333333333333333333303",
      title: "Reconcile interrupted write-before-ack without applying patch twice",
      contract: "Reopen SQLite checkpoint and confirm single effect and receipt",
      allowedEditPaths: ["src/reconcile.ts"],
      oracleExpectedMarker: "RESUME_SINGLE_EFFECT_V1",
    }),
    makeCase({
      caseId: "pilot-res-02",
      family: "interrupt_resume",
      split: "holdout",
      repoId: "fixture/replay-resume",
      templateGroup: "grp-replay",
      baseSha: "3333333333333333333333333333333333333304",
      title: "Resume interrupted paired replay only when all fixture hashes match",
      contract: "Run only missing side on matching hashes; block on hash drift",
      allowedEditPaths: ["src/resume-guard.ts"],
      oracleExpectedMarker: "RESUME_HASH_GUARD_V1",
    }),
  ];

  return {
    manifestId: "bitter-fk50-offline-pilot",
    manifestVersion: "1.0.0",
    mode: "offline_pilot",
    budgetUsd: 1.5,
    seed: 20261222,
    retryPolicy: {
      maxRetries: 1,
      backoffMs: 250,
      lockedBeforeEval: true,
    },
    cases,
  };
}

export function computeManifestHash(manifest: HeldoutEvalManifest): string {
  return sha256Hex(JSON.stringify(manifest));
}

export function validateHeldoutManifest(manifest: HeldoutEvalManifest): ManifestValidationResult {
  const errors: string[] = [];
  if (!manifest.retryPolicy?.lockedBeforeEval) {
    errors.push("Retry policy must be locked before evaluation.");
  }
  if (!(manifest.budgetUsd > 0)) {
    errors.push("Manifest budgetUsd must be positive.");
  }

  const seenCaseIds = new Set<string>();
  const familySplit = new Map<string, EvalSplit>();
  const repoSplit = new Map<string, EvalSplit>();
  const templateSplit = new Map<string, EvalSplit>();
  const familyCounts: Record<string, number> = {};

  for (const c of manifest.cases) {
    if (seenCaseIds.has(c.caseId)) {
      errors.push(`Duplicate caseId: ${c.caseId}`);
    }
    seenCaseIds.add(c.caseId);
    familyCounts[c.family] = (familyCounts[c.family] ?? 0) + 1;

    const prevFam = familySplit.get(c.family);
    if (prevFam && prevFam !== c.split) {
      errors.push(`Family split leakage: "${c.family}" appears in both "${prevFam}" and "${c.split}".`);
    } else {
      familySplit.set(c.family, c.split);
    }

    const prevRepo = repoSplit.get(c.repoId);
    if (prevRepo && prevRepo !== c.split) {
      errors.push(`Repo split leakage: "${c.repoId}" appears in both "${prevRepo}" and "${c.split}".`);
    } else {
      repoSplit.set(c.repoId, c.split);
    }

    const prevTpl = templateSplit.get(c.templateGroup);
    if (prevTpl && prevTpl !== c.split) {
      errors.push(`Template group leakage: "${c.templateGroup}" appears in both "${prevTpl}" and "${c.split}".`);
    } else {
      templateSplit.set(c.templateGroup, c.split);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    manifestHash: computeManifestHash(manifest),
    familyCounts,
  };
}
