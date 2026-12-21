import "server-only";

// Compatibility facade: preserves the historical `@/lib/code-graph` public API.
// Cohesive SQLite AST indexing and query modules now live under `lib/code-graph/*`.

export type {
  CodeGraphSyncStats,
  FindCallersResult,
  IndexedCallRef,
  IndexedSymbol,
  NavigationConfidence,
  NavigationSource,
  ReadSymbolResult,
  RepoMapResult,
} from "./code-graph/types";

export { closeCodeGraphDb, invalidateCodeGraphDb, shrinkCodeGraphMemory } from "./code-graph/db";

export { invalidateCodeGraph, reindexFileInCodeGraph, syncCodeGraph } from "./code-graph/indexer";

export { findSymbolCallers, readSymbolSource } from "./code-graph/queries";

export { generateRepoMap } from "./code-graph/repo-map";
