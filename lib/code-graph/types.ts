export interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

export interface SqliteModuleLike {
  DatabaseSync: new (filePath: string) => SqliteDatabaseLike;
}

export type NavigationSource = "lsp" | "ast" | "text-hint";
export type NavigationConfidence = "high" | "medium" | "low";

export interface IndexedSymbol {
  filePath: string;
  name: string;
  qualifiedName: string;
  kind: string;
  signature: string;
  startLine: number;
  endLine: number;
  exported: boolean;
  parentName: string | null;
}

export interface IndexedCallRef {
  symbolName: string;
  callerFile: string;
  callerSymbol: string;
  line: number;
  snippet: string;
}

export interface ExtractedFileData {
  lang: string;
  lineCount: number;
  imports: string[];
  symbols: Omit<IndexedSymbol, "filePath">[];
  callRefs: Omit<IndexedCallRef, "callerFile">[];
}

export interface CodeGraphSyncStats {
  ok: boolean;
  aborted?: boolean;
  complete?: boolean;
  dbPath: string | null;
  totalFiles: number;
  totalSymbols: number;
  totalEdges: number;
  totalCallRefs: number;
  indexedNow: number;
  removedNow: number;
  durationMs: number;
  usedGitDiscovery: boolean;
  truncated: boolean;
}

export interface RepoMapResult {
  ok: boolean;
  root: string;
  stats: CodeGraphSyncStats;
  reducedCoverage?: boolean;
  fallbackReason?: string;
  topDirectories: Array<{ dir: string; files: number }>;
  rankedFiles: Array<{
    file: string;
    importedBy: number;
    imports: number;
    score: number;
    selectionReasons?: string[];
    symbols: Array<{ name: string; kind: string; lines: string; signature: string }>;
  }>;
  formattedMap: string;
}

export interface SemanticCapabilityInfo {
  level: "semantic" | "ast_only" | "textual_only";
  completeCallersGuaranteed: boolean;
  note: string;
}

export interface FindCallersResult {
  ok: boolean;
  symbol: string;
  source?: NavigationSource;
  confidence?: NavigationConfidence;
  ambiguous?: boolean;
  clarificationRequired?: boolean;
  clarificationPrompt?: string;
  writeTargetSafe?: boolean;
  verifiedOnDisk?: boolean;
  staleReason?: string | null;
  nonExhaustive?: boolean;
  semanticCapability?: SemanticCapabilityInfo;
  readAt?: string;
  reindexedAfterStale?: boolean;
  filesRead?: number;
  definitions: Array<{
    file: string;
    qualifiedName: string;
    kind: string;
    startLine: number;
    endLine: number;
    signature: string;
    importedBy: string[];
    source?: NavigationSource;
    confidence?: NavigationConfidence;
    contentHash?: string;
    symbolId?: string;
    packageName?: string;
    verifiedOnDisk?: boolean;
    staleReason?: string | null;
    semanticCapability?: SemanticCapabilityInfo;
    writeTargetSafe?: boolean;
  }>;
  callers: Array<{
    callerFile: string;
    callerSymbol: string;
    line: number;
    snippet: string;
    source?: NavigationSource;
    confidence?: NavigationConfidence;
    contentHash?: string;
    writeTargetSafe?: boolean;
    targetDefinitionFile?: string;
  }>;
  totalCallers: number;
  stats: Pick<CodeGraphSyncStats, "totalFiles" | "totalSymbols" | "durationMs">;
  error?: string;
}

export interface ReadSymbolResult {
  ok: boolean;
  symbol: string;
  source?: NavigationSource;
  confidence?: NavigationConfidence;
  contentHash?: string;
  symbolId?: string;
  packageName?: string;
  verifiedOnDisk?: boolean;
  staleReason?: string | null;
  nonExhaustive?: boolean;
  semanticCapability?: SemanticCapabilityInfo;
  readAt?: string;
  reindexedAfterStale?: boolean;
  ambiguous?: boolean;
  clarificationRequired?: boolean;
  clarificationPrompt?: string;
  writeTargetSafe?: boolean;
  file?: string;
  resolvedPath?: string;
  qualifiedName?: string;
  kind?: string;
  startLine?: number;
  endLine?: number;
  code?: string;
  otherMatches?: Array<{
    file: string;
    qualifiedName: string;
    kind: string;
    startLine: number;
    endLine: number;
    contentHash?: string;
    symbolId?: string;
    packageName?: string;
  }>;
  error?: string;
}

export const MAX_GIANT_REPO_FILES = 15_000;
export const MAX_SINGLE_FILE_BYTES = 512 * 1024;
export const SYNC_THROTTLE_MS = 1_500;

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "target",
  "dist",
  "build",
  "out",
  ".turbo",
  ".vercel",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vs",
  "coverage",
  "vendor",
  "Pods",
  ".gradle",
  "bin",
  "obj",
  ".cache",
  ".svelte-kit",
  ".nuxt",
  "generated",
  "__generated__",
]);

export function isIgnoredGeneratedPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  const segments = norm.split("/");
  if (segments.some((s) => SKIP_DIRS.has(s))) return true;
  const base = segments[segments.length - 1] ?? "";
  return /\.(?:generated|gen|g|pb|min)\.[^./]+$/i.test(base) || base.endsWith(".d.ts");
}

export const EXT_TO_LANG: Record<string, string> = {
  ".ts": "ts",
  ".tsx": "tsx",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "js",
  ".jsx": "jsx",
  ".mjs": "js",
  ".cjs": "js",
  ".py": "py",
  ".rs": "rs",
  ".go": "go",
  ".java": "java",
  ".kt": "kt",
  ".cs": "cs",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".c": "c",
  ".h": "c",
  ".hpp": "cpp",
  ".lua": "lua",
  ".luau": "lua",
  ".rb": "rb",
  ".php": "php",
  ".swift": "swift",
};

export const CALL_NOISE_NAMES = new Set([
  "if", "for", "while", "switch", "catch", "return", "throw", "typeof", "sizeof",
  "await", "yield", "super", "this", "new", "delete", "void", "require", "import",
  "console", "log", "warn", "error", "info", "debug", "push", "pop", "shift", "unshift",
  "map", "filter", "reduce", "forEach", "find", "some", "every", "slice", "splice", "join",
  "split", "trim", "replace", "match", "test", "includes", "indexOf", "startsWith", "endsWith",
  "toLowerCase", "toUpperCase", "toString", "valueOf", "has", "get", "set", "add", "clear",
  "keys", "values", "entries", "assign", "freeze", "stringify", "parse", "resolve", "reject",
  "then", "finally", "len", "str", "int", "float", "bool", "list", "dict", "tuple", "print",
  "range", "enumerate", "zip", "isinstance", "getattr", "setattr", "append", "extend",
  "String", "Number", "Boolean", "Array", "Object", "Set", "Map", "Promise", "Error", "Date",
  "Math", "JSON", "RegExp", "BigInt", "Symbol", "Buffer", "URL",
]);
