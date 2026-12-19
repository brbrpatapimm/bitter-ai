import { createBillingMonorepoTask } from "./swebench/billing-monorepo";
import { createSingleflightCacheTask } from "./swebench/singleflight-cache";
import { createPythonParserTask } from "./swebench/python-parser";
import { createApiSignatureTask } from "./swebench/api-signature";
import { createSqlPaginationTask } from "./swebench/sql-pagination";
import { createBrowserStateTask } from "./swebench/browser-state";
import { createFocusedCodingTasks } from "./swebench/focused-coding";
import { createTestWritingTasks } from "./swebench/test-writing";
import { createFeatureTasks } from "./swebench/features";
import { createAdditionalBugTasks } from "./swebench/additional-bugs";
import { createRefactoringTasks, createCrossFileTasks } from "./swebench/structural";
import { createRecoveryTasks } from "./swebench/recovery";
import { createLongContextTasks } from "./swebench/long-context";
import type { SweTaskSpec } from "./swebench-types";

export function buildMiniSweBenchTasks(): SweTaskSpec[] {
  return [
    { ...createBillingMonorepoTask(), category: "Bug fixing" },
    { ...createSingleflightCacheTask(), category: "Failure recovery" },
    { ...createPythonParserTask(), category: "Bug fixing" },
    { ...createApiSignatureTask(), category: "Cross-file changes" },
    { ...createSqlPaginationTask(), category: "Bug fixing" },
    { ...createBrowserStateTask(), category: "Bug fixing" },
    ...createFocusedCodingTasks().map((task) => ({ ...task, category: "Bug fixing" })),
    ...createAdditionalBugTasks(),
    ...createTestWritingTasks(),
    ...createFeatureTasks(),
    ...createRefactoringTasks(),
    ...createCrossFileTasks(),
    ...createRecoveryTasks(),
    ...createLongContextTasks(),
  ];
}
