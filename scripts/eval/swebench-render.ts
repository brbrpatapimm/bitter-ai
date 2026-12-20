import { redactSecrets } from "@/lib/secret-mask";
import type {
  EvalRatioMetric,
  EvalVersionComparison,
  EvalVersionReport,
} from "./swebench-types";

export const NOT_AVAILABLE_LABEL = "tidak tersedia";

export function sanitizeForReport<T>(value: T, extraSecrets?: Iterable<string>): T {
  if (typeof value === "string") {
    return redactSecrets(value, extraSecrets) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForReport(item, extraSecrets)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(?:authorization|api_?key|secret|password|bearer|access_?token|auth_?token)/i.test(k)) {
        out[k] = typeof v === "string" && v ? redactSecrets(v, extraSecrets) : null;
      } else {
        out[k] = sanitizeForReport(v, extraSecrets);
      }
    }
    return out as T;
  }
  return value;
}

function fmtRatio(m: EvalRatioMetric): string {
  return m.denominator > 0 && m.value !== null
    ? `${m.display} (${m.numerator}/${m.denominator})`
    : NOT_AVAILABLE_LABEL;
}

export function renderEvalReportMarkdown(report: EvalVersionReport): string {
  const { manifest, metrics, warnings } = report;
  const modelsText =
    manifest.modelsObserved.length > 0
      ? manifest.modelsObserved.map((m) => `\`${m}\``).join(", ")
      : NOT_AVAILABLE_LABEL;
  const costText =
    metrics.costPerSolution.value !== null
      ? `${metrics.costPerSolution.display} ${metrics.costCurrency ?? ""} (${metrics.pricingDate ?? NOT_AVAILABLE_LABEL})`
      : NOT_AVAILABLE_LABEL;

  const lines: string[] = [
    `# Bitter AI Eval Report — ${manifest.runId}`,
    "",
    `- Mode: **${manifest.mode}** | Source: **${manifest.sourceGroup}** | Commit: \`${manifest.commitSha ?? "unknown"}\``,
    `- Dataset: \`${manifest.datasetVersion}\` (hash \`${manifest.datasetHash}\`, planned ${metrics.plannedTasks})`,
    `- Model diminta: \`${manifest.modelRequested ?? NOT_AVAILABLE_LABEL}\` | Model teramati: ${modelsText}`,
    `- Percobaan: executed=${metrics.executedAttempts}, valid=${metrics.validAttempts}, invalid=${metrics.invalidAttempts}, blocked=${metrics.blockedAttempts}, timeout=${metrics.timeoutAttempts}, fallback=${metrics.fallbackAttempts}, duplicateDropped=${metrics.duplicateDropped}`,
    "",
    "## Metrik Utama",
    "",
    "| Metrik | Nilai |",
    "|---|---|",
    `| Keberhasilan tugas | ${fmtRatio(metrics.taskSuccess)} |`,
    `| Keberhasilan percobaan pertama | ${fmtRatio(metrics.firstAttemptSuccess)} |`,
    `| Klaim sukses keliru | ${fmtRatio(metrics.falseSuccessClaims)} |`,
    `| Pemulihan | ${fmtRatio(metrics.recoverySuccess)} |`,
    `| Perlindungan edit manual | ${fmtRatio(metrics.manualEditProtection)} |`,
    `| Edit tak perlu | ${fmtRatio(metrics.unnecessaryEdits)} |`,
    `| Efisiensi token | ${metrics.tokenEfficiency.display} (missing=${metrics.totalTokensMissingCount}) |`,
    `| Biaya per solusi | ${costText} (missing=${metrics.totalCostMissingCount}) |`,
    `| Latensi (median / p95 / timeout) | ${metrics.latency.medianMs ?? NOT_AVAILABLE_LABEL}ms / ${metrics.latency.p95Ms ?? NOT_AVAILABLE_LABEL}ms / ${metrics.latency.timeoutCount} |`,
    "",
    "## Per Kategori",
    "",
    "| Kategori | Planned | Valid | Invalid | Blocked | Success | First-Attempt | Median / p95 (ms) | Timeouts |",
    "|---|---:|---:|---:|---:|---|---|---|---:|",
  ];

  for (const cat of metrics.byCategory) {
    lines.push(
      `| ${cat.category} | ${cat.planned} | ${cat.valid} | ${cat.invalid} | ${cat.blocked} | ${fmtRatio(cat.successRate)} | ${fmtRatio(cat.firstAttemptSuccessRate)} | ${cat.latency.medianMs ?? NOT_AVAILABLE_LABEL} / ${cat.latency.p95Ms ?? NOT_AVAILABLE_LABEL} | ${cat.latency.timeoutCount} |`
    );
  }

  if (metrics.byFamily.length > 0) {
    lines.push("", `## Kelompok Berkorelasi (${metrics.byFamily.length} family)`, "");
    lines.push("Tugas `REFACTOR`, `CROSS`, dan `CONTEXT` berbagi kontrak fungsional dengan `FEATURE` dan tidak dihitung sebagai tugas produk independen.");
  }

  if (warnings.length > 0) {
    lines.push("", "## Peringatan", "");
    for (const w of warnings) lines.push(`- ${w}`);
  }

  return lines.join("\n") + "\n";
}

export function renderEvalComparisonMarkdown(comp: EvalVersionComparison): string {
  const deltaText =
    comp.successDeltaPoints !== null
      ? `${comp.successDeltaPoints >= 0 ? "+" : ""}${comp.successDeltaPoints} poin`
      : NOT_AVAILABLE_LABEL;
  const lines: string[] = [
    "# Perbandingan Versi Evaluasi",
    "",
    `- Mode: **${comp.mode}** | Source: **${comp.sourceGroup}** | Setara: **${comp.comparable ? "YA" : "TIDAK"}**`,
    `- Baseline commit: \`${comp.baselineCommit ?? "unknown"}\` → Candidate commit: \`${comp.candidateCommit ?? "unknown"}\``,
    `- Pasangan cocok: **${comp.matchedPairs}** (tidak lengkap/invalid: ${comp.incompletePairs.length})`,
    `- Baseline lulus (matched): ${comp.baselinePassedInMatched} | Candidate lulus (matched): ${comp.candidatePassedInMatched} | Delta: ${deltaText}`,
    `- Regresi: ${fmtRatio(comp.regressionRate)}`,
    `- Delta token: ${comp.tokenDeltaRatio.display} | Delta biaya: ${comp.costDeltaRatio.display}`,
    "",
    `- Membaik (${comp.improved.length}): ${comp.improved.length > 0 ? comp.improved.join(", ") : "-"}`,
    `- Memburuk (${comp.regressed.length}): ${comp.regressed.length > 0 ? comp.regressed.join(", ") : "-"}`,
    `- Pasangan tidak lengkap (${comp.incompletePairs.length}): ${comp.incompletePairs.length > 0 ? comp.incompletePairs.join(", ") : "-"}`,
  ];

  if (comp.reasons.length > 0) {
    lines.push("", "## Perbedaan Manifest / Alasan Tidak Setara", "");
    for (const reason of comp.reasons) lines.push(`- ${reason}`);
  }

  return lines.join("\n") + "\n";
}
