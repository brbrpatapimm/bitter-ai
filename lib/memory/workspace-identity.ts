import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "@/lib/secret-mask";

export interface WorkspaceIdentity {
  rawKey: string;
  normalizedKey: string;
  displaySlug: string;
  hash: string;
  stableId: string;
}

export function requireWorkspaceKey(workspaceKey?: string | null): string | null {
  const clean = (workspaceKey || "").trim();
  return clean.length > 0 ? clean : null;
}

export function normalizeWorkspaceIdentity(workspaceKey: string): WorkspaceIdentity {
  const rawKey = workspaceKey.trim();
  const normalizedKey = rawKey.replace(/\\/g, "/").replace(/\/+$/, "");
  const displaySlug =
    normalizedKey
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "workspace";
  const hash = crypto.createHash("sha256").update(normalizedKey).digest("hex").slice(0, 16);
  return {
    rawKey,
    normalizedKey,
    displaySlug,
    hash,
    stableId: `${displaySlug}-${hash}`,
  };
}

export const PROJECT_ONLY_SCOPE_RE =
  /\b(?:di\s+(?:proyek|project|repo|repository|workspace)\s+ini|untuk\s+(?:proyek|project|repo|repository|workspace)\s+ini|khusus\s+(?:proyek|project|repo|repository|workspace)\s+ini|in\s+this\s+(?:project|repo|repository|workspace)|for\s+this\s+(?:project|repo|repository|workspace)|project[- ]only)\b/i;

export const EXPLICIT_GLOBAL_SCOPE_RE =
  /\b(?:di\s+semua\s+(?:proyek|project|repo|workspace)|untuk\s+semua\s+(?:proyek|project|repo|workspace)|lintas\s+(?:proyek|project|repo|workspace)|semua\s+proyek|across\s+all\s+(?:projects|repos|repositories|workspaces)|in\s+all\s+(?:projects|repos|workspaces)|for\s+all\s+(?:projects|repos|workspaces)|globally)\b/i;

/**
 * Single server-side scope decision shared by episodic corrections, habits observation,
 * and manual habit saving. Defaults to the active workspace scope so project rules never
 * leak across projects. Only promotes to `"global"` when explicitly cross-project
 * (or when no active project scope exists and the text is not project-only).
 */
export function resolveCorrectionScope(
  userMessage: string,
  workspaceScope?: string
): string | null {
  const cleanMsg = (userMessage || "").trim();
  const wsScope = (workspaceScope || "").trim();
  const isProjectOnly = PROJECT_ONLY_SCOPE_RE.test(cleanMsg);
  const isExplicitGlobal = EXPLICIT_GLOBAL_SCOPE_RE.test(cleanMsg) && !isProjectOnly;

  if (wsScope && wsScope !== "global") {
    return isExplicitGlobal ? "global" : wsScope;
  }
  if (isProjectOnly) {
    return null;
  }
  return "global";
}

export function normalizeCanonicalRootPath(cwd?: string): string | null {
  if (!cwd || !cwd.trim()) return null;
  const resolved = path.resolve(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
  if (!resolved) return null;
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function canonicalWorkspaceRootHash(cwd?: string): string | null {
  const normalized = normalizeCanonicalRootPath(cwd);
  if (!normalized) return null;
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 8);
}

export function canonicalWorkspaceEpisodicScope(workspaceKey: string): string {
  const clean = workspaceKey.trim();
  if (!clean) {
    throw new Error("Workspace key is required for canonical episodic scope.");
  }
  if (clean === "global") return "global";
  if (/^ws:.+-[0-9a-f]{16}$/.test(clean)) return clean;
  return `ws:${normalizeWorkspaceIdentity(clean).stableId}`;
}

export function legacyDisplaySlug(workspaceKey: string): string {
  return (
    workspaceKey
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "default"
  );
}

export interface LegacyOwnershipEntry {
  kind: "markdown" | "sqlite";
  legacySlug: string;
  status: "needs_owner" | "resolved";
  candidates: string[];
  preview?: string;
  chosenOwnerKey?: string;
  detectedAt: string;
  resolvedAt?: string;
}

export interface LegacyDiscoveryResult {
  status: "none" | "already_migrated" | "unambiguous" | "needs_owner";
  targetPath: string;
  legacyPath: string;
  legacySlug: string;
  candidates?: string[];
  preview?: string;
}

export interface LegacyMigrationResult {
  status: "none" | "already_migrated" | "migrated" | "ambiguous";
  targetPath: string;
  legacyPath: string;
  backupPath?: string;
  candidates?: string[];
  preview?: string;
}

function getLegacyOwnershipRegistryPath(memoryRootDir: string): string {
  return path.join(memoryRootDir, "legacy-ownership.json");
}

function ownershipRegistryKey(kind: "markdown" | "sqlite", legacySlug: string): string {
  return `${kind}:${legacySlug}`;
}

export function readLegacyOwnershipRegistry(
  memoryRootDir: string
): Record<string, LegacyOwnershipEntry> {
  const filePath = getLegacyOwnershipRegistryPath(memoryRootDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, LegacyOwnershipEntry>)
      : {};
  } catch {
    return {};
  }
}

