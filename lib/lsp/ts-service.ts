import "server-only";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  MAX_WARM_TS_SERVICES,
  normalizeFileKey,
  ROOT_SCAN_REFRESH_MS,
  TS_SERVICE_IDLE_MS,
  type PersistentTsServiceEntry,
  type TrackedFileSnapshot,
  type TsModule,
} from "./types";

const gLspTs = globalThis as unknown as {
  __bitterTsLspPool?: Map<string, PersistentTsServiceEntry>;
};
if (!gLspTs.__bitterTsLspPool) {
  gLspTs.__bitterTsLspPool = new Map<string, PersistentTsServiceEntry>();
}

const tsModCache = new Map<string, TsModule | null>();

function findNearestConfigUp(startDir: string, stopDir: string, relativeTarget: string): string | null {
  let cur = path.resolve(startDir);
  const boundary = path.resolve(stopDir).toLowerCase();
  for (let depth = 0; depth < 12; depth++) {
    const candidate = path.join(cur, relativeTarget);
    if (fs.existsSync(candidate)) return candidate;
    if (cur.toLowerCase() === boundary) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function loadTypeScriptForProject(projectRoot: string): TsModule | null {
  const key = normalizeFileKey(projectRoot);
  if (tsModCache.has(key)) return tsModCache.get(key) ?? null;

  const localTsPkg = findNearestConfigUp(projectRoot, projectRoot, path.join("node_modules", "typescript", "lib", "typescript.js"));
  if (localTsPkg) {
    try {
      const mod = createRequire(import.meta.url)(localTsPkg) as TsModule;
      if (mod && typeof mod.createLanguageService === "function") {
        tsModCache.set(key, mod);
        return mod;
      }
    } catch {
      // Fall through to bundled runtime TypeScript
    }
  }

  if (tsModCache.has("__default__")) {
    const def = tsModCache.get("__default__") ?? null;
    tsModCache.set(key, def);
    return def;
  }
  try {
    const mod = createRequire(import.meta.url)(["type", "script"].join("")) as TsModule;
    if (mod && typeof mod.createLanguageService === "function") {
      tsModCache.set("__default__", mod);
      tsModCache.set(key, mod);
      return mod;
    }
  } catch {
    // TypeScript compiler API unavailable
  }

  tsModCache.set("__default__", null);
  tsModCache.set(key, null);
  return null;
}

function evictStaleTsServices(): void {
  const pool = gLspTs.__bitterTsLspPool!;
  const now = Date.now();
  for (const [key, entry] of pool.entries()) {
    if (now - entry.lastUsedAt > TS_SERVICE_IDLE_MS) {
      try { entry.service.dispose(); } catch { /* ignore */ }
      pool.delete(key);
    }
  }
  if (pool.size > MAX_WARM_TS_SERVICES) {
    const oldest = Array.from(pool.entries()).sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    while (pool.size > MAX_WARM_TS_SERVICES && oldest.length > 0) {
      const [oldKey, oldEntry] = oldest.shift()!;
      try { oldEntry.service.dispose(); } catch { /* ignore */ }
      pool.delete(oldKey);
    }
  }
}

function discoverTsProjectRoot(resolvedFile: string, cwd: string): { projectRoot: string; tsconfigPath: string | null } {
  const resolvedCwd = path.resolve(cwd);
  const startDir = fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isDirectory() ? resolvedFile : path.dirname(resolvedFile);
  const tsconfig = findNearestConfigUp(startDir, resolvedCwd, "tsconfig.json");
  if (tsconfig) return { projectRoot: path.dirname(tsconfig), tsconfigPath: tsconfig };
  const jsconfig = findNearestConfigUp(startDir, resolvedCwd, "jsconfig.json");
  if (jsconfig) return { projectRoot: path.dirname(jsconfig), tsconfigPath: jsconfig };
  return { projectRoot: resolvedCwd, tsconfigPath: null };
}

function collectFallbackSourceFiles(projectRoot: string, maxFiles = 400): string[] {
  const out: string[] = [];
  const skipDirs = new Set(["node_modules", ".git", ".next", "dist", "build", "target", ".turbo"]);
  const stack = [projectRoot];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) stack.push(full);
      } else if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(ent.name) && !ent.name.endsWith(".d.ts")) {
        out.push(full);
      }
    }
  }
  return out;
}

