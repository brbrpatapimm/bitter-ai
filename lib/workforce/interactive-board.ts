import "server-only";

import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { maskBoardSensitiveText } from "@/lib/workflow/board-projection";
import { emitHandoffEvent, emitStoppedEvent } from "@/lib/workflow/timeline-producer";

export type InteractiveNodeStatus =
  | "queued"
  | "running"
  | "awaiting_permission"
  | "waiting_dependency"
  | "blocked"
  | "failed"
  | "stopped"
  | "done";

export interface InteractiveBoardNode {
  nodeId: string;
  title: string;
  ownerAgentId: string;
  status: InteractiveNodeStatus;
  dependsOn: string[];
  artifacts: string[];
  scopeFiles: string[];
  inputs: string[];
  decisionMessage: string | null;
  attempt: number;
  revision: number;
  generation: number;
  durationMs: number;
  costUsd: number;
  allowedOps: Array<"retry" | "stop_subtree" | "handoff" | "edit_deps">;
  updatedAt: number;
}

export interface InteractiveBoardProjection {
  workspaceKey: string;
  nodes: InteractiveBoardNode[];
  edges: Array<{ from: string; to: string }>;
  cycleChains: string[][];
  hasCycle: boolean;
  serverRevision: number;
}

function ensureSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS interactive_board_nodes (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      node_id TEXT NOT NULL,
      title TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      artifacts_json TEXT NOT NULL DEFAULT '[]',
      scope_files_json TEXT NOT NULL DEFAULT '[]',
      inputs_json TEXT NOT NULL DEFAULT '[]',
      decision_message TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      generation INTEGER NOT NULL DEFAULT 1,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      last_idempotency_key TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, node_id)
    );
  `);
  return db;
}

function computeAllowedOps(
  status: InteractiveNodeStatus,
  hasCycle: boolean
): InteractiveBoardNode["allowedOps"] {
  const ops: InteractiveBoardNode["allowedOps"] = ["edit_deps"];
  if (status === "running" || status === "queued" || status === "waiting_dependency" || status === "awaiting_permission") {
    ops.push("stop_subtree", "handoff");
  }
  if ((status === "failed" || status === "stopped" || status === "blocked") && !hasCycle) {
    ops.push("retry", "handoff");
  }
  return ops;
}

function findCycleChains(nodes: Array<{ nodeId: string; dependsOn: string[] }>): string[][] {
  const adj = new Map<string, string[]>(nodes.map((n) => [n.nodeId, n.dependsOn]));
  const chains: string[][] = [];
  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  function dfs(id: string) {
    state.set(id, 1);
    stack.push(id);
    for (const dep of adj.get(id) ?? []) {
      const s = state.get(dep) ?? 0;
      if (s === 1) {
        const idx = stack.indexOf(dep);
        if (idx >= 0) chains.push([...stack.slice(idx), dep]);
      } else if (s === 0 && adj.has(dep)) {
        dfs(dep);
      }
    }
    stack.pop();
    state.set(id, 2);
  }

  for (const n of nodes) {
    if ((state.get(n.nodeId) ?? 0) === 0) dfs(n.nodeId);
  }
  return chains;
}

function mapNode(row: Record<string, unknown>, hasCycle: boolean): InteractiveBoardNode {
  const status = String(row.status ?? "queued") as InteractiveNodeStatus;
  return {
    nodeId: String(row.node_id ?? ""),
    title: maskBoardSensitiveText(String(row.title ?? "")),
    ownerAgentId: String(row.owner_agent_id ?? "agent"),
    status,
    dependsOn: JSON.parse(String(row.depends_on_json ?? "[]")) as string[],
    artifacts: JSON.parse(String(row.artifacts_json ?? "[]")) as string[],
    scopeFiles: JSON.parse(String(row.scope_files_json ?? "[]")) as string[],
    inputs: JSON.parse(String(row.inputs_json ?? "[]")) as string[],
    decisionMessage: row.decision_message ? maskBoardSensitiveText(String(row.decision_message)) : null,
    attempt: Number(row.attempt ?? 1),
    revision: Number(row.revision ?? 1),
    generation: Number(row.generation ?? 1),
    durationMs: Number(row.duration_ms ?? 0),
    costUsd: Number(row.cost_usd ?? 0),
    allowedOps: computeAllowedOps(status, hasCycle),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function projectInteractiveBoard(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): InteractiveBoardProjection {
  const db = ensureSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const rows = db
    .prepare(
      "SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? ORDER BY node_id ASC"
    )
    .all(params.ownerId.trim(), workspaceKey);

  const rawDeps = rows.map((r) => ({
    nodeId: String(r.node_id ?? ""),
    dependsOn: JSON.parse(String(r.depends_on_json ?? "[]")) as string[],
  }));
  const cycleChains = findCycleChains(rawDeps);
  const hasCycle = cycleChains.length > 0;
  const nodes = rows.map((r) => mapNode(r, hasCycle));
  const edges: Array<{ from: string; to: string }> = [];
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      edges.push({ from: dep, to: n.nodeId });
    }
  }
  const serverRevision = nodes.reduce((sum, n) => sum + n.revision, 0);
  return { workspaceKey, nodes, edges, cycleChains, hasCycle, serverRevision };
}

export function upsertBoardNode(params: {
  ownerId: string;
  workspaceRoot: string;
  nodeId: string;
  title: string;
  ownerAgentId: string;
  status?: InteractiveNodeStatus;
  dependsOn?: string[];
  artifacts?: string[];
  scopeFiles?: string[];
  inputs?: string[];
  decisionMessage?: string | null;
  durationMs?: number;
  costUsd?: number;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; node?: InteractiveBoardNode; cycleChains?: string[][]; error?: string } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const nodeId = params.nodeId.trim();
  const dependsOn = Array.from(new Set((params.dependsOn ?? []).map((d) => d.trim()).filter(Boolean)));
  const now = params.nowMs ?? Date.now();

  const existing = db
    .prepare("SELECT node_id, depends_on_json FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ?")
    .all(ownerId, workspaceKey)
    .filter((r) => String(r.node_id) !== nodeId)
    .map((r) => ({ nodeId: String(r.node_id), dependsOn: JSON.parse(String(r.depends_on_json ?? "[]")) as string[] }));
  const cycles = findCycleChains([...existing, { nodeId, dependsOn }]);
  if (cycles.length > 0) {
    return {
      ok: false,
      cycleChains: cycles,
      error: `Dependency cycle blocked: ${cycles[0].join(" -> ")}`,
    };
  }

  db.prepare(
    `INSERT OR REPLACE INTO interactive_board_nodes
      (owner_id, workspace_key, node_id, title, owner_agent_id, status, depends_on_json, artifacts_json,
       scope_files_json, inputs_json, decision_message, attempt, revision, generation, duration_ms, cost_usd, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?, ?)`
  ).run(
    ownerId,
    workspaceKey,
    nodeId,
    maskBoardSensitiveText(params.title).slice(0, 140),
    params.ownerAgentId.trim(),
    params.status ?? "queued",
    JSON.stringify(dependsOn),
    JSON.stringify(params.artifacts ?? []),
    JSON.stringify(params.scopeFiles ?? []),
    JSON.stringify(params.inputs ?? []),
    params.decisionMessage ? maskBoardSensitiveText(params.decisionMessage).slice(0, 240) : null,
    Math.max(0, params.durationMs ?? 0),
    Math.max(0, params.costUsd ?? 0),
    now
  );
  const row = db
    .prepare("SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? AND node_id = ?")
    .get(ownerId, workspaceKey, nodeId)!;
  return { ok: true, node: mapNode(row, false) };
}

export function updateBoardNodeDependencies(params: {
  ownerId: string;
  workspaceRoot: string;
  nodeId: string;
  dependsOn: string[];
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; projection?: InteractiveBoardProjection; cycleChains?: string[][]; error?: string } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const nodeId = params.nodeId.trim();
  const deps = Array.from(new Set(params.dependsOn.map((d) => d.trim()).filter(Boolean)));
  const now = params.nowMs ?? Date.now();

  const allRows = db
    .prepare("SELECT node_id, depends_on_json FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ?")
    .all(ownerId, workspaceKey);
  if (!allRows.some((r) => String(r.node_id) === nodeId)) {
    return { ok: false, error: "Node not found." };
  }
  const graphNodes = allRows.map((r) => ({
    nodeId: String(r.node_id),
    dependsOn: String(r.node_id) === nodeId ? deps : (JSON.parse(String(r.depends_on_json ?? "[]")) as string[]),
  }));
  const cycles = findCycleChains(graphNodes);
  if (cycles.length > 0) {
    return { ok: false, cycleChains: cycles, error: `Dependency cycle blocked: ${cycles[0].join(" -> ")}` };
  }
  db.prepare(
    "UPDATE interactive_board_nodes SET depends_on_json = ?, revision = revision + 1, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND node_id = ?"
  ).run(JSON.stringify(deps), now, ownerId, workspaceKey, nodeId);

  return { ok: true, projection: projectInteractiveBoard(params) };
}

export function handoffBoardNode(params: {
  ownerId: string;
  workspaceRoot: string;
  nodeId: string;
  fromAgentId: string;
  toAgentId: string;
  expectedRevision: number;
  runId?: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; status: number; node?: InteractiveBoardNode; reason?: string } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const nodeId = params.nodeId.trim();
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare("SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? AND node_id = ?")
      .get(ownerId, workspaceKey, nodeId);
    if (!row) {
      db.exec("ROLLBACK");
      return { ok: false, status: 404, reason: "Node not found." };
    }
    const cur = mapNode(row, false);
    if (cur.revision !== params.expectedRevision) {
      db.exec("ROLLBACK");
      return { ok: false, status: 409, reason: `Revision conflict: owner is now ${cur.ownerAgentId} (rev ${cur.revision}).` };
    }
    if (cur.ownerAgentId !== params.fromAgentId.trim()) {
      db.exec("ROLLBACK");
      return { ok: false, status: 409, reason: `Agent ${params.fromAgentId} is no longer owner (current: ${cur.ownerAgentId}).` };
    }
    db.prepare(
      `UPDATE interactive_board_nodes
       SET owner_agent_id = ?, revision = revision + 1, generation = generation + 1, updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND node_id = ? AND revision = ?`
    ).run(params.toAgentId.trim(), now, ownerId, workspaceKey, nodeId, cur.revision);
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
  const updated = db
    .prepare("SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? AND node_id = ?")
    .get(ownerId, workspaceKey, nodeId)!;
  const mapped = mapNode(updated, false);
  emitHandoffEvent(
    {
      ownerId,
      workspaceRoot: params.workspaceRoot,
      runId: params.runId?.trim() || nodeId,
      taskId: nodeId,
      attempt: mapped.attempt,
      generation: mapped.generation,
      baseDataDir: params.baseDataDir,
    },
    {
      fromAgentId: params.fromAgentId.trim(),
      toAgentId: params.toAgentId.trim(),
      revision: mapped.revision,
      generation: mapped.generation,
    }
  );
  return { ok: true, status: 200, node: mapped };
}

export function retryBoardNode(params: {
  ownerId: string;
  workspaceRoot: string;
  nodeId: string;
  actorAgentId: string;
  expectedRevision: number;
  expectedGeneration: number;
  idempotencyKey: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; status: number; idempotent?: boolean; node?: InteractiveBoardNode; reason?: string } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const nodeId = params.nodeId.trim();
  const now = params.nowMs ?? Date.now();

  const row = db
    .prepare("SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? AND node_id = ?")
    .get(ownerId, workspaceKey, nodeId);
  if (!row) return { ok: false, status: 404, reason: "Node not found." };
  const cur = mapNode(row, false);
  if (params.idempotencyKey && String(row.last_idempotency_key ?? "") === params.idempotencyKey) {
    return { ok: true, status: 200, idempotent: true, node: cur };
  }
  if (cur.ownerAgentId !== params.actorAgentId.trim()) {
    return {
      ok: false,
      status: 409,
      reason: `Handoff conflict: ownership moved to ${cur.ownerAgentId} (gen ${cur.generation}, rev ${cur.revision}). Old lease cannot retry or write.`,
    };
  }
  if (cur.generation !== params.expectedGeneration || cur.revision !== params.expectedRevision) {
    return {
      ok: false,
      status: 409,
      reason: `Stale generation/revision (expected gen ${params.expectedGeneration}/rev ${params.expectedRevision}, actual gen ${cur.generation}/rev ${cur.revision}).`,
    };
  }
  if (cur.status === "done") {
    return { ok: false, status: 409, reason: "Completed node cannot be retried unless a dependency changed." };
  }
  db.prepare(
    `UPDATE interactive_board_nodes
     SET status = 'queued', attempt = attempt + 1, revision = revision + 1, last_idempotency_key = ?, updated_at = ?
     WHERE owner_id = ? AND workspace_key = ? AND node_id = ?`
  ).run(params.idempotencyKey, now, ownerId, workspaceKey, nodeId);
  const next = db
    .prepare("SELECT * FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ? AND node_id = ?")
    .get(ownerId, workspaceKey, nodeId)!;
  return { ok: true, status: 200, node: mapNode(next, false) };
}

export function stopBoardSubtree(params: {
  ownerId: string;
  workspaceRoot: string;
  rootNodeId: string;
  runId?: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; stoppedNodeIds: string[]; projection: InteractiveBoardProjection } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const rows = db
    .prepare("SELECT node_id, depends_on_json, status FROM interactive_board_nodes WHERE owner_id = ? AND workspace_key = ?")
    .all(ownerId, workspaceKey);

  const dependents = new Map<string, string[]>();
  for (const r of rows) {
    const id = String(r.node_id);
    const deps = JSON.parse(String(r.depends_on_json ?? "[]")) as string[];
    for (const d of deps) {
      const list = dependents.get(d) ?? [];
      list.push(id);
      dependents.set(d, list);
    }
  }

  const visited = new Set<string>();
  const queue = [params.rootNodeId.trim()];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const child of dependents.get(cur) ?? []) {
      if (!visited.has(child)) queue.push(child);
    }
  }

  const stoppedNodeIds: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const id of visited) {
      const res = db
        .prepare(
          `UPDATE interactive_board_nodes
           SET status = 'stopped', revision = revision + 1, generation = generation + 1, updated_at = ?
           WHERE owner_id = ? AND workspace_key = ? AND node_id = ? AND status != 'done'`
        )
        .run(now, ownerId, workspaceKey, id);
      if (Number(res.changes ?? 0) > 0) stoppedNodeIds.push(id);
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  const sortedStopped = stoppedNodeIds.sort();
  if (sortedStopped.length > 0) {
    emitStoppedEvent(
      {
        ownerId,
        workspaceRoot: params.workspaceRoot,
        runId: params.runId?.trim() || params.rootNodeId.trim(),
        taskId: params.rootNodeId.trim(),
        baseDataDir: params.baseDataDir,
      },
      {
        reasonCode: "subtree_stopped",
        summary: `Stopped subtree (${sortedStopped.join(", ")}).`,
      }
    );
  }

  return { ok: true, stoppedNodeIds: sortedStopped, projection: projectInteractiveBoard(params) };
}