function writeLegacyOwnershipRegistry(
  memoryRootDir: string,
  registry: Record<string, LegacyOwnershipEntry>
): void {
  fs.mkdirSync(memoryRootDir, { recursive: true });
  const filePath = getLegacyOwnershipRegistryPath(memoryRootDir);
  fs.writeFileSync(filePath, JSON.stringify(registry, null, 2), "utf8");
}

export function recordAmbiguousLegacyOwnership(
  memoryRootDir: string,
  input: {
    kind: "markdown" | "sqlite";
    legacySlug: string;
    candidates: string[];
    preview?: string;
  }
): LegacyOwnershipEntry {
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const key = ownershipRegistryKey(input.kind, input.legacySlug);
  const prev = registry[key];
  const mergedCandidates = Array.from(
    new Set([...(prev?.candidates ?? []), ...input.candidates].map((c) => c.trim()).filter(Boolean))
  );
  const safePreview = input.preview
    ? sanitizeMemoryText(input.preview).text.replace(/\s+/g, " ").trim().slice(0, 200)
    : prev?.preview;
  const entry: LegacyOwnershipEntry = {
    kind: input.kind,
    legacySlug: input.legacySlug,
    status: "needs_owner",
    candidates: mergedCandidates,
    ...(safePreview ? { preview: safePreview } : {}),
    detectedAt: prev?.detectedAt ?? new Date().toISOString(),
  };
  registry[key] = entry;
  writeLegacyOwnershipRegistry(memoryRootDir, registry);
  return entry;
}

export function resolveLegacyOwnershipRecord(
  memoryRootDir: string,
  kind: "markdown" | "sqlite",
  legacySlug: string,
  chosenOwnerKey: string
): void {
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const key = ownershipRegistryKey(kind, legacySlug);
  const prev = registry[key];
  if (!prev) return;
  registry[key] = {
    ...prev,
    status: "resolved",
    chosenOwnerKey: chosenOwnerKey.trim(),
    resolvedAt: new Date().toISOString(),
  };
  writeLegacyOwnershipRegistry(memoryRootDir, registry);
}

export function listPendingLegacyOwnership(memoryRootDir: string): LegacyOwnershipEntry[] {
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const workspacesDir = path.join(memoryRootDir, "workspaces");
  return Object.values(registry).filter((entry) => {
    if (entry.status !== "needs_owner") return false;
    if (entry.kind === "markdown") {
      return fs.existsSync(path.join(workspacesDir, `${entry.legacySlug}.md`));
    }
    return true;
  });
}

