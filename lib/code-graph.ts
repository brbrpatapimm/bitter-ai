import "server-only";

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { formatFileWithHashAnchors, resolveLocalPath } from "@/lib/local-fs";
import { getBitterDataDir } from "@/lib/mcp-store";

interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (filePath: string) => SqliteDatabaseLike;
}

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

export interface CodeGraphSyncStats {
  ok: boolean;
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
  topDirectories: Array<{ dir: string; files: number }>;
  rankedFiles: Array<{
    file: string;
    importedBy: number;
    imports: number;
    score: number;
    symbols: Array<{ name: string; kind: string; lines: string; signature: string }>;
  }>;
  formattedMap: string;
}

export interface FindCallersResult {
  ok: boolean;
  symbol: string;
  definitions: Array<{
    file: string;
    qualifiedName: string;
    kind: string;
    startLine: number;
    endLine: number;
    signature: string;
    importedBy: string[];
  }>;
  callers: Array<{
    callerFile: string;
    callerSymbol: string;
    line: number;
    snippet: string;
  }>;
  totalCallers: number;
  stats: Pick<CodeGraphSyncStats, "totalFiles" | "totalSymbols" | "durationMs">;
  error?: string;
}

export interface ReadSymbolResult {
  ok: boolean;
  symbol: string;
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
  }>;
  error?: string;
}

const MAX_GIANT_REPO_FILES = 15_000;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const SYNC_THROTTLE_MS = 1_500;

const SKIP_DIRS = new Set([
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
]);

const EXT_TO_LANG: Record<string, string> = {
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

const CALL_NOISE_NAMES = new Set([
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

const gCodeGraph = globalThis as unknown as {
  __bitterCodeGraphDbs?: Map<string, SqliteDatabaseLike>;
  __bitterCodeGraphLastSync?: Map<string, number>;
};
if (!gCodeGraph.__bitterCodeGraphDbs) {
  gCodeGraph.__bitterCodeGraphDbs = new Map<string, SqliteDatabaseLike>();
}
if (!gCodeGraph.__bitterCodeGraphLastSync) {
  gCodeGraph.__bitterCodeGraphLastSync = new Map<string, number>();
}

let cachedSqliteMod: SqliteModuleLike | null | undefined;
function loadNodeSqlite(): SqliteModuleLike | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const builtin = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (builtin && typeof builtin.DatabaseSync === "function") {
        cachedSqliteMod = builtin;
        return cachedSqliteMod;
      }
    }
  } catch {
    // Secondary fallback
  }
  try {
    const req = createRequire(import.meta.url);
    const modName = ["node", "sqlite"].join(":");
    const mod = req(modName) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqliteMod = mod;
      return cachedSqliteMod;
    }
  } catch {
    // Unavailable
  }
  cachedSqliteMod = null;
  return null;
}

// Optional runtime TypeScript AST loader (no static import so Next.js standalone stays lean)
type TsModuleLike = typeof import("typescript");
let cachedTsMod: TsModuleLike | null | undefined;
function loadTypeScriptAst(): TsModuleLike | null {
  if (cachedTsMod !== undefined) return cachedTsMod;
  try {
    const req = createRequire(import.meta.url);
    const tsName = ["type", "script"].join("");
    const mod = req(tsName) as TsModuleLike;
    if (mod && typeof mod.createSourceFile === "function") {
      cachedTsMod = mod;
      return cachedTsMod;
    }
  } catch {
    // Graceful fallback to brace-balanced structural parser
  }
  cachedTsMod = null;
  return null;
}

function getWorkspaceDbPath(rootDir: string, baseDataDir?: string): string {
  const normRoot = path.resolve(rootDir).toLowerCase();
  const hash = crypto.createHash("sha1").update(normRoot).digest("hex").slice(0, 16);
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "code-index");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, `repo_${hash}.db`);
}

const MAX_OPEN_CODE_GRAPH_DBS = 8;

