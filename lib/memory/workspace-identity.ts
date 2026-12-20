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

export function canonicalWorkspaceEpisodicScope(workspaceKey: string): string {
  const clean = workspaceKey.trim();
  if (!clean) {
    throw new Error("Workspace key is required for canonical episodic scope.");
  }
  if (clean === "global") return "global";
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

export interface LegacyMigrationResult {
  status: "none" | "already_migrated" | "migrated" | "ambiguous";
  targetPath: string;
  legacyPath: string;
  backupPath?: string;
  candidates?: string[];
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
 * Idempotently migrates a legacy slug-only workspace memory file to its hashed
 * stable identity with a backup copy. Never auto-copies when multiple workspaces
 * share the same legacy slug unless the owner explicitly selects one.
 */
export function migrateLegacyWorkspaceMemory(params: {
  workspacesDir: string;
  backupsDir: string;
  workspaceKey: string;
  knownWorkspaceKeys?: string[];
  chosenOwnerKey?: string;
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

  const allKeys = Array.from(
    new Set([params.workspaceKey, ...(params.knownWorkspaceKeys ?? [])].map((k) => k.trim()).filter(Boolean))
  );
  const colliding = allKeys.filter((k) => legacyDisplaySlug(k) === legacySlug);
  const siblingFiles = findSiblingHashedFiles(params.workspacesDir, legacySlug, identity.stableId);

  if (
    (colliding.length > 1 || siblingFiles.length > 0) &&
    params.chosenOwnerKey?.trim() !== params.workspaceKey.trim()
  ) {
    return {
      status: "ambiguous",
      targetPath,
      legacyPath,
      candidates: colliding.length > 1 ? colliding : [params.workspaceKey, ...siblingFiles],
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
