import { NextResponse } from "next/server";
import { fetchLiveModels } from "@/lib/llm";
import { loadActiveMcpToolBindings, type ActiveMcpToolBinding } from "@/lib/mcp-client";

interface LoadChatWorkspaceInput {
  auth: import("@/lib/auth").AuthContext;
  requestedWorkspaceId: string | undefined;
  requestedConversationId: string | undefined;
  modelPreset: string | undefined;
  canUseLocalFs: boolean;
  isLikelyControlDevice: boolean;
  wantsExplicitMcp: boolean;
}

export async function loadChatWorkspace({
    auth,
    requestedWorkspaceId,
    requestedConversationId,
    modelPreset,
    canUseLocalFs,
    isLikelyControlDevice,
    wantsExplicitMcp,
   }: LoadChatWorkspaceInput) {
  let workspaceId = requestedWorkspaceId;
  const conversationId = requestedConversationId;
  // Batch ALL independent lookups into ONE single parallel round-trip (eliminates 3-4 sequential DB trips + 1.8s MCP stall!)
  const fetchWorkspaceInputs = async () => {
    const [
      convLookup,
      wsLookup,
      profLookup,
      priorHistoryLookup,
      fileLookup,
      liveCatalog,
      mcpBindings,
    ] = await Promise.all([
      conversationId
        ? auth.db
            .from("conversations")
            .select("id, workspace_id, model_preset")
            .eq("id", conversationId)
            .eq("user_id", auth.userId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      workspaceId
        ? auth.db
            .from("workspaces")
            .select("id, name")
            .eq("id", workspaceId)
            .eq("user_id", auth.userId)
            .maybeSingle()
        : auth.db
            .from("workspaces")
            .select("id, name")
            .eq("user_id", auth.userId)
            .order("created_at", { ascending: true })
            .limit(1)
            .maybeSingle(),
      !modelPreset
        ? auth.db
            .from("profiles")
            .select("default_model")
            .eq("id", auth.userId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      conversationId
        ? auth.db
            .from("messages")
            .select("id, role, content, tool_calls")
            .eq("conversation_id", conversationId)
            .order("created_at", { ascending: false })
            .limit(24)
        : Promise.resolve({ data: [] as Array<{ id: string; role: string; content: string; tool_calls: unknown }> }),
      !canUseLocalFs && workspaceId
        ? auth.db
            .from("files")
            .select("path, content")
            .eq("workspace_id", workspaceId)
            .order("path", { ascending: true })
        : Promise.resolve({ data: [] as Array<{ path: string; content: string }> }),
      fetchLiveModels(),
      isLikelyControlDevice && !wantsExplicitMcp
        ? Promise.resolve([] as ActiveMcpToolBinding[])
        : loadActiveMcpToolBindings({
            maxWaitMs: wantsExplicitMcp ? 1_200 : 0,
          }).catch(() => [] as ActiveMcpToolBinding[]),
    ]);
    return { convLookup, wsLookup, profLookup, priorHistoryLookup, fileLookup, liveCatalog, mcpBindings };
  };
  const { convLookup, wsLookup, profLookup, priorHistoryLookup, fileLookup, liveCatalog, mcpBindings } = await fetchWorkspaceInputs();
  if (conversationId) {
    const conv = convLookup.data;
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    workspaceId = conv.workspace_id;
  }

  let resolvedWs = wsLookup.data;
  if (workspaceId && resolvedWs?.id !== workspaceId) {
    const { data: exactWs } = await auth.db
      .from("workspaces")
      .select("id, name")
      .eq("id", workspaceId)
      .eq("user_id", auth.userId)
      .maybeSingle();
    resolvedWs = exactWs;
  }
  if (!resolvedWs) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }
  workspaceId = resolvedWs.id;
  const workspaceName = resolvedWs.name || "Default";

  const effectivePreset = modelPreset || profLookup.data?.default_model || "balanced";

  // Cloud-only fallback if workspaceId was only resolved after conv/first-workspace lookup
  let fileRows = (fileLookup.data ?? []) as Array<{ path: string; content: string }>;
  if (!canUseLocalFs && !requestedWorkspaceId && workspaceId) {
    const { data: fallbackFiles } = await auth.db
      .from("files")
      .select("path, content")
      .eq("workspace_id", workspaceId)
      .order("path", { ascending: true });
    fileRows = (fallbackFiles ?? []) as Array<{ path: string; content: string }>;
  }

  const priorHistoryRows = (priorHistoryLookup.data ?? []) as Array<{
    id: string;
    role: string;
    content: string;
    tool_calls: unknown;
  }>;


  return {
    workspaceId,
    workspaceName,
    effectivePreset,
    fileRows,
    priorHistoryRows,
    mcpBindings,
    liveCatalog,
   };
}
