import "server-only";

// Compatibility facade: preserves the historical `@/lib/code-graph` public API.
// Cohesive SQLite AST indexing and query modules now live under `lib/code-graph/*`.

export type {
  CodeGraphSyncStats,
  FindCallersResult,
  IndexedCallRef,
  IndexedSymbol,
  ReadSymbolResult,
  RepoMapResult,
} from "./code-graph/types";

export { closeCodeGraphDb, shrinkCodeGraphMemory } from "./code-graph/db";

export { reindexFileInCodeGraph, syncCodeGraph } from "./code-graph/indexer";

export { findSymbolCallers, readSymbolSource } from "./code-graph/queries";

export { generateRepoMap } from "./code-graph/repo-map";