function parseProjectConfig(
  ts: TsModule,
  projectRoot: string,
  tsconfigPath: string | null
): { compilerOptions: import("typescript").CompilerOptions; fileNames: string[] } {
  if (tsconfigPath && fs.existsSync(tsconfigPath)) {
    try {
      const readRes = ts.readConfigFile(tsconfigPath, (p) => fs.readFileSync(p, "utf8"));
      if (!readRes.error && readRes.config) {
        const parsed = ts.parseJsonConfigFileContent(readRes.config, ts.sys, projectRoot, { noEmit: true }, tsconfigPath);
        return { compilerOptions: { ...parsed.options, noEmit: true }, fileNames: parsed.fileNames.slice(0, 4000) };
      }
    } catch {
      // Fallback below
    }
  }
  return {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      allowJs: true,
      checkJs: false,
      strict: false,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
      allowImportingTsExtensions: true,
    },
    fileNames: collectFallbackSourceFiles(projectRoot, 400),
  };
}

export function syncSnapshotFromDisk(
  entry: PersistentTsServiceEntry,
  fileName: string,
  forceBump = false
): TrackedFileSnapshot | null {
  const norm = normalizeFileKey(fileName);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fileName);
    if (!stat.isFile()) return null;
  } catch {
    entry.snapshots.delete(norm);
    return null;
  }

  const existing = entry.snapshots.get(norm);
  if (
    existing &&
    !forceBump &&
    existing.mtimeMs === stat.mtimeMs &&
    existing.size === stat.size &&
    Date.now() - stat.mtimeMs >= 2_500
  ) {
    return existing;
  }

  let content: string;
  try { content = fs.readFileSync(fileName, "utf8"); } catch { return existing ?? null; }

  const nextVersion = existing ? (existing.content === content && !forceBump ? existing.version : existing.version + 1) : 1;
  const snap: TrackedFileSnapshot = { version: nextVersion, mtimeMs: stat.mtimeMs, size: stat.size, content };
  entry.snapshots.set(norm, snap);
  return snap;
}

export function getOrCreateTsLanguageService(resolvedFile: string, cwd: string): PersistentTsServiceEntry | null {
  evictStaleTsServices();
  const { projectRoot, tsconfigPath } = discoverTsProjectRoot(resolvedFile, cwd);
  const poolKey = normalizeFileKey(tsconfigPath || projectRoot);
  const pool = gLspTs.__bitterTsLspPool!;

  const existing = pool.get(poolKey);
  if (existing) {
    existing.lastUsedAt = Date.now();
    for (const rootFile of Array.from(existing.rootFiles)) {
      if (!fs.existsSync(rootFile)) {
        existing.rootFiles.delete(rootFile);
        existing.snapshots.delete(normalizeFileKey(rootFile));
      }
    }
    if (Date.now() - existing.lastFileScanAt > ROOT_SCAN_REFRESH_MS) {
      const cfg = parseProjectConfig(existing.ts, projectRoot, tsconfigPath);
      for (const f of cfg.fileNames) existing.rootFiles.add(path.resolve(f));
      existing.lastFileScanAt = Date.now();
    }
    if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) {
      existing.rootFiles.add(path.resolve(resolvedFile));
      syncSnapshotFromDisk(existing, resolvedFile, false);
    }
    return existing;
  }

  const ts = loadTypeScriptForProject(projectRoot);
  if (!ts) return null;

  const { compilerOptions, fileNames } = parseProjectConfig(ts, projectRoot, tsconfigPath);
  const rootFiles = new Set<string>(fileNames.map((f) => path.resolve(f)));
  if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) rootFiles.add(path.resolve(resolvedFile));

  const entry: PersistentTsServiceEntry = {
    projectRoot, tsconfigPath, ts,
    service: null as unknown as import("typescript").LanguageService,
    compilerOptions, rootFiles, snapshots: new Map(), lastUsedAt: Date.now(), lastFileScanAt: Date.now(),
  };

  const host: import("typescript").LanguageServiceHost = {
    getScriptFileNames: () => Array.from(entry.rootFiles),
    getScriptVersion: (fileName) => {
      const snap = syncSnapshotFromDisk(entry, fileName, false);
      return snap ? String(snap.version) : "0";
    },
    getScriptSnapshot: (fileName) => {
      const snap = syncSnapshotFromDisk(entry, fileName, false);
      return snap ? ts.ScriptSnapshot.fromString(snap.content) : undefined;
    },
    getCurrentDirectory: () => projectRoot,
    getCompilationSettings: () => entry.compilerOptions,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (p) => ts.sys.fileExists(p),
    readFile: (p) => {
      const snap = syncSnapshotFromDisk(entry, p, false);
      return snap ? snap.content : ts.sys.readFile(p);
    },
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };

  entry.service = ts.createLanguageService(host, ts.createDocumentRegistry());
  pool.set(poolKey, entry);
  return entry;
}

