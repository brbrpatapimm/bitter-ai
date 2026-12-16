import "server-only";

export interface ParallelToolCallLike {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Tools that mutate workspace files, git state, processes, or desktop UI.
 * Any parallel read-only prefetch MUST stop at the first mutating barrier so
 * ordering semantics like `[read_file(a), edit_file(a), read_file(a)]` or
 * `[write_file(a), lsp_diagnostics(a)]` are 100% preserved without stale reads.
 */
export const MUTATING_BARRIER_TOOLS = new Set<string>([
  "write_file",
  "edit_file",
  "run_command",
  "git_action",
  "rollback_checkpoint",
  "solve_with_tournament",
  "manage_dev_server",
  "run_verification",
  "control_app",
  "preview_web",
  "save_memory",
  "manage_memory",
  "manage_habits",
  "learn_skill",
  "schedule_automation",
]);

/**
 * Non-mutating bookkeeping/UI tools that do not touch files or external state,
 * so a leading `[update_plan, read_file, read_file, read_file]` batch still
 * executes all its read-only calls concurrently.
 */
export const NON_BARRIER_META_TOOLS = new Set<string>([
  "update_plan",
  "read_skill",
  "read_project_doc",
]);

export const PARALLEL_LOCAL_READONLY_TOOLS = new Set<string>([
  "read_file",
  "list_files",
  "search_code",
  "find_symbol",
  "get_dependency_graph",
  "repo_map",
  "find_callers",
  "read_symbol",
  "lsp_query",
  "semantic_code_search",
  "lsp_diagnostics",
  "git_inspect",
]);

export const PARALLEL_NETWORK_READONLY_TOOLS = new Set<string>([
  "web_search",
  "scrape_url",
  "generate_image",
]);

/**
 * Collects the safe leading read-only tool calls that can be executed concurrently
 * BEFORE the first mutating barrier in a step. Deduplicates identical `(name, args)`
 * pairs and preserves deterministic ordering.
 */
export function collectSafeLeadingParallelCalls<T extends ParallelToolCallLike>(
  calls: T[],
  options?: {
    isReadOnlyMcpTool?: (name: string) => boolean;
  }
): T[] {
  if (calls.length < 2) return [];

  const eligible: T[] = [];
  const seenKeys = new Set<string>();

  for (const call of calls) {
    if (MUTATING_BARRIER_TOOLS.has(call.name)) {
      break;
    }
    if (NON_BARRIER_META_TOOLS.has(call.name)) {
      continue;
    }
    const isSafeReadOnly =
      PARALLEL_LOCAL_READONLY_TOOLS.has(call.name) ||
      PARALLEL_NETWORK_READONLY_TOOLS.has(call.name) ||
      Boolean(options?.isReadOnlyMcpTool?.(call.name));

    if (!isSafeReadOnly) {
      // Unknown or side-effectful tool acts as a conservative barrier
      break;
    }

    const dedupKey = `${call.name}::${call.arguments || "{}"}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    eligible.push(call);
  }

  return eligible.length >= 2 ? eligible : [];
}

/**
 * Runs async tasks with a strict concurrency cap (`limit`), respecting an optional
 * `AbortSignal` and running remaining queued tasks immediately as slots free up
 * (true worker-pool concurrency, faster than chunked `Promise.all` waves).
 */
export async function runBoundedParallel(
  tasks: Array<() => Promise<void>>,
  limit = 6,
  signal?: AbortSignal | null
): Promise<void> {
  if (tasks.length === 0) return;
  const workerCount = Math.max(1, Math.min(limit, tasks.length));
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < tasks.length) {
      if (signal?.aborted) return;
      const myIdx = nextIdx++;
      await tasks[myIdx]();
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}