function readRedactedLegacyPreview(legacyPath: string): string | undefined {
  try {
    const raw = fs.readFileSync(legacyPath, "utf8");
    const safe = sanitizeMemoryText(raw).text.replace(/\s+/g, " ").trim();
    return safe ? safe.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

function findSiblingHashedFiles(
  workspacesDir: string,
  legacySlug: string,
  ownStableId: string
): string[] {
  if (!fs.existsSync(workspacesDir)) return [];
  const prefix = `${legacySlug}-`;
  const hexSuffix = /^[0-9a-f]{16}\.md$/;
  try {
    return fs
      .readdirSync(workspacesDir)
      .filter((name) => {
        if (!name.startsWith(prefix)) return false;
        if (name === `${ownStableId}.md`) return false;
        return hexSuffix.test(name.slice(prefix.length));
      });
  } catch {
    return [];
  }
}

/**
 * Read-only discovery of legacy slug-only workspace memory files without mutating disk.
 */
export function discoverLegacyWorkspaceMemory(params: {
  workspacesDir: string;
  workspaceKey: string;
  knownWorkspaceKeys?: string[];
  memoryRootDir?: string;
}): LegacyDiscoveryResult {
  const identity = normalizeWorkspaceIdentity(params.workspaceKey);
  const targetPath = path.join(params.workspacesDir, `${identity.stableId}.md`);
  const legacySlug = legacyDisplaySlug(params.workspaceKey);
  const legacyPath = path.join(params.workspacesDir, `${legacySlug}.md`);

  if (fs.existsSync(targetPath)) {
    return { status: "already_migrated", targetPath, legacyPath, legacySlug };
  }
  if (!fs.existsSync(legacyPath)) {
    return { status: "none", targetPath, legacyPath, legacySlug };
  }

  const memoryRootDir = params.memoryRootDir ?? path.dirname(params.workspacesDir);
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const recorded = registry[ownershipRegistryKey("markdown", legacySlug)];
  const allKeys = Array.from(
    new Set([params.workspaceKey, ...(params.knownWorkspaceKeys ?? [])].map((k) => k.trim()).filter(Boolean))
  );
  const colliding = allKeys.filter((k) => legacyDisplaySlug(k) === legacySlug);
  const siblingFiles = findSiblingHashedFiles(params.workspacesDir, legacySlug, identity.stableId);
  const preview = readRedactedLegacyPreview(legacyPath);

  if (recorded?.status === "needs_owner" || colliding.length > 1 || siblingFiles.length > 0) {
    const candidates = Array.from(
      new Set([
        ...(recorded?.candidates ?? []),
        ...(colliding.length > 1 ? colliding : [params.workspaceKey, ...siblingFiles]),
      ])
    );
    return {
      status: "needs_owner",
      targetPath,
      legacyPath,
      legacySlug,
      candidates,
      preview,
    };
  }

  return {
    status: "unambiguous",
    targetPath,
    legacyPath,
    legacySlug,
    preview,
  };
}

/**
 * Idempotently migrates a legacy slug-only workspace memory file to its hashed
 * stable identity with a backup copy. Never auto-copies when multiple workspaces
 * share the same legacy slug or when an ambiguous decision was previously recorded,
 * unless the owner explicitly selects one via `chosenOwnerKey`.
 */
export function migrateLegacyWorkspaceMemory(params: {
  workspacesDir: string;
  backupsDir: string;
  workspaceKey: string;
  knownWorkspaceKeys?: string[];
  chosenOwnerKey?: string;
  memoryRootDir?: string;
}): LegacyMigrationResult {
  const identity = normalizeWorkspaceIdentity(params.workspaceKey);
  const targetPath = path.join(params.workspacesDir, `${identity.stableId}.md`);
  const legacySlug = legacyDisplaySlug(params.workspaceKey);
  const legacyPath = path.join(params.workspacesDir, `${legacySlug}.md`);

  if (fs.existsSync(targetPath)) {
    return { status: "already_migrated", targetPath, legacyPath };
  }
  if (!fs.existsSync(legacyPath)) {
    return { status: "none", targetPath, legacyPath };
  }

  const memoryRootDir = params.memoryRootDir ?? path.dirname(params.workspacesDir);
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const recorded = registry[ownershipRegistryKey("markdown", legacySlug)];

  const allKeys = Array.from(
    new Set([params.workspaceKey, ...(params.knownWorkspaceKeys ?? [])].map((k) => k.trim()).filter(Boolean))
  );
  const colliding = allKeys.filter((k) => legacyDisplaySlug(k) === legacySlug);
  const siblingFiles = findSiblingHashedFiles(params.workspacesDir, legacySlug, identity.stableId);
  const explicitOwnerMatch = params.chosenOwnerKey?.trim() === params.workspaceKey.trim();

  if (
    (recorded?.status === "needs_owner" || colliding.length > 1 || siblingFiles.length > 0) &&
    !explicitOwnerMatch
  ) {
    const preview = readRedactedLegacyPreview(legacyPath);
    const candidates =
      colliding.length > 1
        ? colliding
        : recorded?.candidates?.length
          ? Array.from(new Set([...recorded.candidates, params.workspaceKey]))
          : [params.workspaceKey, ...siblingFiles];
    recordAmbiguousLegacyOwnership(memoryRootDir, {
      kind: "markdown",
      legacySlug,
      candidates,
      preview,
    });
    return {
      status: "ambiguous",
      targetPath,
      legacyPath,
      candidates,
      preview,
    };
  }

  fs.mkdirSync(params.workspacesDir, { recursive: true });
  fs.mkdirSync(params.backupsDir, { recursive: true });
  const backupPath = path.join(params.backupsDir, `${legacySlug}.${Date.now()}.bak.md`);
  const raw = fs.readFileSync(legacyPath, "utf8");
  fs.writeFileSync(backupPath, raw, "utf8");
  const safeContent = redactSecrets(raw);
  fs.writeFileSync(targetPath, safeContent, "utf8");
  fs.unlinkSync(legacyPath);
  resolveLegacyOwnershipRecord(memoryRootDir, "markdown", legacySlug, params.workspaceKey);

  return {
    status: "migrated",
    targetPath,
    legacyPath,
    backupPath,
  };
}

export function restoreLegacyBackup(backupPath: string, targetPath: string): boolean {
  if (!fs.existsSync(backupPath)) return false;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const raw = fs.readFileSync(backupPath, "utf8");
  fs.writeFileSync(targetPath, redactSecrets(raw), "utf8");
  return true;
}

export function sanitizeMemoryText(raw: string): {
  text: string;
  redacted: boolean;
} {
  const clean = raw || "";
  const redactedText = redactSecrets(clean);
  return {
    text: redactedText,
    redacted: redactedText !== clean,
  };
}
