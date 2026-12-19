import { createBillingMonorepoTask } from "./swebench/billing-monorepo";
import { createSingleflightCacheTask } from "./swebench/singleflight-cache";
import { createPythonParserTask } from "./swebench/python-parser";
import { createApiSignatureTask } from "./swebench/api-signature";
import { createSqlPaginationTask } from "./swebench/sql-pagination";
import { createBrowserStateTask } from "./swebench/browser-state";
import { createFocusedCodingTasks } from "./swebench/focused-coding";
import type { SweTaskSpec } from "./swebench-types";

export function buildMiniSweBenchTasks(): SweTaskSpec[] {
  return [
    createBillingMonorepoTask(),
    createSingleflightCacheTask(),
    createPythonParserTask(),
    createApiSignatureTask(),
    createSqlPaginationTask(),
    createBrowserStateTask(),
    ...createFocusedCodingTasks(),
  ];
}
