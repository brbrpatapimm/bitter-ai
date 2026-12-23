export type StorageKind =
  | "sqlite"
  | "markdown"
  | "graph_cache"
  | "browser"
  | "artifact"
  | "export"
  | "log"
  | "native";

export interface StorageInventoryItem {
  storageId: string;
  kind: StorageKind;
  ownerScoped: boolean;
  workspaceScoped: boolean;
  purpose: string;
  readWhen: string;
  retentionTtlDays: number;
  purgeMethod: "scoped_sql_delete" | "scoped_dir_remove" | "key_evict" | "truncate_rotate";
  migrationRequired: boolean;
  backupNotice: string;
}

/**
 * Canonical inventory of user-facing and internal stores touched by Packages F–K (Card 58).
 * Retention windows are intentionally minimal and every store documents owner/workspace scoping.
 */
export const FK_STORAGE_INVENTORY: readonly StorageInventoryItem[] = [
  {
    storageId: "workforce_sqlite",
    kind: "sqlite",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Agent profiles, memory, resident queue/history, and lesson rollout records",
    readWhen: "Agent turn, workforce dispatch, resident resume, or dashboard query",
    retentionTtlDays: 30,
    purgeMethod: "scoped_sql_delete",
    migrationRequired: true,
    backupNotice: "Migration backups in isolated backup directory expire after 7 days unless manually removed.",
  },
  {
    storageId: "engineering_sqlite",
    kind: "sqlite",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Workflow runs, interactive dependency board, and review snapshots",
    readWhen: "Engineering workflow execution, timeline view, or undo review",
    retentionTtlDays: 30,
    purgeMethod: "scoped_sql_delete",
    migrationRequired: true,
    backupNotice: "Workflow snapshots are removed on confirmed workspace purge; pre-migration backup kept 7 days.",
  },
  {
    storageId: "session_markdown_docs",
    kind: "markdown",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Session task.md, plan.md, and session.md live documents",
    readWhen: "Overview docs drawer and turn-time planning updates",
    retentionTtlDays: 14,
    purgeMethod: "scoped_dir_remove",
    migrationRequired: false,
    backupNotice: "Session Markdown files are deleted immediately on confirmed scope purge.",
  },
  {
    storageId: "code_graph_cache",
    kind: "graph_cache",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Symbol graph index and semantic retrieval cache for a canonical workspace",
    readWhen: "Context packing, symbol map, and impact queries",
    retentionTtlDays: 7,
    purgeMethod: "scoped_dir_remove",
    migrationRequired: false,
    backupNotice: "Derived index cache; invalidated and deleted immediately on purge.",
  },
  {
    storageId: "browser_cdp_profiles",
    kind: "browser",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Ephemeral browser pool handles and sandboxed visual capture artifacts",
    readWhen: "Browser verification or visual evidence capture",
    retentionTtlDays: 3,
    purgeMethod: "key_evict",
    migrationRequired: false,
    backupNotice: "Disposed on session close or scope purge; zero cross-account reuse.",
  },
  {
    storageId: "verification_artifacts",
    kind: "artifact",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Diff bundles, DOM/screenshot evidence, and replay eval transcripts",
    readWhen: "Review panel, decision timeline, and held-out replay checks",
    retentionTtlDays: 14,
    purgeMethod: "scoped_dir_remove",
    migrationRequired: true,
    backupNotice: "Artifacts under the purged scope are removed; pre-migration archive expires in 7 days.",
  },
  {
    storageId: "user_exports",
    kind: "export",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Explicitly exported JSON/Markdown reports for the active owner and scope",
    readWhen: "Only when user opens an exported report",
    retentionTtlDays: 7,
    purgeMethod: "scoped_dir_remove",
    migrationRequired: false,
    backupNotice: "Exports generated prior to purge remain user-managed files if moved outside app storage.",
  },
  {
    storageId: "permission_audit_logs",
    kind: "log",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Minimal secret-redacted audit trail of grant, revoke, migration, and purge actions",
    readWhen: "Security audit or incident diagnostics",
    retentionTtlDays: 30,
    purgeMethod: "truncate_rotate",
    migrationRequired: false,
    backupNotice: "Stores action type and minimal redacted metadata only; rotated every 30 days.",
  },
  {
    storageId: "native_resident_state",
    kind: "native",
    ownerScoped: true,
    workspaceScoped: true,
    purpose: "Single-instance lockfile and desktop tray opt-in preferences",
    readWhen: "Desktop startup, window close, restore, and Full Exit",
    retentionTtlDays: 7,
    purgeMethod: "key_evict",
    migrationRequired: true,
    backupNotice: "Lockfile removed on Full Exit; preferences reset safely to resident-off default.",
  },
];