function getOrOpenCodeGraphDb(
  rootDir: string,
  baseDataDir?: string
): { db: SqliteDatabaseLike; dbPath: string } | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;

  const dbPath = getWorkspaceDbPath(rootDir, baseDataDir);
  const pool = gCodeGraph.__bitterCodeGraphDbs;
  const existing = pool?.get(dbPath);
  if (existing && pool) {
    // Refresh LRU order
    pool.delete(dbPath);
    pool.set(dbPath, existing);
    return { db: existing, dbPath };
  }

  try {
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 1000;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;

      CREATE TABLE IF NOT EXISTS files (
        path TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        lang TEXT NOT NULL,
        line_count INTEGER NOT NULL,
        imports_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT NOT NULL,
        name TEXT NOT NULL,
        qualified_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        signature TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        exported INTEGER NOT NULL DEFAULT 0,
        parent_name TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(
        name,
        qualified_name,
        signature,
        file_path,
        content='symbols',
        content_rowid='id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS symbols_ai AFTER INSERT ON symbols BEGIN
        INSERT INTO symbols_fts(rowid, name, qualified_name, signature, file_path)
        VALUES (new.id, new.name, new.qualified_name, new.signature, new.file_path);
      END;

      CREATE TRIGGER IF NOT EXISTS symbols_ad AFTER DELETE ON symbols BEGIN
        INSERT INTO symbols_fts(symbols_fts, rowid, name, qualified_name, signature, file_path)
        VALUES ('delete', old.id, old.name, old.qualified_name, old.signature, old.file_path);
      END;

      CREATE TABLE IF NOT EXISTS edges (
        src_file TEXT NOT NULL,
        dst_file TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'import',
        PRIMARY KEY (src_file, dst_file)
      );

      CREATE TABLE IF NOT EXISTS call_refs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol_name TEXT NOT NULL,
        caller_file TEXT NOT NULL,
        caller_symbol TEXT NOT NULL,
        line INTEGER NOT NULL,
        snippet TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);
      CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_path);
      CREATE INDEX IF NOT EXISTS idx_symbols_qname ON symbols(qualified_name);
      CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_file);
      CREATE INDEX IF NOT EXISTS idx_call_refs_sym ON call_refs(symbol_name);
      CREATE INDEX IF NOT EXISTS idx_call_refs_file ON call_refs(caller_file);
    `);

    if (pool) {
      while (pool.size >= MAX_OPEN_CODE_GRAPH_DBS) {
        const oldestKey = pool.keys().next().value;
        if (!oldestKey) break;
        const oldestDb = pool.get(oldestKey);
        pool.delete(oldestKey);
        try {
          oldestDb?.exec?.("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Ignore checkpoint error
        }
        try {
          oldestDb?.close?.();
        } catch {
          // Ignore close error on evicted handle
        }
      }
      pool.set(dbPath, db);
    }
    return { db, dbPath };
  } catch {
    return null;
  }
}

export function closeCodeGraphDb(rootDir?: string, baseDataDir?: string): void {
  if (!rootDir) {
    if (gCodeGraph.__bitterCodeGraphDbs) {
      for (const [key, db] of gCodeGraph.__bitterCodeGraphDbs.entries()) {
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Ignore checkpoint error
        }
        try {
          db.close();
        } catch {
          // Ignore close error
        }
        gCodeGraph.__bitterCodeGraphDbs.delete(key);
        gCodeGraph.__bitterCodeGraphLastSync?.delete(key);
      }
    }
    return;
  }
  const dbPath = getWorkspaceDbPath(rootDir, baseDataDir);
  const existing = gCodeGraph.__bitterCodeGraphDbs?.get(dbPath);
  if (existing) {
    try {
      existing.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Ignore checkpoint error
    }
    try {
      existing.close();
    } catch {
      // Ignore close error
    }
    gCodeGraph.__bitterCodeGraphDbs?.delete(dbPath);
  }
  gCodeGraph.__bitterCodeGraphLastSync?.delete(dbPath);
}

/**
 * Discovers indexable source files across small and giant repos (up to 15,000 files).
 * Uses `git ls-files` fast-path when inside a Git repository to obey nested `.gitignore`
 * rules in ~25ms; otherwise uses an iterative stack-based walker.
 */
function discoverRepoCodeFiles(
  rootDir: string,
  maxFiles = MAX_GIANT_REPO_FILES
): { relFiles: string[]; usedGitDiscovery: boolean; truncated: boolean } {
  const resolvedRoot = path.resolve(rootDir);

  // Fast path: git ls-files respects all nested .gitignore rules automatically
  if (fs.existsSync(path.join(resolvedRoot, ".git"))) {
    try {
      const raw = execFileSync(
        "git",
        ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        {
          cwd: resolvedRoot,
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          timeout: 4_000,
          windowsHide: true,
        }
      );
      const relFiles: string[] = [];
      let truncated = false;
      const parts = raw.split("\0");
      for (const p of parts) {
        if (!p) continue;
        const norm = p.replace(/\\/g, "/");
        const segments = norm.split("/");
        if (segments.some((s) => SKIP_DIRS.has(s))) continue;
        const ext = path.posix.extname(norm).toLowerCase();
        if (!EXT_TO_LANG[ext]) continue;
        relFiles.push(norm);
        if (relFiles.length >= maxFiles) {
          truncated = true;
          break;
        }
      }
      if (relFiles.length > 0) {
        return { relFiles, usedGitDiscovery: true, truncated };
      }
    } catch {
      // Fall back to iterative FS walker
    }
  }

  // Iterative stack-based directory walker (no recursion stack overflow on deep monorepos)
  const relFiles: string[] = [];
  let truncated = false;
  const stack: Array<{ absDir: string; relDir: string; depth: number }> = [
    { absDir: resolvedRoot, relDir: "", depth: 0 },
  ];

  while (stack.length > 0 && !truncated) {
    const cur = stack.pop()!;
    if (cur.depth > 14) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (
          SKIP_DIRS.has(e.name) ||
          (e.name.startsWith(".") && e.name !== ".github" && e.name !== ".devcontainer")
        ) {
          continue;
        }
        stack.push({
          absDir: path.join(cur.absDir, e.name),
          relDir: cur.relDir ? `${cur.relDir}/${e.name}` : e.name,
          depth: cur.depth + 1,
        });
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!EXT_TO_LANG[ext]) continue;
        relFiles.push(cur.relDir ? `${cur.relDir}/${e.name}` : e.name);
        if (relFiles.length >= maxFiles) {
          truncated = true;
          break;
        }
      }
    }
  }

  return { relFiles, usedGitDiscovery: false, truncated };
}

interface ExtractedFileData {
  lang: string;
  lineCount: number;
  imports: string[];
  symbols: Omit<IndexedSymbol, "filePath">[];
  callRefs: Omit<IndexedCallRef, "callerFile">[];
}

function extractTsJsWithAst(
  ts: TsModuleLike,
  relPath: string,
  content: string,
  lang: string
): ExtractedFileData {
  const scriptKind =
    lang === "tsx"
      ? ts.ScriptKind.TSX
      : lang === "jsx"
        ? ts.ScriptKind.JSX
        : lang === "js"
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const lines = content.split(/\r?\n/);
  const imports: string[] = [];
  const symbols: Omit<IndexedSymbol, "filePath">[] = [];
  const callRefs: Omit<IndexedCallRef, "callerFile">[] = [];
  const seenCalls = new Set<string>();

  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const hasExportMod = (node: import("typescript").Node): boolean => {
    const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  };
  const clipSig = (startLine: number): string =>
    (lines[startLine - 1] ?? "").trim().replace(/\s+/g, " ").slice(0, 180);

  const recordCall = (name: string, pos: number, callerSym: string) => {
    if (!name || name.length < 2 || CALL_NOISE_NAMES.has(name)) return;
    if (callRefs.length >= 250) return;
    const line = lineOf(pos);
    const dedup = `${name}@${line}@${callerSym}`;
    if (seenCalls.has(dedup)) return;
    seenCalls.add(dedup);
    callRefs.push({
      symbolName: name,
      callerSymbol: callerSym,
      line,
      snippet: (lines[line - 1] ?? "").trim().slice(0, 180),
    });
  };

  const visit = (node: import("typescript").Node, parentSym: string | null) => {
    let nextParent = parentSym;

    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      const qname = parentSym ? `${parentSym}.${name}` : name;
      symbols.push({
        name,
        qualifiedName: qname,
        kind: "function",
        signature: clipSig(startLine),
        startLine,
        endLine,
        exported: hasExportMod(node),
        parentName: parentSym,
      });
      nextParent = qname;
    } else if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      symbols.push({
        name,
        qualifiedName: name,
        kind: "class",
        signature: clipSig(startLine),
        startLine,
        endLine,
        exported: hasExportMod(node),
        parentName: parentSym,
      });
      nextParent = name;
    } else if (ts.isMethodDeclaration(node) && node.name) {
      const name = node.name.getText(sf).replace(/["'`]/g, "");
      if (name && name !== "constructor") {
        const startLine = lineOf(node.getStart(sf));
        const endLine = lineOf(node.getEnd());
        const qname = parentSym ? `${parentSym}.${name}` : name;
        symbols.push({
          name,
          qualifiedName: qname,
          kind: "method",
          signature: clipSig(startLine),
          startLine,
          endLine,
          exported: false,
          parentName: parentSym,
        });
        nextParent = qname;
      }
    } else if (ts.isInterfaceDeclaration(node)) {
      const name = node.name.text;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      symbols.push({
        name,
        qualifiedName: name,
        kind: "interface",
        signature: clipSig(startLine),
        startLine,
        endLine,
        exported: hasExportMod(node),
        parentName: parentSym,
      });
    } else if (ts.isTypeAliasDeclaration(node)) {
      const name = node.name.text;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      symbols.push({
        name,
        qualifiedName: name,
        kind: "type",
        signature: clipSig(startLine),
        startLine,
        endLine,
        exported: hasExportMod(node),
        parentName: parentSym,
      });
    } else if (ts.isEnumDeclaration(node)) {
      const name = node.name.text;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      symbols.push({
        name,
        qualifiedName: name,
        kind: "enum",
        signature: clipSig(startLine),
        startLine,
        endLine,
        exported: hasExportMod(node),
        parentName: parentSym,
      });
    } else if (ts.isVariableStatement(node) && !parentSym) {
      const exported = hasExportMod(node);
      for (const decl of node.declarationList.declarations) {
        if (!decl.initializer) continue;
        if (!ts.isIdentifier(decl.name)) {
          visit(decl.initializer, parentSym);
          continue;
        }
        const isFnLike =
          ts.isArrowFunction(decl.initializer) ||
          ts.isFunctionExpression(decl.initializer) ||
          ts.isClassExpression(decl.initializer);
        if (!isFnLike && !exported) {
          visit(decl.initializer, parentSym);
          continue;
        }
        const name = decl.name.text;
        const startLine = lineOf(node.getStart(sf));
        const endLine = lineOf(decl.getEnd());
        symbols.push({
          name,
          qualifiedName: name,
          kind: isFnLike ? "function" : "const",
          signature: clipSig(startLine),
          startLine,
          endLine,
          exported,
          parentName: null,
        });
        if (isFnLike) {
          ts.forEachChild(decl.initializer, (child) => visit(child, name));
        } else {
          visit(decl.initializer, parentSym);
        }
      }
      return;
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr)) {
        if (
          expr.text === "require" &&
          node.arguments &&
          node.arguments.length >= 1 &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          imports.push(node.arguments[0].text);
        } else {
          recordCall(expr.text, expr.getStart(sf), parentSym || "<module>");
        }
      } else if (ts.isPropertyAccessExpression(expr)) {
        recordCall(expr.name.text, expr.name.getStart(sf), parentSym || "<module>");
      }
    }

    ts.forEachChild(node, (child) => visit(child, nextParent));
  };

  visit(sf, null);
  return { lang, lineCount: lines.length, imports, symbols, callRefs };
}

