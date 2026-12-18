import "server-only";

import path from "node:path";
import { getWorkflowRuntimeState } from "@/lib/workflow/registry";

/**
 * Serializes git merge operations per repository root so two concurrent merges
 * never collide on `.git/index.lock` or run `git merge --abort` against each other.
 */
export async function withGitRootMergeLock<T>(
  gitRoot: string,
  fn: () => Promise<T>
): Promise<T> {
  const { mergeLocks } = getWorkflowRuntimeState();
  const key = path.resolve(gitRoot).toLowerCase();
  const prev = mergeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  mergeLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (mergeLocks.get(key) === chained) {
      mergeLocks.delete(key);
    }
  }
}
