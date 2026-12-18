import "server-only";

import type { OrchestratorRuntimeState } from "@/lib/workflow/types";

const gWf = globalThis as unknown as {
  __bitterWorkflowOrch?: OrchestratorRuntimeState;
};

/**
 * Returns the single process-wide workflow runtime registry (controllers, active run IDs,
 * in-flight promises, pending FIFO queue, and per-repo merge mutexes).
 * Always share this singleton across all workflow modules to preserve lock ownership.
 */
export function getWorkflowRuntimeState(): OrchestratorRuntimeState {
  if (!gWf.__bitterWorkflowOrch) {
    gWf.__bitterWorkflowOrch = {
      controllers: new Map(),
      runningIds: new Set(),
      runningPromises: new Map(),
      pendingQueue: [],
      mergeLocks: new Map(),
    };
  }
  return gWf.__bitterWorkflowOrch;
}
