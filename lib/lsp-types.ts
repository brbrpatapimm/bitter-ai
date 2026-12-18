export interface DiagnosticItem {
  file: string;
  line: number;
  col: number;
  severity: "error" | "warning";
  code?: string;
  message: string;
  source: string;
}

export interface FileDiagnosticsResult {
  ok: boolean;
  language: string;
  diagnostics: DiagnosticItem[];
  summary: string;
  durationMs?: number;
}
