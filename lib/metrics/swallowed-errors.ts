import { redactSecrets } from "@/lib/secret-mask";

export interface SwallowedErrorEntry {
  timestamp: string;
  subsystem: string;
  op: string;
  message: string;
  code?: string;
}

export interface SwallowedErrorSummary {
  total: number;
  bySubsystem: Record<string, number>;
  recent: SwallowedErrorEntry[];
}

const MAX_RECENT_ERRORS = 50;

const globalErrorState = globalThis as unknown as {
  __bitterSwallowedErrors?: {
    total: number;
    bySubsystem: Map<string, number>;
    recent: SwallowedErrorEntry[];
  };
};

function getState() {
  if (!globalErrorState.__bitterSwallowedErrors) {
    globalErrorState.__bitterSwallowedErrors = {
      total: 0,
      bySubsystem: new Map<string, number>(),
      recent: [],
    };
  }
  return globalErrorState.__bitterSwallowedErrors;
}

export function isExpectedFsError(err: unknown, allowedCodes: ReadonlyArray<string> = ["ENOENT"]): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) return false;
  const code = String((err as { code?: unknown }).code ?? "");
  return allowedCodes.includes(code);
}

/**
 * Records an unexpected swallowed error into structured per-subsystem counters
 * and a bounded 50-entry ring buffer surfaced via `/api/doctor`.
 */
export function reportSwallowedError(
  subsystem: string,
  op: string,
  err: unknown,
  meta?: { code?: string; suppressConsole?: boolean }
): void {
  const safeSubsystem = (subsystem || "unknown").trim().slice(0, 64) || "unknown";
  const safeOp = (op || "operation").trim().slice(0, 96) || "operation";
  const rawMessage =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "Unknown error");
  const code =
    meta?.code ??
    (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code
      : undefined);

  const state = getState();
  state.total += 1;
  state.bySubsystem.set(safeSubsystem, (state.bySubsystem.get(safeSubsystem) ?? 0) + 1);
  state.recent.push({
    timestamp: new Date().toISOString(),
    subsystem: safeSubsystem,
    op: safeOp,
    message: redactSecrets(rawMessage).slice(0, 280),
    ...(code ? { code } : {}),
  });
  if (state.recent.length > MAX_RECENT_ERRORS) {
    state.recent.splice(0, state.recent.length - MAX_RECENT_ERRORS);
  }
}

export function getSwallowedErrorSummary(): SwallowedErrorSummary {
  const state = getState();
  return {
    total: state.total,
    bySubsystem: Object.fromEntries(state.bySubsystem.entries()),
    recent: [...state.recent],
  };
}

export function resetSwallowedErrorStats(): void {
  const state = getState();
  state.total = 0;
  state.bySubsystem.clear();
  state.recent.length = 0;
}
