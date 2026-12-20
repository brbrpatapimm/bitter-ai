import "server-only";

export type { CodeSearchMatch, SymbolLocation } from "./code-intel/scanner";
export { searchCodeInWorkspace, findSymbolInWorkspace } from "./code-intel/search";
export { FileTimeTracker } from "./code-intel/file-time";
export { editLocalFileSurgical } from "./code-intel/surgical-edit";
export type { BatchEditOp, ParsedLineAnchor } from "./code-intel/batch-edit";
export { parseLineAnchor, editLocalFileBatch } from "./code-intel/batch-edit";
export { buildDependencyGraph } from "./code-intel/dep-graph";
