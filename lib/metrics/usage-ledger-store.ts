import "server-only";

import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  DEFAULT_FIXTURE_PRICING_TABLE,
  reconcileUsageLedger,
  type PricingRateEntry,
  type ProviderUsageEvent,
  type UsageLedgerSummary,
} from "@/lib/metrics/usage-ledger";

function ensureUsageSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_ledger_records (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      request_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, request_id)
    );
  `);
  return db;
}

export function upsertUsageLedgerEvent(params: {
  ownerId: string;
  workspaceRoot: string;
  event: ProviderUsageEvent;
  baseDataDir?: string;
}): { ok: true; action: "inserted" | "corrected" | "duplicate_ignored"; revision: number } {
  const db = ensureUsageSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const ev = params.event;

  const existing = db
    .prepare(
      "SELECT revision, payload_json FROM usage_ledger_records WHERE owner_id = ? AND workspace_key = ? AND request_id = ?"
    )
    .get(ownerId, workspaceKey, ev.requestId) as { revision?: number; payload_json?: string } | undefined;

  if (!existing) {
    db.prepare(
      `INSERT INTO usage_ledger_records (owner_id, workspace_key, request_id, revision, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(ownerId, workspaceKey, ev.requestId, ev.revision, JSON.stringify(ev), ev.recordedAt);
    return { ok: true, action: "inserted", revision: ev.revision };
  }

  const prevRev = Number(existing.revision ?? 1);
  const prevPayload = existing.payload_json ? (JSON.parse(existing.payload_json) as ProviderUsageEvent) : null;
  if (
    ev.revision > prevRev ||
    (ev.isCorrection && ev.revision === prevRev && !prevPayload?.isCorrection)
  ) {
    db.prepare(
      `UPDATE usage_ledger_records
       SET revision = ?, payload_json = ?, updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND request_id = ?`
    ).run(ev.revision, JSON.stringify(ev), ev.recordedAt, ownerId, workspaceKey, ev.requestId);
    return { ok: true, action: "corrected", revision: ev.revision };
  }

  return { ok: true, action: "duplicate_ignored", revision: prevRev };
}

export function getWorkspaceUsageSummary(params: {
  ownerId: string;
  workspaceRoot: string;
  pricingTable?: ReadonlyArray<PricingRateEntry>;
  baseDataDir?: string;
}): UsageLedgerSummary {
  const db = ensureUsageSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const rows = db
    .prepare(
      "SELECT payload_json FROM usage_ledger_records WHERE owner_id = ? AND workspace_key = ? ORDER BY updated_at ASC"
    )
    .all(params.ownerId.trim(), workspaceKey);
  const events = rows.map((r) => JSON.parse(String(r.payload_json)) as ProviderUsageEvent);
  return reconcileUsageLedger(events, params.pricingTable ?? DEFAULT_FIXTURE_PRICING_TABLE);
}