function findBraceBlockEnd(lines: string[], startIdx: number): number {
  let depth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 800);
  for (let i = startIdx; i < maxScan; i++) {
    const line = lines[i];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === "{") {
        depth++;
        seenOpen = true;
      } else if (ch === "}") {
        depth--;
        if (seenOpen && depth <= 0) {
          return i + 1;
        }
      }
    }
    if (!seenOpen && i > startIdx + 4 && /;\s*$/.test(line)) {
      return i + 1;
    }
  }
  return Math.min(lines.length, startIdx + 1);
}

function extractPythonStructural(content: string): ExtractedFileData {
  const lines = content.split(/\r?\n/);
  const imports: string[] = [];
  const symbols: Omit<IndexedSymbol, "filePath">[] = [];
  const callRefs: Omit<IndexedCallRef, "callerFile">[] = [];
  const seenCalls = new Set<string>();

  const scopeStack: Array<{ name: string; indent: number; symIdx: number }> = [];
  const defRe = /^(\s*)(?:async\s+)?(def|class)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/;
  const fromImpRe = /^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/;
  const impRe = /^\s*import\s+([a-zA-Z0-9_.]+)/;
  const callRe = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;
    while (scopeStack.length > 0 && indent <= scopeStack[scopeStack.length - 1].indent) {
      const closed = scopeStack.pop()!;
      symbols[closed.symIdx].endLine = Math.max(symbols[closed.symIdx].startLine, i);
    }

    const fm = fromImpRe.exec(line);
    if (fm) imports.push(fm[1]);
    else {
      const im = impRe.exec(line);
      if (im) imports.push(im[1]);
    }

    const dm = defRe.exec(line);
    if (dm) {
      const kind = dm[2] === "class" ? "class" : scopeStack.length > 0 ? "method" : "function";
      const name = dm[3];
      const parentName = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1].name : null;
      const qualifiedName = parentName ? `${parentName}.${name}` : name;
      const symIdx = symbols.length;
      symbols.push({
        name,
        qualifiedName,
        kind,
        signature: trimmed.slice(0, 180),
        startLine: i + 1,
        endLine: lines.length,
        exported: !name.startsWith("_"),
        parentName,
      });
      scopeStack.push({ name: qualifiedName, indent, symIdx });
      continue;
    }

    if (callRefs.length < 250) {
      const callerSym = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1].name : "<module>";
      callRe.lastIndex = 0;
      let cm: RegExpExecArray | null;
      while ((cm = callRe.exec(line)) !== null) {
        const cname = cm[1];
        if (!cname || cname.length < 2 || CALL_NOISE_NAMES.has(cname)) continue;
        const dedup = `${cname}@${i + 1}@${callerSym}`;
        if (seenCalls.has(dedup)) continue;
        seenCalls.add(dedup);
        callRefs.push({
          symbolName: cname,
          callerSymbol: callerSym,
          line: i + 1,
          snippet: trimmed.slice(0, 180),
        });
      }
    }
  }

  for (const open of scopeStack) {
    symbols[open.symIdx].endLine = lines.length;
  }

  return { lang: "py", lineCount: lines.length, imports, symbols, callRefs };
}