export function notifyLspFileChanged(filePath: string, cwd: string): void {
  const resolved = resolveLocalPath(filePath, cwd);
  const norm = normalizeFileKey(resolved);
  const pool = gLspTs.__bitterTsLspPool;
  if (!pool || pool.size === 0) return;

  for (const entry of pool.values()) {
    const rootNorm = normalizeFileKey(entry.projectRoot);
    if (norm !== rootNorm && !norm.startsWith(`${rootNorm}/`)) continue;
    if (fs.existsSync(resolved)) {
      try {
        if (fs.statSync(resolved).isFile()) {
          entry.rootFiles.add(resolved);
          syncSnapshotFromDisk(entry, resolved, true);
        }
      } catch {
        // Ignore transient race
      }
    } else {
      entry.rootFiles.delete(resolved);
      entry.snapshots.delete(norm);
    }
    entry.lastUsedAt = Date.now();
  }
}

export function invalidateTsServiceForWorkspace(cwd: string): void {
  const normRoot = normalizeFileKey(cwd);
  const pool = gLspTs.__bitterTsLspPool;
  if (!pool) return;
  for (const entry of pool.values()) {
    const entryRoot = normalizeFileKey(entry.projectRoot);
    if (entryRoot === normRoot || entryRoot.startsWith(`${normRoot}/`) || normRoot.startsWith(`${entryRoot}/`)) {
      entry.lastFileScanAt = 0;
      for (const rootFile of Array.from(entry.rootFiles)) {
        if (!fs.existsSync(rootFile)) {
          entry.rootFiles.delete(rootFile);
          entry.snapshots.delete(normalizeFileKey(rootFile));
        } else {
          syncSnapshotFromDisk(entry, rootFile, true);
        }
      }
    }
  }
}

export function disposeTsServicesForWorkspace(normRoot: string): void {
  const pool = gLspTs.__bitterTsLspPool;
  if (!pool) return;
  for (const [key, entry] of pool.entries()) {
    const entryRoot = normalizeFileKey(entry.projectRoot);
    if (entryRoot === normRoot || entryRoot.startsWith(`${normRoot}/`)) {
      try { entry.service.dispose(); } catch { /* ignore */ }
      pool.delete(key);
    }
  }
}

export function disposeIdleTsServices(maxIdleMs: number): { disposedTs: number; remainingTs: number } {
  const pool = gLspTs.__bitterTsLspPool;
  if (!pool) return { disposedTs: 0, remainingTs: 0 };
  const now = Date.now();
  let disposedTs = 0;
  for (const [key, entry] of pool.entries()) {
    if (maxIdleMs <= 0 || now - entry.lastUsedAt >= maxIdleMs) {
      try { entry.service.dispose(); } catch { /* ignore */ }
      pool.delete(key);
      disposedTs += 1;
    }
  }
  return { disposedTs, remainingTs: pool.size };
}

export function getTsServiceCount(): number {
  return gLspTs.__bitterTsLspPool?.size ?? 0;
}
