import { readOptionalString } from "@/lib/chat/tools/arguments";
import { distillProceduralSkill, manageMemoryEntry } from "@/lib/bitter-memory";
import {
  searchCrossSessionEvidence,
  type RecallEvidenceDocument,
} from "@/lib/memory/cross-session-search";
import { appendMemoryNote } from "@/lib/agent-context";
import {
  canonicalWorkspaceEpisodicScope,
  requireWorkspaceKey,
  resolveMemoryWorkspaceKey,
  sanitizeMemoryText,
} from "@/lib/memory/workspace-identity";
import {
  confirmGlobalHabit,
  deleteGlobalHabit,
  listGlobalHabits,
  resolveHabitScopeForSave,
  upsertGlobalHabit,
} from "@/lib/habits-engine";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleManageHabits(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    isLocalMode,
    agentPrefs,
    send,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const actionRaw = String(args.action ?? "list").toLowerCase();
  let payload: Record<string, unknown>;
  if (!isLocalMode || !agentPrefs.autoMemoryEnabled) {
    payload = { ok: false, error: "Global habits require local desktop mode with auto-memory enabled." };
  } else if (actionRaw === "list") {
    payload = { ok: true, habits: listGlobalHabits() };
  } else if (actionRaw === "confirm") {
    const id = String(args.id ?? "").trim();
    const confirmed = id ? confirmGlobalHabit(id) : false;
    payload = { ok: confirmed, id, habitsCount: listGlobalHabits().length };
  } else if (actionRaw === "remove") {
    const id = String(args.id ?? "").trim();
    const removed = id ? deleteGlobalHabit(id) : false;
    payload = { ok: removed, id, habitsCount: listGlobalHabits().length };
  } else if (actionRaw === "save") {
    const saveHabit = () => {
      const actionText = String(args.action_text ?? args.actionText ?? "").trim();
      const rawScope = typeof args.scope === "string" ? args.scope.trim() : "";
      const activeCwd = toolTurn?.currentLocalCwd || context.localCwd || "";
      const activeWsKey = requireWorkspaceKey(
        resolveMemoryWorkspaceKey({
          workspaceId: context.workspaceId || context.activeWorkspaceId,
          localCwd: activeCwd,
          isLocalMode,
        })
      );
      const workspaceScope = activeWsKey ? canonicalWorkspaceEpisodicScope(activeWsKey) : undefined;
      const resolved = resolveHabitScopeForSave({
        text: actionText,
        requestedScope: rawScope || undefined,
        workspaceScope,
        cwd: activeCwd || undefined,
      });
      if (!resolved) {
        return {
          ok: false,
          error: "A trusted workspace is required before saving a project-only habit.",
        };
      }
      const saved = upsertGlobalHabit({
        scope: resolved.scope,
        rootHash: resolved.rootHash,
        cwd: activeCwd || undefined,
        trigger: typeof args.trigger === "string" ? args.trigger : "always",
        action: actionText,
        safety: args.safety === "confirm" ? "confirm" : "auto",
        status: "confirmed",
      });
      return saved.ok
        ? { ok: true, habit: saved.habit }
        : { ok: false, error: saved.error };
    };
    payload = saveHabit();
  } else {
    payload = { ok: false, error: `Unsupported manage_habits action: ${actionRaw}` };
  }
  send("tool_call", {
    name: "manage_habits",
    path: `HABITS.md (${actionRaw})`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}

export function handleSaveMemory(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    agentPrefs,
    workspaceId,
    localCwd,
    send,
    chatMessages,
    call,
   } = context;
  const rawNote = String(args.note ?? "").trim();
  const scope: "global" | "workspace" =
    args.scope === "global" ? "global" : "workspace";
  const checked = sanitizeMemoryText(rawNote);
  const preview = checked.text.slice(0, 60);
  const activeCwd = context.toolTurn?.currentLocalCwd || localCwd;
  const targetWorkspaceKey =
    scope === "workspace"
      ? requireWorkspaceKey(
          resolveMemoryWorkspaceKey({ workspaceId, localCwd: activeCwd, isLocalMode: context.isLocalMode })
        )
      : undefined;

  let payload: Record<string, unknown>;
  if (!rawNote) {
    payload = { saved: false, skipped: true, scope, reason: "Empty note." };
  } else if (!agentPrefs.autoMemoryEnabled) {
    payload = { saved: false, skipped: true, scope, reason: "Auto-memory is disabled in settings." };
  } else if (scope === "workspace" && !targetWorkspaceKey) {
    payload = { saved: false, skipped: true, scope, reason: "Workspace scope is required." };
  } else if (checked.redacted) {
    payload = {
      saved: false,
      blocked: true,
      scope,
      reason: "Sensitive secret detected and blocked from memory.",
    };
  } else {
    appendMemoryNote(checked.text, scope, targetWorkspaceKey ?? undefined);
    payload = { saved: true, scope };
  }

  send("tool_call", {
    name: "save_memory",
    path: `${scope}: ${preview}`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}

export function handleManageMemory(context: ToolExecutionContext): ToolExecutionResult {
  const { args, agentPrefs, send, chatMessages, call } = context;
  const actionRaw = String(args.action ?? "add");
  const action: "add" | "replace" | "remove" =
    actionRaw === "replace" || actionRaw === "remove" ? actionRaw : "add";
  const target: "memory" | "user" = args.target === "user" ? "user" : "memory";
  const res = agentPrefs.autoMemoryEnabled
    ? manageMemoryEntry({
        action,
        target,
        content: readOptionalString(args.content),
        oldText: readOptionalString(args.old_text),
      })
    : {
        ok: false,
        target,
        entryCount: 0,
        charCount: 0,
        maxChars: target === "memory" ? 3000 : 2000,
        error: "Auto-memory is disabled in settings.",
      };
  send("tool_call", {
    name: "manage_memory",
    path: `${target} (${action})`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export function handleLearnSkill(context: ToolExecutionContext): ToolExecutionResult {
  const { args, agentPrefs, send, chatMessages, call } = context;
  const name = String(args.name ?? "").trim();
  const description = String(args.description ?? "").trim();
  const triggers = Array.isArray(args.triggers)
    ? args.triggers.map((t) => String(t))
    : undefined;
  const procedure = Array.isArray(args.procedure)
    ? args.procedure.map((p) => String(p))
    : [];
  const pitfalls = Array.isArray(args.pitfalls)
    ? args.pitfalls.map((p) => String(p))
    : undefined;
  const verification =
    readOptionalString(args.verification);

  const res = agentPrefs.autoMemoryEnabled
    ? distillProceduralSkill({
        name,
        description,
        triggers,
        procedure,
        pitfalls,
        verification,
      })
    : { ok: false, slug: name, error: "Auto-memory is disabled in settings." };
  send("tool_call", {
    name: "learn_skill",
    path: res.slug,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

export async function handleSessionSearch(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { args, auth, send, chatMessages, call, activeWorkspaceId, workspaceId, localCwd } = context;
  const query = String(args.query ?? "").trim();
  const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
  const effectiveWorkspaceId = (activeWorkspaceId || workspaceId || localCwd || "default").trim();
  const allowCrossProject = args.scope === "all" && Array.isArray(args.allowed_workspaces);
  const allowedWorkspaceScopes = allowCrossProject
    ? (args.allowed_workspaces as unknown[]).map((w) => String(w || "").trim()).filter(Boolean)
    : [];

  // Scope conversations strictly to the caller's owner and active workspace unless explicitly authorized.
  const convQuery = auth.db
    .from("conversations")
    .select("id, title, workspace_id")
    .eq("user_id", auth.userId)
    .order("updated_at", { ascending: false })
    .limit(50);
  const { data: userConvs } = await convQuery;
  const rawConvList = (userConvs ?? []) as Array<{
    id: string;
    title?: string | null;
    workspace_id?: string | null;
  }>;
  const convList = rawConvList.filter((c) => {
    const convWs = (c.workspace_id || effectiveWorkspaceId).trim();
    if (convWs === effectiveWorkspaceId) return true;
    return allowCrossProject && allowedWorkspaceScopes.includes(convWs);
  });
  const titleById = new Map(convList.map((c) => [c.id, c.title ?? "Untitled session"]));
  const wsById = new Map(convList.map((c) => [c.id, (c.workspace_id || effectiveWorkspaceId).trim()]));
  const convIds = convList.map((c) => c.id);

  const evidenceDocs: RecallEvidenceDocument[] = [];
  if (convIds.length > 0 && query) {
    // Bounded pagination beyond the legacy 250-message ceiling (up to 6 pages x 250 = 1,500 rows)
    const PAGE_SIZE = 250;
    const MAX_PAGES = 6;
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const baseQuery = auth.db
        .from("messages")
        .select("id, conversation_id, role, content, created_at")
        .in("conversation_id", convIds)
        .order("created_at", { ascending: false });
      const rangeFn = (
        baseQuery as unknown as {
          range?: (a: number, b: number) => PromiseLike<{ data: unknown[] | null }>;
        }
      ).range;
      const pagedQuery =
        typeof rangeFn === "function"
          ? rangeFn.call(baseQuery, from, to)
          : page === 0
            ? baseQuery.limit(PAGE_SIZE)
            : Promise.resolve({ data: [] as unknown[] });
      const { data: msgRows } = await pagedQuery;
      const batch = (msgRows ?? []) as Array<{
        id?: string;
        conversation_id: string;
        role: string;
        content: string | null;
        created_at: string;
      }>;
      for (let i = 0; i < batch.length; i++) {
        const r = batch[i];
        const content = (r.content ?? "").trim();
        if (!content) continue;
        const msgId = r.id || `${r.conversation_id}_p${page}_${i}`;
        evidenceDocs.push({
          id: msgId,
          originId: msgId,
          ownerId: auth.userId,
          workspaceScope: wsById.get(r.conversation_id) || effectiveWorkspaceId,
          sourceKind: "history_db",
          status: "active",
          confirmed: r.role === "user",
          conversationId: r.conversation_id,
          turnId: msgId,
          title: titleById.get(r.conversation_id),
          content,
          createdAt: r.created_at,
        });
      }
      if (batch.length < PAGE_SIZE) break;
    }
  }

  const searchResult = searchCrossSessionEvidence(evidenceDocs, {
    query,
    ownerId: auth.userId,
    workspaceScope: effectiveWorkspaceId,
    allowCrossProject,
    allowedWorkspaceScopes,
    limit,
  });

  send("tool_call", {
    name: "session_search",
    path: query,
    count: searchResult.matches.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      query,
      count: searchResult.matches.length,
      abstained: searchResult.abstained,
      abstentionReason: searchResult.abstentionReason,
      telemetry: searchResult.telemetry,
      matches: searchResult.matches,
    }),
  });
}
