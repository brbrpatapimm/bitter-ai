import "server-only";

export type { LspQueryAction, LspLocation, LspQueryResult } from "./lsp/types";
export { notifyLspFileChanged } from "./lsp/ts-service";
export { getPersistentTsDiagnostics } from "./lsp/ts-diagnostics";
export { queryLspSymbol, disposeLspForWorkspace, disposeIdleLspServices, getActiveLspCounts } from "./lsp/query";
