import { readOptionalString } from "@/lib/chat/tools/arguments";
import { distillProceduralSkill, manageMemoryEntry, rankSessionSnippets } from "@/lib/bitter-memory";
import { appendMemoryNote } from "@/lib/agent-context";
import {
  canonicalWorkspaceEpisodicScope,
  requireWorkspaceKey,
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
      const activeWsKey = requireWorkspaceKey(context.workspaceId || context.activeWorkspaceId);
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
  const targetWorkspaceKey = scope === "workspace" ? requireWorkspaceKey(workspaceId || localCwd) : undefined;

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
  const { args, auth, send, chatMessages, call } = context;
  const query = String(args.query ?? "").trim();
  const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
  const { data: userConvs } = await auth.db
    .from("conversations")
    .select("id, title")
    .eq("user_id", auth.userId)
    .order("updated_at", { ascending: false })
    .limit(25);
  const convList = (userConvs ?? []) as Array<{ id: string; title?: string | null }>;
  const titleById = new Map(convList.map((c) => [c.id, c.title ?? "Untitled session"]));
  const convIds = convList.map((c) => c.id);
  let snippets: ReturnType<typeof rankSessionSnippets> = [];
  if (convIds.length > 0 && query) {
    const { data: msgRows } = await auth.db
      .from("messages")
      .select("conversation_id, role, content, created_at")
      .in("conversation_id", convIds)
      .order("created_at", { ascending: false })
      .limit(250);
    const mapped = ((msgRows ?? []) as Array<{
      conversation_id: string;
      role: string;
      content: string | null;
      created_at: string;
    }>).map((r) => ({
      conversationId: r.conversation_id,
      title: titleById.get(r.conversation_id),
      role: r.role,
      content: r.content ?? "",
      createdAt: r.created_at,
    }));
    snippets = rankSessionSnippets(query, mapped, limit);
  }
  send("tool_call", {
    name: "session_search",
    path: query,
    count: snippets.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({ query, count: snippets.length, matches: snippets }),
  });
}