function extractBraceLanguageStructural(content: string, lang: string): ExtractedFileData {
  const lines = content.split(/\r?\n/);
  const imports: string[] = [];
  const symbols: Omit<IndexedSymbol, "filePath">[] = [];
  const callRefs: Omit<IndexedCallRef, "callerFile">[] = [];
  const seenCalls = new Set<string>();

  const defMatchers: Array<{ re: RegExp; kindIdx: number; nameIdx: number; exported?: (line: string) => boolean }> =
    lang === "rs"
      ? [
          {
            re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|type|mod)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/,
            kindIdx: 1,
            nameIdx: 2,
            exported: (l) => /^\s*pub\b/.test(l),
          },
        ]
      : lang === "go"
        ? [
            {
              re: /^\s*(func)\s+(?:\([^)]*\)\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/,
              kindIdx: 1,
              nameIdx: 2,
              exported: () => true,
            },
            {
              re: /^\s*type\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+(struct|interface)\b/,
              kindIdx: 2,
              nameIdx: 1,
              exported: () => true,
            },
          ]
        : lang === "lua"
          ? [
              {
                re: /^\s*(?:local\s+)?(function)\s+([a-zA-Z0-9_.:]+)\s*\(/,
                kindIdx: 1,
                nameIdx: 2,
                exported: (l) => !/^\s*local\b/.test(l),
              },
            ]
          : [
              {
                re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\b/,
                kindIdx: 1,
                nameIdx: 2,
                exported: (l) => /\bexport\b/.test(l),
              },
              {
                re: /^\s*(?:public|private|protected|internal|static|\s)*[\w<>\[\]]+\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\([^;]*\)\s*\{/,
                kindIdx: 0,
                nameIdx: 1,
                exported: (l) => /\bpublic\b/.test(l),
              },
            ];

  const spans: Array<{ name: string; startLine: number; endLine: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    if (lang === "rs") {
      const um = /^\s*use\s+crate::([a-zA-Z0-9_:]+)/.exec(line);
      if (um) imports.push(um[1]);
    } else if (lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx") {
      const im = /(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/.exec(line);
      if (im) imports.push(im[1] || im[2]);
    }

    for (const dm of defMatchers) {
      const m = dm.re.exec(line);
      if (!m) continue;
      const rawName = m[dm.nameIdx];
      if (!rawName || CALL_NOISE_NAMES.has(rawName)) continue;
      const kind = dm.kindIdx > 0 ? m[dm.kindIdx] : "method";
      const endLine = lang === "lua" ? Math.min(lines.length, i + 40) : findBraceBlockEnd(lines, i);
      const shortName = rawName.includes(".") || rawName.includes(":")
        ? rawName.split(/[.:]/).pop() || rawName
        : rawName;
      symbols.push({
        name: shortName,
        qualifiedName: rawName,
        kind: kind === "fn" || kind === "func" ? "function" : kind,
        signature: trimmed.slice(0, 180),
        startLine: i + 1,
        endLine,
        exported:
          lang === "go"
            ? /^[A-Z]/.test(shortName)
            : dm.exported
              ? dm.exported(line)
              : false,
        parentName: null,
      });
      spans.push({ name: rawName, startLine: i + 1, endLine });
      break;
    }
  }

  const callRe = /\b([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
  for (let i = 0; i < lines.length && callRefs.length < 250; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const lineNo = i + 1;
    let callerSym = "<module>";
    for (let s = spans.length - 1; s >= 0; s--) {
      if (lineNo >= spans[s].startLine && lineNo <= spans[s].endLine) {
        callerSym = spans[s].name;
        break;
      }
    }
    callRe.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = callRe.exec(line)) !== null) {
      const cname = cm[1];
      if (!cname || cname.length < 2 || CALL_NOISE_NAMES.has(cname) || cname === callerSym) continue;
      const dedup = `${cname}@${lineNo}@${callerSym}`;
      if (seenCalls.has(dedup)) continue;
      seenCalls.add(dedup);
      callRefs.push({
        symbolName: cname,
        callerSymbol: callerSym,
        line: lineNo,
        snippet: trimmed.slice(0, 180),
      });
    }
  }

  return { lang, lineCount: lines.length, imports, symbols, callRefs };
}

function extractFileIndexData(relPath: string, content: string): ExtractedFileData {
  const ext = path.posix.extname(relPath).toLowerCase();
  const lang = EXT_TO_LANG[ext] || "text";
  if (lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx") {
    const ts = loadTypeScriptAst();
    if (ts) {
      try {
        return extractTsJsWithAst(ts, relPath, content, lang);
      } catch {
        // Fallback to structural parser
      }
    }
    return extractBraceLanguageStructural(content, lang);
  }
  if (lang === "py") {
    return extractPythonStructural(content);
  }
  return extractBraceLanguageStructural(content, lang);
}

function buildStemLookup(allRelFiles: Iterable<string>): {
  relSet: Set<string>;
  relByStem: Map<string, string>;
} {
  const relSet = new Set<string>();
  const relByStem = new Map<string, string>();
  for (const rel of allRelFiles) {
    relSet.add(rel);
    const noExt = rel.replace(/\.[^/.]+$/, "");
    if (!relByStem.has(noExt)) relByStem.set(noExt, rel);
    if (noExt.endsWith("/index")) {
      const dirStem = noExt.slice(0, -6);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
    if (noExt.endsWith("/__init__")) {
      const dirStem = noExt.slice(0, -9);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
    if (noExt.endsWith("/mod")) {
      const dirStem = noExt.slice(0, -4);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
  }
  return { relSet, relByStem };
}

function resolveImportTarget(
  fromRel: string,
  spec: string,
  relSet: Set<string>,
  relByStem: Map<string, string>
): string | null {
  const clean = spec.trim();
  if (!clean) return null;
  if (clean.startsWith("@/")) {
    const stripped = clean.slice(2);
    return (
      relByStem.get(stripped) ||
      relByStem.get(`src/${stripped}`) ||
      (relSet.has(stripped) ? stripped : null)
    );
  }
  if (clean.startsWith(".")) {
    const baseDir = path.posix.dirname(fromRel);
    const joined = path.posix.normalize(path.posix.join(baseDir, clean));
    const noExt = joined.replace(/\.(?:js|mjs|cjs|ts|tsx|jsx)$/, "");
    return relByStem.get(noExt) || (relSet.has(joined) ? joined : null);
  }
  const slashForm = clean.replace(/::|\./g, "/");
  return (
    relByStem.get(slashForm) ||
    relByStem.get(`src/${slashForm}`) ||
    relByStem.get(`lib/${slashForm}`) ||
    null
  );
}

/**
 * Incrementally synchronizes the persistent SQLite AST symbol & caller graph for `cwd`.
 * Unchanged files (same `mtime_ms` + `size`) are skipped with zero disk reads or re-parsing.
 */
export function syncCodeGraph(
  cwd: string,
  options?: { force?: boolean; baseDataDir?: string }
): CodeGraphSyncStats {
  const startedAt = Date.now();
  const root = path.resolve(cwd);
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
  if (!opened) {
    return {
      ok: false,
      dbPath: null,
      totalFiles: 0,
      totalSymbols: 0,
      totalEdges: 0,
      totalCallRefs: 0,
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery: false,
      truncated: false,
    };
  }

  const { db, dbPath } = opened;
  const lastSync = gCodeGraph.__bitterCodeGraphLastSync?.get(dbPath) ?? 0;
  if (!options?.force && Date.now() - lastSync < SYNC_THROTTLE_MS) {
    const counts = getGraphCounts(db);
    return {
      ok: true,
      dbPath,
      ...counts,
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery: false,
      truncated: false,
    };
  }

  const { relFiles, usedGitDiscovery, truncated } = discoverRepoCodeFiles(root);
  const existingRows = db
    .prepare("SELECT path, mtime_ms, size FROM files")
    .all() as Array<{ path: string; mtime_ms: number; size: number }>;
  const existingMap = new Map<string, { mtime_ms: number; size: number }>();
  for (const r of existingRows) {
    existingMap.set(r.path, { mtime_ms: Number(r.mtime_ms), size: Number(r.size) });
  }

  const currentSet = new Set(relFiles);
  const deletedPaths: string[] = [];
  for (const oldPath of existingMap.keys()) {
    if (!currentSet.has(oldPath)) deletedPaths.push(oldPath);
  }

  const changedFiles: Array<{ rel: string; abs: string; mtimeMs: number; size: number }> = [];
  for (const rel of relFiles) {
    const abs = path.join(root, rel);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_SINGLE_FILE_BYTES) continue;
      const prev = existingMap.get(rel);
      if (prev && Math.abs(prev.mtime_ms - st.mtimeMs) < 1 && prev.size === st.size) {
        continue;
      }
      changedFiles.push({ rel, abs, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // Skip unreadable file
    }
  }

  if (deletedPaths.length > 0 || changedFiles.length > 0) {
    const { relSet, relByStem } = buildStemLookup(relFiles);
    const delFileStmt = db.prepare("DELETE FROM files WHERE path = ?");
    const delSymStmt = db.prepare("DELETE FROM symbols WHERE file_path = ?");
    const delEdgesSrcStmt = db.prepare("DELETE FROM edges WHERE src_file = ?");
    const delEdgesDstStmt = db.prepare("DELETE FROM edges WHERE dst_file = ?");
    const delCallsStmt = db.prepare("DELETE FROM call_refs WHERE caller_file = ?");

    const upsertFileStmt = db.prepare(`
      INSERT INTO files(path, mtime_ms, size, lang, line_count, imports_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        size = excluded.size,
        lang = excluded.lang,
        line_count = excluded.line_count,
        imports_json = excluded.imports_json
    `);
    const insSymStmt = db.prepare(`
      INSERT INTO symbols(file_path, name, qualified_name, kind, signature, start_line, end_line, exported, parent_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insEdgeStmt = db.prepare(`
      INSERT OR IGNORE INTO edges(src_file, dst_file, kind) VALUES (?, ?, 'import')
    `);
    const insCallStmt = db.prepare(`
      INSERT INTO call_refs(symbol_name, caller_file, caller_symbol, line, snippet)
      VALUES (?, ?, ?, ?, ?)
    `);

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const delPath of deletedPaths) {
        delSymStmt.run(delPath);
        delEdgesSrcStmt.run(delPath);
        delEdgesDstStmt.run(delPath);
        delCallsStmt.run(delPath);
        delFileStmt.run(delPath);
      }

      for (const item of changedFiles) {
        let content = "";
        try {
          content = fs.readFileSync(item.abs, "utf8");
        } catch {
          continue;
        }
        const extracted = extractFileIndexData(item.rel, content);
        delSymStmt.run(item.rel);
        delEdgesSrcStmt.run(item.rel);
        delCallsStmt.run(item.rel);

        upsertFileStmt.run(
          item.rel,
          item.mtimeMs,
          item.size,
          extracted.lang,
          extracted.lineCount,
          JSON.stringify(extracted.imports)
        );

        for (const sym of extracted.symbols) {
          insSymStmt.run(
            item.rel,
            sym.name,
            sym.qualifiedName,
            sym.kind,
            sym.signature,
            sym.startLine,
            sym.endLine,
            sym.exported ? 1 : 0,
            sym.parentName
          );
        }

        for (const sp of extracted.imports) {
          const dst = resolveImportTarget(item.rel, sp, relSet, relByStem);
          if (dst && dst !== item.rel) {
            insEdgeStmt.run(item.rel, dst);
          }
        }

        for (const cref of extracted.callRefs) {
          insCallStmt.run(
            cref.symbolName,
            item.rel,
            cref.callerSymbol,
            cref.line,
            cref.snippet
          );
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  gCodeGraph.__bitterCodeGraphLastSync?.set(dbPath, Date.now());
  const counts = getGraphCounts(db);
  return {
    ok: true,
    dbPath,
    ...counts,
    indexedNow: changedFiles.length,
    removedNow: deletedPaths.length,
    durationMs: Date.now() - startedAt,
    usedGitDiscovery,
    truncated,
  };
}

function getGraphCounts(db: SqliteDatabaseLike): {
  totalFiles: number;
  totalSymbols: number;
  totalEdges: number;
  totalCallRefs: number;
} {
  const f = db.prepare("SELECT COUNT(*) as c FROM files").get();
  const s = db.prepare("SELECT COUNT(*) as c FROM symbols").get();
  const e = db.prepare("SELECT COUNT(*) as c FROM edges").get();
  const c = db.prepare("SELECT COUNT(*) as c FROM call_refs").get();
  return {
    totalFiles: Number(f?.c ?? 0),
    totalSymbols: Number(s?.c ?? 0),
    totalEdges: Number(e?.c ?? 0),
    totalCallRefs: Number(c?.c ?? 0),
  };
}

/**
 * Instantly re-indexes a single modified file (<5ms) right after `edit_file` / `write_file`
 * without triggering a full repository scan.
 */
export function reindexFileInCodeGraph(
  cwd: string,
  filePath: string,
  baseDataDir?: string
): boolean {
  const root = path.resolve(cwd);
  const abs = resolveLocalPath(filePath, root);
  const rel = path.relative(root, abs).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..")) return false;
  const ext = path.posix.extname(rel).toLowerCase();
  if (!EXT_TO_LANG[ext]) return false;

  const opened = getOrOpenCodeGraphDb(root, baseDataDir);
  if (!opened) return false;
  const { db } = opened;

  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_SINGLE_FILE_BYTES) return false;
    const content = fs.readFileSync(abs, "utf8");
    const extracted = extractFileIndexData(rel, content);

    const allFiles = (db.prepare("SELECT path FROM files").all() as Array<{ path: string }>).map(
      (r) => r.path
    );
    allFiles.push(rel);
    const { relSet, relByStem } = buildStemLookup(allFiles);

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM symbols WHERE file_path = ?").run(rel);
      db.prepare("DELETE FROM edges WHERE src_file = ?").run(rel);
      db.prepare("DELETE FROM call_refs WHERE caller_file = ?").run(rel);
      db.prepare(`
        INSERT INTO files(path, mtime_ms, size, lang, line_count, imports_json)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET
          mtime_ms = excluded.mtime_ms,
          size = excluded.size,
          lang = excluded.lang,
          line_count = excluded.line_count,
          imports_json = excluded.imports_json
      `).run(rel, st.mtimeMs, st.size, extracted.lang, extracted.lineCount, JSON.stringify(extracted.imports));

      const insSym = db.prepare(`
        INSERT INTO symbols(file_path, name, qualified_name, kind, signature, start_line, end_line, exported, parent_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sym of extracted.symbols) {
        insSym.run(
          rel,
          sym.name,
          sym.qualifiedName,
          sym.kind,
          sym.signature,
          sym.startLine,
          sym.endLine,
          sym.exported ? 1 : 0,
          sym.parentName
        );
      }
      const insEdge = db.prepare("INSERT OR IGNORE INTO edges(src_file, dst_file, kind) VALUES (?, ?, 'import')");
      for (const sp of extracted.imports) {
        const dst = resolveImportTarget(rel, sp, relSet, relByStem);
        if (dst && dst !== rel) insEdge.run(rel, dst);
      }
      const insCall = db.prepare(
        "INSERT INTO call_refs(symbol_name, caller_file, caller_symbol, line, snippet) VALUES (?, ?, ?, ?, ?)"
      );
      for (const cref of extracted.callRefs) {
        insCall.run(cref.symbolName, rel, cref.callerSymbol, cref.line, cref.snippet);
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
    return true;
  } catch {
    return false;
  }
}

function buildFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/[^a-zA-Z0-9_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `${t}*`).join(" OR ");
}

/**
 * Generates a token-budgeted structural Repo Map ranked by import centrality
 * (PageRank-like hub score) + optional FTS5 relevance to `focusQuery`.
 * Stays crisp and bounded even on 10,000+ file monorepos.
 */
export function generateRepoMap(
  cwd: string,
  options?: {
    focusQuery?: string;
    subpath?: string;
    maxTokens?: number;
    baseDataDir?: string;
  }
): RepoMapResult {
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
  if (!opened || !stats.ok) {
    return {
      ok: false,
      root,
      stats,
      topDirectories: [],
      rankedFiles: [],
      formattedMap: "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const normSubpath = options?.subpath
    ? options.subpath.trim().replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "")
    : "";
  const subpathPrefix = normSubpath ? `${normSubpath}/` : "";
  const maxChars = Math.min(Math.max((options?.maxTokens ?? 1100) * 4, 1200), 14_000);

  // Top-level directory clusters (for immediate monorepo orientation)
  const allFileRows = (
    subpathPrefix
      ? db.prepare("SELECT path FROM files WHERE path LIKE ?").all(`${subpathPrefix}%`)
      : db.prepare("SELECT path FROM files").all()
  ) as Array<{ path: string }>;

  const dirCounts = new Map<string, number>();
  for (const r of allFileRows) {
    const segs = r.path.split("/");
    const cluster = segs.length >= 3 ? `${segs[0]}/${segs[1]}` : segs.length === 2 ? segs[0] : ".";
    dirCounts.set(cluster, (dirCounts.get(cluster) ?? 0) + 1);
  }
  const topDirectories = Array.from(dirCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([dir, files]) => ({ dir, files }));

  // Centrality scores from SQLite edges + exported symbols
  const inDegRows = db
    .prepare("SELECT dst_file as f, COUNT(*) as c FROM edges GROUP BY dst_file")
    .all() as Array<{ f: string; c: number }>;
  const outDegRows = db
    .prepare("SELECT src_file as f, COUNT(*) as c FROM edges GROUP BY src_file")
    .all() as Array<{ f: string; c: number }>;
  const expRows = db
    .prepare("SELECT file_path as f, COUNT(*) as c FROM symbols WHERE exported = 1 GROUP BY file_path")
    .all() as Array<{ f: string; c: number }>;

  const inDeg = new Map(inDegRows.map((r) => [r.f, Number(r.c)]));
  const outDeg = new Map(outDegRows.map((r) => [r.f, Number(r.c)]));
  const expCount = new Map(expRows.map((r) => [r.f, Number(r.c)]));

  // FTS5 focus boost when focusQuery is given
  const focusBoost = new Map<string, number>();
  if (options?.focusQuery?.trim()) {
    const ftsQ = buildFtsQuery(options.focusQuery);
    if (ftsQ) {
      try {
        const ftsHits = db
          .prepare(
            `SELECT s.file_path as f, COUNT(*) as hits
             FROM symbols_fts fts
             JOIN symbols s ON s.id = fts.rowid
             WHERE symbols_fts MATCH ?
             GROUP BY s.file_path
             ORDER BY hits DESC
             LIMIT 40`
          )
          .all(ftsQ) as Array<{ f: string; hits: number }>;
        for (const h of ftsHits) {
          focusBoost.set(h.f, Math.min(Number(h.hits) * 12, 60));
        }
      } catch {
        // Ignore malformed FTS syntax
      }
    }
    const qTokens = options.focusQuery
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 3);
    for (const r of allFileRows) {
      const lower = r.path.toLowerCase();
      let pathHits = 0;
      for (const tok of qTokens) {
        if (lower.includes(tok)) pathHits++;
      }
      if (pathHits > 0) {
        focusBoost.set(r.path, (focusBoost.get(r.path) ?? 0) + pathHits * 15);
      }
    }
  }

  const scored = allFileRows
    .map((r) => {
      const ib = inDeg.get(r.path) ?? 0;
      const ob = outDeg.get(r.path) ?? 0;
      const ex = expCount.get(r.path) ?? 0;
      const fb = focusBoost.get(r.path) ?? 0;
      const score = fb + ib * 4 + Math.min(ex, 12) * 1.2 + Math.min(ob, 8) * 0.4;
      return { file: r.path, importedBy: ib, imports: ob, score };
    })
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, 32);

  const symByFileStmt = db.prepare(`
    SELECT name, qualified_name, kind, signature, start_line, end_line, exported
    FROM symbols
    WHERE file_path = ?
    ORDER BY exported DESC, CASE kind WHEN 'class' THEN 0 WHEN 'interface' THEN 1 WHEN 'function' THEN 2 WHEN 'type' THEN 3 ELSE 4 END, start_line ASC
    LIMIT 10
  `);

  const rankedFiles: RepoMapResult["rankedFiles"] = [];
  const linesOut: string[] = [
    `# Repo Map (${stats.totalFiles} files · ${stats.totalSymbols} symbols · ${stats.totalEdges} import edges · sync ${stats.durationMs}ms${stats.truncated ? " [capped]" : ""})`,
  ];
  if (topDirectories.length > 0) {
    linesOut.push(
      `Modules: ${topDirectories.slice(0, 10).map((d) => `${d.dir} (${d.files})`).join(", ")}`
    );
  }
  linesOut.push("");

  let usedChars = linesOut.join("\n").length;
  for (const item of scored) {
    const syms = (symByFileStmt.all(item.file) as Array<Record<string, unknown>>).map((s) => ({
      name: String(s.qualified_name || s.name),
      kind: String(s.kind),
      lines: `L${Number(s.start_line)}-${Number(s.end_line)}`,
      signature: String(s.signature).slice(0, 100),
    }));

    const blockLines = [
      `${item.file} [in:${item.importedBy} out:${item.imports}]`,
      ...syms.slice(0, 8).map((s) => `  - ${s.kind} ${s.name} (${s.lines}): ${s.signature}`),
    ];
    const blockText = blockLines.join("\n") + "\n";
    if (usedChars + blockText.length > maxChars && rankedFiles.length >= 6) {
      break;
    }
    usedChars += blockText.length;
    linesOut.push(blockText.trimEnd());
    rankedFiles.push({
      ...item,
      symbols: syms,
    });
  }

  return {
    ok: true,
    root,
    stats,
    topDirectories,
    rankedFiles,
    formattedMap: linesOut.join("\n"),
  };
}

/**
 * Finds exact symbol definitions AND all caller sites + reverse importers across
 * the workspace in milliseconds using the persistent SQLite AST symbol graph.
 */
export function findSymbolCallers(
  cwd: string,
  symbolName: string,
  options?: {
    fileHint?: string;
    limit?: number;
    baseDataDir?: string;
  }
): FindCallersResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      definitions: [],
      callers: [],
      totalCallers: 0,
      stats: { totalFiles: stats.totalFiles, totalSymbols: stats.totalSymbols, durationMs: stats.durationMs },
      error: !clean ? "Empty symbol name." : "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const maxCallers = Math.min(Math.max(options?.limit ?? 40, 1), 100);
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;

  let defRows = db
    .prepare(
      `SELECT file_path, name, qualified_name, kind, signature, start_line, end_line
       FROM symbols
       WHERE qualified_name = ? OR name = ?
       ORDER BY CASE WHEN qualified_name = ? THEN 0 ELSE 1 END, exported DESC
       LIMIT 20`
    )
    .all(clean, shortName, clean) as Array<Record<string, unknown>>;

  if (defRows.length === 0) {
    const ftsQ = buildFtsQuery(clean);
    if (ftsQ) {
      try {
        defRows = db
          .prepare(
            `SELECT s.file_path, s.name, s.qualified_name, s.kind, s.signature, s.start_line, s.end_line
             FROM symbols_fts fts
             JOIN symbols s ON s.id = fts.rowid
             WHERE symbols_fts MATCH ?
             LIMIT 12`
          )
          .all(ftsQ) as Array<Record<string, unknown>>;
      } catch {
        // ignore
      }
    }
  }

  if (fileHintNorm && defRows.length > 1) {
    defRows.sort((a, b) => {
      const aMatch = String(a.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      const bMatch = String(b.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      return aMatch - bMatch;
    });
  }

  const importersStmt = db.prepare("SELECT src_file FROM edges WHERE dst_file = ? LIMIT 25");
  const definitions = defRows.map((r) => {
    const fp = String(r.file_path);
    const importers = (importersStmt.all(fp) as Array<{ src_file: string }>).map((x) => x.src_file);
    return {
      file: fp,
      qualifiedName: String(r.qualified_name),
      kind: String(r.kind),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      signature: String(r.signature),
      importedBy: importers,
    };
  });

  const totalRow = db
    .prepare("SELECT COUNT(*) as c FROM call_refs WHERE symbol_name = ?")
    .get(shortName);
  const totalCallers = Number(totalRow?.c ?? 0);

  const callerRows = db
    .prepare(
      `SELECT caller_file, caller_symbol, line, snippet
       FROM call_refs
       WHERE symbol_name = ?
       ORDER BY caller_file ASC, line ASC
       LIMIT ?`
    )
    .all(shortName, maxCallers) as Array<Record<string, unknown>>;

  const callers = callerRows.map((r) => ({
    callerFile: String(r.caller_file),
    callerSymbol: String(r.caller_symbol),
    line: Number(r.line),
    snippet: String(r.snippet),
  }));

  return {
    ok: true,
    symbol: clean,
    definitions,
    callers,
    totalCallers,
    stats: {
      totalFiles: stats.totalFiles,
      totalSymbols: stats.totalSymbols,
      durationMs: stats.durationMs,
    },
  };
}

/**
 * Reads the exact source body of a symbol (function, class, method, interface)
 * using the SQLite AST symbol span, formatted with `line#hash:` anchors ready
 * for immediate token-efficient hash-anchored `edit_file`.
 */
export function readSymbolSource(
  cwd: string,
  symbolName: string,
  options?: {
    fileHint?: string;
    maxLines?: number;
    baseDataDir?: string;
  }
): ReadSymbolResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      error: !clean ? "Empty symbol name." : "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";

  let rows = db
    .prepare(
      `SELECT file_path, name, qualified_name, kind, start_line, end_line, exported
       FROM symbols
       WHERE qualified_name = ? OR name = ?
       ORDER BY CASE WHEN qualified_name = ? THEN 0 ELSE 1 END, exported DESC
       LIMIT 15`
    )
    .all(clean, shortName, clean) as Array<Record<string, unknown>>;

  if (rows.length === 0) {
    const ftsQ = buildFtsQuery(clean);
    if (ftsQ) {
      try {
        rows = db
          .prepare(
            `SELECT s.file_path, s.name, s.qualified_name, s.kind, s.start_line, s.end_line, s.exported
             FROM symbols_fts fts
             JOIN symbols s ON s.id = fts.rowid
             WHERE symbols_fts MATCH ?
             LIMIT 10`
          )
          .all(ftsQ) as Array<Record<string, unknown>>;
      } catch {
        // ignore
      }
    }
  }

  if (rows.length === 0) {
    return {
      ok: false,
      symbol: clean,
      error: `Symbol "${clean}" not found in workspace index (${stats.totalFiles} files, ${stats.totalSymbols} symbols).`,
    };
  }

  if (fileHintNorm) {
    rows.sort((a, b) => {
      const aMatch = String(a.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      const bMatch = String(b.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      return aMatch - bMatch;
    });
  }

  const primary = rows[0];
  const relFile = String(primary.file_path);
  const absFile = path.join(root, relFile);
  if (!fs.existsSync(absFile)) {
    return { ok: false, symbol: clean, error: `Indexed file no longer exists: ${relFile}` };
  }

  const startLine = Math.max(1, Number(primary.start_line));
  const rawEnd = Math.max(startLine, Number(primary.end_line));
  const maxLines = Math.min(Math.max(options?.maxLines ?? 240, 20), 600);
  const endLine = Math.min(rawEnd, startLine + maxLines - 1);
  const content = fs.readFileSync(absFile, "utf8");
  const code = formatFileWithHashAnchors(content, startLine, endLine);

  const otherMatches = rows.slice(1, 8).map((r) => ({
    file: String(r.file_path),
    qualifiedName: String(r.qualified_name),
    kind: String(r.kind),
    startLine: Number(r.start_line),
    endLine: Number(r.end_line),
  }));

  return {
    ok: true,
    symbol: clean,
    file: relFile,
    resolvedPath: absFile,
    qualifiedName: String(primary.qualified_name),
    kind: String(primary.kind),
    startLine,
    endLine,
    code,
    ...(otherMatches.length > 0 ? { otherMatches } : {}),
  };
}
