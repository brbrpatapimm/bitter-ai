import type { ParsedToolCall } from "@/lib/stream-guard";
import type { ToolExecutionContext } from "./tools/context";
import type { ParallelToolResults } from "./parallel-tool-results";

export interface ParallelToolInput extends ParallelToolResults {
  c: ParsedToolCall;
  cArgs: Record<string, unknown>;
  parallelTasks: Array<() => Promise<void>>;
  seenImageSavePaths: Set<string>;
  toolTurn: ToolExecutionContext["toolTurn"];
  mcpBindingMap: ToolExecutionContext["mcpBindingMap"];
}

export type ParallelToolHandler = (context: ParallelToolInput) => void;
